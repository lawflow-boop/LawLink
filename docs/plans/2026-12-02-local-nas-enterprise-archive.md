# 绿联 NAS 本地部署与企业档案库实施计划

> **For implementer:** Use TDD throughout. Write the failing test first. Watch it fail. Then implement.

**Goal:** 将 LawLink 的业务数据落到绿联 DH4300 Plus，并新增可导入爱企查固定模板、支持多字段检索的企业档案库。

**Architecture:** 腾讯云只承担 WireGuard 与 TCP TLS 透传；LawLink、PostgreSQL 和企业档案文件全部运行在 NAS。企业档案使用独立 `EnterpriseArchive` 主档，电话/邮箱/曾用名/备用编号使用子表，PostgreSQL `pg_trgm` 与盲索引分别支持模糊和精确搜索。

**Tech Stack:** Next.js 16、React 19、TypeScript、Prisma 5、PostgreSQL 16、Vitest、ExcelJS、Docker Compose、UGOS Pro、WireGuard、Nginx stream、Caddy、ARM64。

**Design source:** `docs/plans/2026-12-02-local-nas-enterprise-archive-design.md`

**Implementation branch:** `feature/client-crm-mobile-pool`

---

## 执行纪律

- 所有代码任务先写失败测试，再实现，再跑测试。
- 部署文件中的所有路径必须指向 `/volume1/docker/lawlink/` 下的显式 bind mount。
- PostgreSQL 不得发布宿主机端口。
- LawLink 应用只绑定 NAS 回环地址。
- 腾讯云不保存业务文件，也不终止 LawLink 的 HTTPS。
- 企业档案导入只接受用户授权的爱企查官方导出文件。
- 导入文件、电话号码、邮箱和任何原始企业数据不得写入测试日志。
- 当前不建设备份；部署界面和文档不得宣称已完成备份或高可用。

## Task 1: Add deployment contract tests

**Files:**

- Create: `src/tests/lib/nas-deployment-contract.test.ts`
- Create: `deploy/nas/compose.yaml`
- Create: `deploy/nas/.env.example`
- Create: `deploy/nas/Caddyfile`
- Create: `deploy/nas/README.md`

**Step 1: Write failing deployment tests**

```ts
// src/tests/lib/nas-deployment-contract.test.ts
// @vitest-environment node
import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const composePath = path.join(root, "deploy/nas/compose.yaml");
const caddyPath = path.join(root, "deploy/nas/Caddyfile");

describe("NAS 部署契约", () => {
  it("PostgreSQL 不发布宿主机端口", async () => {
    const compose = await fs.readFile(composePath, "utf8");
    const dbBlock = compose.slice(compose.indexOf("  db:"), compose.indexOf("  app:"));
    expect(dbBlock).not.toMatch(/^\s+ports:/m);
  });

  it("应用不发布宿主机端口，仅供 Caddy 内网访问", async () => {
    const compose = await fs.readFile(composePath, "utf8");
    const appBlock = compose.slice(compose.indexOf("  app:"), compose.indexOf("  caddy:"));
    expect(appBlock).not.toMatch(/^\s+ports:/m);
  });

  it("数据库、附件和导入目录使用 NAS 绝对路径", async () => {
    const compose = await fs.readFile(composePath, "utf8");
    expect(compose).toContain("/volume1/docker/lawlink/postgres");
    expect(compose).toContain("/volume1/docker/lawlink/storage");
    expect(compose).toContain("/volume1/docker/lawlink/imports");
  });

  it("Caddy 不缓存业务响应", async () => {
    const caddy = await fs.readFile(caddyPath, "utf8");
    expect(caddy).toContain("reverse_proxy app:3000");
    expect(caddy).not.toMatch(/cache/i);
  });
});
```

Run:

```powershell
npm run test:run -- src/tests/lib/nas-deployment-contract.test.ts
```

Expected: FAIL because deployment files do not exist.

**Step 2: Create NAS compose**

```yaml
# deploy/nas/compose.yaml
name: lawlink

services:
  db:
    image: postgres:16-alpine
    container_name: lawlink-db
    restart: unless-stopped
    environment:
      POSTGRES_DB: ${POSTGRES_DB}
      POSTGRES_USER: ${POSTGRES_USER}
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
    volumes:
      - /volume1/docker/lawlink/postgres:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U ${POSTGRES_USER} -d ${POSTGRES_DB}"]
      interval: 10s
      timeout: 5s
      retries: 10
    networks:
      - lawlink-internal

  app:
    image: ${LAWLINK_IMAGE}
    container_name: lawlink-app
    restart: unless-stopped
    depends_on:
      db:
        condition: service_healthy
    environment:
      DATABASE_URL: postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@db:5432/${POSTGRES_DB}?schema=public
      NEXTAUTH_SECRET: ${NEXTAUTH_SECRET}
      NEXTAUTH_URL: ${NEXTAUTH_URL}
      STORAGE_ENCRYPTION_KEY: ${STORAGE_ENCRYPTION_KEY}
      APP_STORAGE_DIR: /app/storage
      DISABLE_CRON: ${DISABLE_CRON:-0}
    volumes:
      - /volume1/docker/lawlink/storage:/app/storage
      - /volume1/docker/lawlink/imports:/app/imports
      - /volume1/docker/lawlink/logs:/app/logs
      - /volume1/docker/lawlink/backups:/app/backups
    networks:
      - lawlink-internal

  caddy:
    image: caddy:2-alpine
    container_name: lawlink-caddy
    restart: unless-stopped
    depends_on:
      - app
    ports:
      - "9080:80"
      - "9443:443"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - /volume1/docker/lawlink/caddy-data:/data
      - /volume1/docker/lawlink/caddy-config:/config
    networks:
      - lawlink-internal

networks:
  lawlink-internal:
    driver: bridge
```

`deploy/nas/.env.example`:

```dotenv
LAWLINK_IMAGE=ghcr.io/OWNER/lawlink@sha256:REPLACE_WITH_TESTED_ARM64_DIGEST
POSTGRES_DB=lawlink
POSTGRES_USER=lawlink
POSTGRES_PASSWORD=REPLACE_RANDOM
NEXTAUTH_SECRET=REPLACE_RANDOM
NEXTAUTH_URL=https://lawlink.hlhlawyer.cn
STORAGE_ENCRYPTION_KEY=REPLACE_RANDOM
DISABLE_CRON=0
```

`deploy/nas/Caddyfile`:

```caddyfile
lawlink.hlhlawyer.cn {
  reverse_proxy app:3000
  encode zstd gzip
  header {
    Strict-Transport-Security "max-age=31536000; includeSubDomains"
    X-Content-Type-Options "nosniff"
    Referrer-Policy "strict-origin-when-cross-origin"
  }
}
```

Use a Caddy build/config that obtains the certificate through an approved ACME method without exposing NAS management ports. Record the chosen method in `deploy/nas/README.md`.

**Step 3: Run tests**

```powershell
npm run test:run -- src/tests/lib/nas-deployment-contract.test.ts
```

Expected: PASS.

**Step 4: Commit**

```powershell
git add deploy/nas src/tests/lib/nas-deployment-contract.test.ts
git commit -m "feat: add NAS deployment contract"
```

## Task 2: Add Tencent Cloud TLS relay configuration

**Files:**

- Create: `deploy/cloud/nginx-lawlink-stream.conf`
- Create: `deploy/cloud/wireguard.example.conf`
- Create: `deploy/cloud/README.md`
- Create: `src/tests/lib/cloud-relay-contract.test.ts`

**Step 1: Write failing relay tests**

```ts
// src/tests/lib/cloud-relay-contract.test.ts
// @vitest-environment node
import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const streamPath = path.join(root, "deploy/cloud/nginx-lawlink-stream.conf");

describe("腾讯云 TLS 中转契约", () => {
  it("80 和 443 都转发到 NAS WireGuard 地址", async () => {
    const config = await fs.readFile(streamPath, "utf8");
    expect(config).toContain("listen 80");
    expect(config).toContain("listen 443");
    expect(config).toContain("10.88.0.2:9080");
    expect(config).toContain("10.88.0.2:9443");
  });

  it("不配置 proxy_pass HTTP upstream，保持 TLS 透传", async () => {
    const config = await fs.readFile(streamPath, "utf8");
    expect(config).not.toContain("proxy_set_header Host");
    expect(config).not.toContain("ssl_termination");
  });
});
```

**Step 2: Add stream config**

```nginx
stream {
    upstream lawlink_http {
        server 10.88.0.2:9080;
    }

    upstream lawlink_https {
        server 10.88.0.2:9443;
    }

    server {
        listen 80;
        proxy_pass lawlink_http;
        proxy_connect_timeout 5s;
        proxy_timeout 30m;
    }

    server {
        listen 443;
        proxy_pass lawlink_https;
        proxy_connect_timeout 5s;
        proxy_timeout 30m;
    }
}
```

The README must require:

- Cloud security group only permits 22 from an administrator IP, 80 and 443 publicly.
- No PostgreSQL or NAS management ports.
- No request-body logging.
- Cloud old LawLink container stops before final cutover.
- Install the Nginx `stream` module when the current Nginx package does not include it.

**Step 3: Run test and commit**

```powershell
npm run test:run -- src/tests/lib/cloud-relay-contract.test.ts
git add deploy/cloud src/tests/lib/cloud-relay-contract.test.ts
git commit -m "feat: add secure cloud relay configuration"
```

## Task 3: Add reproducible ARM64 image build

**Files:**

- Create: `.github/workflows/lawlink-arm64.yml`
- Create: `scripts/write-image-digest.mjs`
- Create: `src/tests/lib/arm64-workflow-contract.test.ts`

**Step 1: Write failing workflow tests**

```ts
// src/tests/lib/arm64-workflow-contract.test.ts
// @vitest-environment node
import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("ARM64 构建", () => {
  it("只生成 linux/arm64 镜像", async () => {
    const workflow = await fs.readFile(
      path.join(process.cwd(), ".github/workflows/lawlink-arm64.yml"),
      "utf8",
    );
    expect(workflow).toContain("platforms: linux/arm64");
    expect(workflow).toContain("push: true");
  });
});
```

**Step 2: Add workflow**

The workflow must:

- Trigger manually and on version tags.
- Use Buildx.
- Build `linux/arm64`.
- Run Prisma generate and build inside the image.
- Push to a private GitHub Container Registry or the firm’s private registry.
- Output the immutable image digest.

Do not run the Next.js production build on the 8GB NAS.

**Step 3: Run test and commit**

```powershell
npm run test:run -- src/tests/lib/arm64-workflow-contract.test.ts
git add .github/workflows/lawlink-arm64.yml scripts/write-image-digest.mjs src/tests/lib/arm64-workflow-contract.test.ts
git commit -m "build: add ARM64 LawLink image workflow"
```

## Task 4: Add enterprise archive Prisma schema

**Files:**

- Create: `src/tests/lib/enterprise-schema.test.ts`
- Create: `src/tests/integration/enterprise-schema.postgres.test.ts`
- Create: `src/tests/integration/enterprise-schema-postgres-config.ts`
- Create: `src/tests/lib/enterprise-schema-postgres-config.test.ts`
- Create: `src/tests/lib/enterprise-ci-workflow.test.ts`
- Modify: `prisma/schema.prisma`
- Create: `prisma/migrations/20261202150000_enterprise_archive/migration.sql`
- Create: `prisma/migrations/20261202151000_client_enterprise_archive_link/migration.sql`
- Modify: `.github/workflows/ci.yml`
- Modify: `docs/plans/2026-12-02-local-nas-enterprise-archive-design.md`
- Modify: `docs/plans/2026-12-02-local-nas-enterprise-archive.md`

**Step 1: Write failing schema test**

```ts
// src/tests/lib/enterprise-schema.test.ts
// @vitest-environment node
import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";

const models = () =>
  Prisma.dmmf.datamodel.models.map((model) => model.name);

describe("企业档案 Prisma 契约", () => {
  it("包含企业主档和子表", () => {
    expect(models()).toEqual(
      expect.arrayContaining([
        "EnterpriseArchive",
        "EnterprisePhone",
        "EnterpriseEmail",
        "EnterpriseFormerName",
        "EnterpriseIdentifier",
        "EnterpriseImportBatch",
      ]),
    );
  });
});
```

除模型存在性外，测试必须读取迁移 SQL 或数据库 catalog，覆盖：

- USCC 仅保存密文、盲索引、末四位，盲索引唯一。
- `EnterpriseIdentifier` 不存明文原值/规范化值，且不包含 `USCC` 类型。
- 工商日期为 `DATE`，`sourceType` 无默认值。
- 批次外键命名明确、使用 `RESTRICT` 并建立索引。
- 主电话、主邮箱 partial unique index。
- 资本金额、参保人数非负 CHECK。
- `pg_trgm` GIN 索引。
- `EnterpriseArchive` 禁删 trigger 与子表 `RESTRICT`。
- Client 关联位于独立迁移，包含 `lock_timeout` 和维护窗口说明。
- 两个迁移使用 session 级 `SET lock_timeout`，不显式 `BEGIN/COMMIT`。
- 核心迁移首先安装 `pg_trgm`。
- blind index 为 64 位小写 hex，last4 为 4 位 ASCII 字母数字。
- 静态测试必须确认每个 CHECK 引用的列真实存在。
- 迁移文件包含 `_prisma_migrations` 前置检查说明；已应用迁移不得原地修改 checksum。
- 两份迁移成功抵达末尾时执行 `RESET lock_timeout`。
- PostgreSQL 集成测试只读取 `ENTERPRISE_SCHEMA_TEST_DATABASE_URL`，CI 缺失时失败，不读取通用 `DATABASE_URL`。
- 约束断言优先使用 SQLSTATE 和 constraint/index 名称。

**Step 2: Add enums and models**

```prisma
enum EnterpriseSourceType {
  AIQICHA_ENTERPRISE_EXPORT
  MANUAL
  YUANDIAN_ENRICHMENT
}

enum EnterpriseContactKind {
  PRIMARY
  OTHER
}

enum EnterpriseIdentifierType {
  TAXPAYER_ID
  REGISTRATION_NUMBER
  ORGANIZATION_CODE
  OTHER
}

enum EnterpriseImportStatus {
  PREVIEW
  RUNNING
  COMPLETED
  FAILED
}

model EnterpriseArchive {
  id                            String                    @id @default(cuid())
  name                          String
  normalizedName                String
  unifiedSocialCreditCodeEncrypted String
  unifiedSocialCreditCodeBlind  String                    @unique
  unifiedSocialCreditCodeLast4  String
  legalRepresentative           String?
  normalizedLegalRepresentative String?
  registrationStatus            String?
  enterpriseType                String?
  registeredCapitalRaw          String?
  registeredCapitalAmount       Decimal?                  @db.Decimal(24, 4)
  registeredCapitalCurrency     String?
  registeredCapitalUnit         String?
  paidCapitalRaw                String?
  paidCapitalAmount             Decimal?                  @db.Decimal(24, 4)
  paidCapitalCurrency           String?
  paidCapitalUnit               String?
  establishedAt                 DateTime?                 @db.Date
  approvedAt                    DateTime?                 @db.Date
  businessTermRaw               String?
  province                      String?
  city                          String?
  district                      String?
  registeredAddress             String?
  annualReportAddress           String?
  industry                      String?
  insuredCount                  Int?
  website                       String?
  businessScope                 String?
  notes                         String?
  sourceType                    EnterpriseSourceType
  sourceBatchId                 String?
  sourceBatch                   EnterpriseImportBatch?    @relation("EnterpriseArchiveSourceBatch", fields: [sourceBatchId], references: [id], onDelete: Restrict)
  sourceFileSha256              String?
  sourceRowNumber               Int?
  firstImportedAt               DateTime                  @default(now())
  lastImportedAt                DateTime                  @default(now())
  deletedAt                     DateTime?
  phones                        EnterprisePhone[]
  emails                        EnterpriseEmail[]
  formerNames                   EnterpriseFormerName[]
  identifiers                   EnterpriseIdentifier[]
  clients                       Client[]
  createdAt                     DateTime                  @default(now())
  updatedAt                     DateTime                  @updatedAt

  @@index([normalizedName])
  @@index([normalizedLegalRepresentative])
  @@index([province, city, district])
  @@index([industry])
  @@index([registrationStatus])
  @@index([sourceBatchId])
}

model EnterprisePhone {
  id              String                @id @default(cuid())
  enterpriseId    String
  enterprise      EnterpriseArchive     @relation(fields: [enterpriseId], references: [id], onDelete: Restrict)
  encryptedValue  String
  blindIndex      String
  last4           String
  kind            EnterpriseContactKind @default(OTHER)
  sourceIndex     Int?
  isSourceManaged Boolean              @default(true)
  sourceRowNumber Int?
  verifiedAt      DateTime?
  createdAt       DateTime              @default(now())
  updatedAt       DateTime              @updatedAt

  @@unique([enterpriseId, blindIndex])
  @@index([blindIndex])
}

model EnterpriseEmail {
  id              String                @id @default(cuid())
  enterpriseId    String
  enterprise      EnterpriseArchive     @relation(fields: [enterpriseId], references: [id], onDelete: Restrict)
  encryptedValue  String
  blindIndex      String
  last4           String
  domain          String?
  kind            EnterpriseContactKind @default(OTHER)
  sourceIndex     Int?
  isSourceManaged Boolean              @default(true)
  sourceRowNumber Int?
  verifiedAt      DateTime?
  createdAt       DateTime              @default(now())
  updatedAt       DateTime              @updatedAt

  @@unique([enterpriseId, blindIndex])
  @@index([blindIndex])
}

model EnterpriseFormerName {
  id              String                 @id @default(cuid())
  enterpriseId    String
  enterprise      EnterpriseArchive      @relation(fields: [enterpriseId], references: [id], onDelete: Restrict)
  name            String
  normalizedName  String
  sourceBatchId   String?
  sourceBatch     EnterpriseImportBatch? @relation("EnterpriseFormerNameSourceBatch", fields: [sourceBatchId], references: [id], onDelete: Restrict)
  isSourceManaged Boolean          @default(true)
  sourceRowNumber Int?
  createdAt      DateTime          @default(now())

  @@unique([enterpriseId, normalizedName])
  @@index([normalizedName])
  @@index([sourceBatchId])
}

model EnterpriseIdentifier {
  id              String                    @id @default(cuid())
  enterpriseId    String
  enterprise      EnterpriseArchive         @relation(fields: [enterpriseId], references: [id], onDelete: Restrict)
  type            EnterpriseIdentifierType
  label           String?
  encryptedValue  String
  blindIndex      String                    @unique
  last4           String
  sourceBatchId   String?
  sourceBatch     EnterpriseImportBatch?    @relation("EnterpriseIdentifierSourceBatch", fields: [sourceBatchId], references: [id], onDelete: Restrict)
  isSourceManaged Boolean                   @default(true)
  sourceRowNumber Int?
  createdAt       DateTime                  @default(now())

  @@index([enterpriseId])
  @@index([sourceBatchId])
}

model EnterpriseImportBatch {
  id             String                 @id @default(cuid())
  fileName       String
  fileSha256     String                 @unique
  storagePath    String
  importedById   String
  importedBy     User                   @relation("EnterpriseImporter", fields: [importedById], references: [id], onDelete: Restrict)
  status         EnterpriseImportStatus @default(PREVIEW)
  totalRows      Int                    @default(0)
  insertedRows   Int                    @default(0)
  updatedRows    Int                    @default(0)
  skippedRows    Int                    @default(0)
  failedRows     Int                    @default(0)
  errorSummary   Json?
  startedAt      DateTime?
  completedAt    DateTime?
  sourceArchives EnterpriseArchive[]     @relation("EnterpriseArchiveSourceBatch")
  formerNames    EnterpriseFormerName[]  @relation("EnterpriseFormerNameSourceBatch")
  identifiers    EnterpriseIdentifier[] @relation("EnterpriseIdentifierSourceBatch")
  createdAt      DateTime               @default(now())
  updatedAt      DateTime               @updatedAt

  @@index([status, createdAt])
}
```

`EnterpriseArchive` 的盲索引域为 `ENTERPRISE_USCC`。
`EnterpriseIdentifier` 的盲索引域为 `ENTERPRISE_IDENTIFIER:<type>`；`OTHER` 还须包含规范化后的 `label`。

Extend `User`:

```prisma
enterpriseImportBatches EnterpriseImportBatch[] @relation("EnterpriseImporter")
```

Extend `Client`:

```prisma
enterpriseArchiveId String?
enterpriseArchive   EnterpriseArchive? @relation(fields: [enterpriseArchiveId], references: [id], onDelete: SetNull)
@@index([enterpriseArchiveId])
```

When the CRM `SalesLead` schema is present, add:

```prisma
enterpriseArchiveId String?
enterpriseArchive   EnterpriseArchive? @relation(fields: [enterpriseArchiveId], references: [id], onDelete: SetNull)
@@index([enterpriseArchiveId])
```

**Step 3: Add database-only constraints and `pg_trgm` indexes**

核心迁移和 Client 关联迁移均先设置 session 级锁超时：

```sql
SET lock_timeout = '5s';
```

不要显式 `BEGIN/COMMIT`，也不要假定 Prisma 一定把整份迁移放在单一事务中。迁移失败后按实际 catalog 状态检查并人工恢复。

迁移末尾：

```sql
RESET lock_timeout;
```

成功路径不得把 `lock_timeout` 泄漏给后续迁移；失败路径依赖当前 migration connection 关闭，不能依赖末尾 `RESET` 已执行。

核心迁移在任何其他对象之前安装：

```sql
CREATE EXTENSION IF NOT EXISTS pg_trgm;
```

两份迁移均须注明：

- 当前实现环境未连接共享/正式数据库，因此按尚未应用处理。
- 发布前先查询 `_prisma_migrations`。
- 若同名迁移已应用，不得在已应用后原地修改 checksum，必须新增后续迁移。

核心迁移追加：

```sql
CREATE UNIQUE INDEX "EnterprisePhone_enterpriseId_primary_key"
ON "EnterprisePhone"("enterpriseId")
WHERE "kind" = 'PRIMARY';

CREATE UNIQUE INDEX "EnterpriseEmail_enterpriseId_primary_key"
ON "EnterpriseEmail"("enterpriseId")
WHERE "kind" = 'PRIMARY';

ALTER TABLE "EnterpriseArchive"
ADD CONSTRAINT "EnterpriseArchive_registeredCapitalAmount_nonnegative" CHECK ("registeredCapitalAmount" >= 0),
ADD CONSTRAINT "EnterpriseArchive_paidCapitalAmount_nonnegative" CHECK ("paidCapitalAmount" >= 0),
ADD CONSTRAINT "EnterpriseArchive_insuredCount_nonnegative" CHECK ("insuredCount" >= 0);

ALTER TABLE "EnterpriseIdentifier"
ADD CONSTRAINT "EnterpriseIdentifier_other_label_required"
CHECK ("type" <> 'OTHER' OR ("label" IS NOT NULL AND btrim("label") <> ''));

ALTER TABLE "EnterpriseArchive"
ADD CONSTRAINT "EnterpriseArchive_unifiedSocialCreditCodeBlind_format" CHECK ("unifiedSocialCreditCodeBlind" ~ '^[0-9a-f]{64}$'),
ADD CONSTRAINT "EnterpriseArchive_unifiedSocialCreditCodeLast4_format" CHECK ("unifiedSocialCreditCodeLast4" ~ '^[A-Za-z0-9]{4}$');

ALTER TABLE "EnterpriseIdentifier"
ADD CONSTRAINT "EnterpriseIdentifier_blindIndex_format" CHECK ("blindIndex" ~ '^[0-9a-f]{64}$'),
ADD CONSTRAINT "EnterpriseIdentifier_last4_format" CHECK ("last4" ~ '^[A-Za-z0-9]{4}$');

ALTER TABLE "EnterprisePhone"
ADD CONSTRAINT "EnterprisePhone_blindIndex_format" CHECK ("blindIndex" ~ '^[0-9a-f]{64}$'),
ADD CONSTRAINT "EnterprisePhone_last4_format" CHECK ("last4" ~ '^[A-Za-z0-9]{4}$');

ALTER TABLE "EnterpriseEmail"
ADD CONSTRAINT "EnterpriseEmail_blindIndex_format" CHECK ("blindIndex" ~ '^[0-9a-f]{64}$'),
ADD CONSTRAINT "EnterpriseEmail_last4_format" CHECK ("last4" ~ '^[A-Za-z0-9]{4}$');

CREATE OR REPLACE FUNCTION lawlink_prevent_enterprise_archive_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'EnterpriseArchive 禁止硬删除，请设置 deletedAt 软删除';
END;
$$;

CREATE TRIGGER "EnterpriseArchive_no_delete"
BEFORE DELETE ON "EnterpriseArchive"
FOR EACH ROW
EXECUTE FUNCTION lawlink_prevent_enterprise_archive_delete();

COMMENT ON COLUMN "EnterpriseArchive"."unifiedSocialCreditCodeBlind"
IS 'HMAC-SHA256 domain=ENTERPRISE_USCC; input=normalized USCC';

COMMENT ON COLUMN "EnterpriseIdentifier"."blindIndex"
IS 'HMAC-SHA256 domain=ENTERPRISE_IDENTIFIER:<type>[:<label>]; input=normalized identifier';
```

```sql
CREATE INDEX "EnterpriseArchive_normalizedName_trgm"
ON "EnterpriseArchive" USING GIN ("normalizedName" gin_trgm_ops);

CREATE INDEX "EnterpriseArchive_legalRepresentative_trgm"
ON "EnterpriseArchive" USING GIN ("normalizedLegalRepresentative" gin_trgm_ops);

CREATE INDEX "EnterpriseFormerName_normalizedName_trgm"
ON "EnterpriseFormerName" USING GIN ("normalizedName" gin_trgm_ops);
```

Client 的 `enterpriseArchiveId`、索引和外键放入 `20261202151000_client_enterprise_archive_link`，迁移注释须明确要求先完成一致性备份并在维护窗口执行。

扩展或后续 DDL 失败时：

1. 查询 `_prisma_migrations` 与 catalog，确认 enum、table、index、constraint、trigger、extension 的实际状态。
2. 需要清理时先备份并审批，只按明确对象名逐项处理。
3. 精确清理后可执行 `prisma migrate resolve --rolled-back <migration_name>`。
4. 禁止宽范围 `DROP`、`DROP SCHEMA`、`TRUNCATE`，不实现自动清理脚本。
5. `pg_trgm` 权限不足时由 DBA 审批预安装，不授予迁移角色超级用户。

**Step 4: Generate, migrate, test**

```powershell
npm run prisma:generate
npm run prisma:validate
npm run test:run -- src/tests/lib/enterprise-schema.test.ts
```

Expected: PASS。仅在具备隔离测试库和明确维护窗口时执行 `prisma migrate deploy`；否则只做 schema 校验、生成和迁移 SQL 静态检查，不得连接正式业务库。

真实 PostgreSQL 验证只在专用测试库运行：

```powershell
$env:ENTERPRISE_SCHEMA_TEST_DATABASE_URL = "postgresql://..."
npm run test:run -- src/tests/integration/enterprise-schema.postgres.test.ts
```

测试只读取 `ENTERPRISE_SCHEMA_TEST_DATABASE_URL`，不得回退到通用 `DATABASE_URL`。CI 缺少该变量时必须失败；本地未配置时可 skipped。URL 必须指向库名含 `test`、`ci` 或 `integration` 的 PostgreSQL，并拒绝 production/live/shared 明显标记。

测试须使用事务回滚清理数据，验证 catalog、checksum、约束、trigger 和 `RESTRICT` 行为。约束错误优先断言 SQLSTATE 和 constraint/index 名称，减少对英文错误文本的依赖。

CI 流程必须复现为：

```text
postgres 维护库健康
→ 一次性创建 lawlink_ci 与 lawlink_shadow
→ schema drift 检查
→ prisma migrate deploy 一次
→ lint
→ typecheck
→ seed
→ 全量 test
→ build
```

`.github/workflows/ci.yml` 使用本地 PostgreSQL service：

- 维护/健康检查库为 `postgres`。
- `DATABASE_URL=postgresql://lawlink:lawlink@localhost:5432/lawlink_ci?schema=public`
- `ENTERPRISE_SCHEMA_TEST_DATABASE_URL` 与 `DATABASE_URL` 指向同一个 `localhost/lawlink_ci`。
- `SHADOW_DATABASE_URL` 指向 `localhost/lawlink_shadow`。
- `lawlink_ci` 与 `lawlink_shadow` 只在同一个步骤中创建一次。
- `prisma migrate deploy` 只执行一次，并使用上述 `DATABASE_URL`。
- 全量 `npm run test:run` 在迁移后执行，使 PostgreSQL 集成测试在 CI 中实际运行而不是 skip。

CI 环境守卫：

- 严格识别 `CI=true` 或 `CI=1`；`CI=false`、`CI=0` 和其他值不启用 CI 严格模式。
- PostgreSQL 集成测试只读取 `ENTERPRISE_SCHEMA_TEST_DATABASE_URL`，不读取或回退到通用 `DATABASE_URL`。
- CI 缺少 `ENTERPRISE_SCHEMA_TEST_DATABASE_URL` 时必须失败；本地未设置时才可以 skip。
- 测试库名必须含 `test`、`ci` 或 `integration`，并拒绝 production/live/shared 明显标记。
- 建库、迁移和测试步骤不得设置 `continue-on-error: true`。

**P3 后续建议：** CI workflow 测试可继续收紧为断言 `CREATE DATABASE lawlink_shadow` 早于 schema drift、建库与迁移步骤没有条件 `if`，防止未来重排或用条件步骤绕过新库验证。

**Step 5: Commit**

```powershell
git add `
  .github/workflows/ci.yml `
  prisma/schema.prisma `
  prisma/migrations/20261202150000_enterprise_archive `
  prisma/migrations/20261202151000_client_enterprise_archive_link `
  src/tests/lib/enterprise-schema.test.ts `
  src/tests/integration/enterprise-schema.postgres.test.ts `
  src/tests/integration/enterprise-schema-postgres-config.ts `
  src/tests/lib/enterprise-schema-postgres-config.test.ts `
  src/tests/lib/enterprise-ci-workflow.test.ts `
  docs/plans/2026-12-02-local-nas-enterprise-archive-design.md `
  docs/plans/2026-12-02-local-nas-enterprise-archive.md
git commit -m "fix: complete enterprise archive schema"
```

## Task 5: Add enterprise data normalization

**Files:**

- Create: `src/lib/enterprise/normalize.ts`
- Create: `src/tests/lib/enterprise-normalize.test.ts`

**Step 1: Write failing tests**

```ts
// src/tests/lib/enterprise-normalize.test.ts
import { describe, expect, it } from "vitest";
import {
  cleanEnterpriseText,
  normalizeEnterpriseName,
  normalizeEnterprisePhone,
  parseCapital,
  parseEnterpriseDate,
  splitEnterpriseMultiValue,
} from "@/lib/enterprise/normalize";

describe("企业档案归一化", () => {
  it("占位符转为空值", () => {
    for (const value of ["-", "--", "暂无", "无", "/"]) {
      expect(cleanEnterpriseText(value)).toBeNull();
    }
  });

  it("企业名称统一全角与空白", () => {
    expect(normalizeEnterpriseName("  上海　示例 有限公司 ")).toBe(
      "上海示例有限公司",
    );
  });

  it("电话保留数字和国际区号", () => {
    expect(normalizeEnterprisePhone("+86 (010) 1234-5678")).toBe(
      "+861012345678",
    );
  });

  it("一格多值按逗号、分号、顿号和竖线拆分", () => {
    expect(
      splitEnterpriseMultiValue("A,B；C、D|E"),
    ).toEqual(["A", "B", "C", "D", "E"]);
  });

  it("解析万(元)注册资本", () => {
    expect(parseCapital("1000万(元)")).toEqual({
      raw: "1000万(元)",
      amount: "1000",
      unit: "万",
      currency: "CNY",
    });
  });

  it("解析万(美元)注册资本", () => {
    expect(parseCapital("500万(美元)")).toEqual({
      raw: "500万(美元)",
      amount: "500",
      unit: "万",
      currency: "USD",
    });
  });

  it("拒绝无效日期", () => {
    expect(parseEnterpriseDate("2026-13-50")).toBeNull();
  });
});
```

**Step 2: Implement normalization**

Implement with `String.prototype.normalize("NFKC")`.

`parseCapital` must:

- Return `null` for placeholders.
- Remove commas from the numeric part.
- Support `万(元)` and `万(美元)`.
- Preserve raw text.
- Use decimal string values to avoid floating-point loss before Prisma Decimal conversion.

`splitEnterpriseMultiValue` must:

- Split on `,`, `，`, `;`, `；`, `、`, `|`, and newlines.
- Trim and deduplicate.
- Remove placeholders.

**Step 3: Run tests**

```powershell
npm run test:run -- src/tests/lib/enterprise-normalize.test.ts
```

Expected: PASS.

**Step 4: Commit**

```powershell
git add src/lib/enterprise/normalize.ts src/tests/lib/enterprise-normalize.test.ts
git commit -m "feat: normalize imported enterprise data"
```

## Task 6: Add encrypted enterprise contact storage

**Files:**

- Create: `src/lib/enterprise/contact-crypto.ts`
- Create: `src/server/enterprise/contact-storage.ts`
- Create: `src/tests/lib/enterprise-contact-crypto.test.ts`
- Create: `src/tests/server/enterprise-contact-storage.test.ts`
- Create: `src/tests/integration/enterprise-contact-storage.postgres.test.ts`

**Step 1: Write failing crypto test**

```ts
// src/tests/lib/enterprise-contact-crypto.test.ts
// @vitest-environment node
import { beforeAll, describe, expect, it } from "vitest";
import {
  blindEnterpriseContact,
  blindEnterpriseIdentifier,
  blindEnterpriseUscc,
  decryptEnterpriseContact,
  encryptEnterpriseContact,
} from "@/lib/enterprise/contact-crypto";

describe("企业联系方式加密", () => {
  beforeAll(() => {
    process.env.STORAGE_ENCRYPTION_KEY = Buffer.alloc(32, 8).toString("base64");
  });

  it("加密后可解密", () => {
    const encrypted = encryptEnterpriseContact("PHONE", "13800000000");
    expect(decryptEnterpriseContact(encrypted)).toBe("13800000000");
  });

  it("同一号码盲索引稳定，不同域不碰撞", () => {
    expect(blindEnterpriseContact("PHONE", "13800000000")).toBe(
      blindEnterpriseContact("PHONE", "13800000000"),
    );
    expect(blindEnterpriseContact("PHONE", "13800000000")).not.toBe(
      blindEnterpriseContact("EMAIL", "13800000000"),
    );
    expect(blindEnterpriseContact("PHONE", "13800000000")).toMatch(
      /^[0-9a-f]{64}$/,
    );
  });

  it("USCC 与编号类型和 OTHER label 使用不同域", () => {
    const normalized = "91440300MA5T000001";
    expect(blindEnterpriseUscc(normalized)).not.toBe(
      blindEnterpriseIdentifier("TAXPAYER_ID", normalized),
    );
    expect(blindEnterpriseIdentifier("TAXPAYER_ID", normalized)).not.toBe(
      blindEnterpriseIdentifier("REGISTRATION_NUMBER", normalized),
    );
    expect(blindEnterpriseIdentifier("OTHER", normalized, "CUSTOM_A")).not.toBe(
      blindEnterpriseIdentifier("OTHER", normalized, "CUSTOM_B"),
    );
  });
});
```

**Step 2: Implement**

Reuse the same `STORAGE_ENCRYPTION_KEY` master key, but derive independent
encryption and HMAC keys for every logical domain.

- HKDF domain separation for both AES key and HMAC key:
  - `lawlink:enterprise:phone:v1`
  - `lawlink:enterprise:email:v1`
  - `lawlink:enterprise:uscc:v1`
  - `lawlink:enterprise:identifier:<TYPE>:v1`
  - `lawlink:enterprise:identifier:OTHER:<NORMALIZED_LABEL>:v1`
- AES-256-GCM 密文使用域派生密钥，并把版本、域和类型放入 AAD。密文格式为
  `v1.<iv>.<authTag>.<ciphertext>`，解密必须声明期望域；跨 phone/email/
  USCC/identifier 或跨编号类型解密必须认证失败。版本前缀保留未来 `v2`
  的分支空间。
- Store encrypted contact value and HMAC blind index.
- Sealed 结果只返回 `encryptedValue`、`blindIndex`、`last4`，不得返回任何完整
  规范化明文。
- Phone last4 取规范化号码数字末 4 位；email、USCC 和 identifier 统一从
  规范化值的 ASCII 字母数字序列取末 4 位（`admin@example.com -> ecom`），
  不足 4 位时拒绝，不自行补位。
- 企业编号与 USCC 同样只保存密文、域分离 HMAC 盲索引和末四位。
- `OTHER` 编号的 HMAC 域必须包含规范化后的 `label`。
- 导出 `blindEnterpriseUscc`、`blindEnterpriseIdentifier` 及对应的加密/解密 helper，供导入和精确检索复用。
- 所有 HMAC helper 输出 64 位小写 hex，数据库 CHECK 按该格式验证。
- `OTHER` 等潜在高基数域不得使用无界进程内缓存；域密钥按需派生。
- Plaintext is never logged.

`upsertEnterprisePhones(tx, enterpriseId, values)`:

- Normalize and deduplicate.
- Match by `(enterpriseId, blindIndex)`; merging the same blind index must not create duplicate rows.
- 调用前必须 `SELECT ... FROM "EnterpriseArchive" WHERE id = $1 FOR UPDATE`，
  取得企业行锁后再读取和协调子表。
- Existing manual rows are authoritative: preserve manual value, kind and verification state.
- A manual `PRIMARY` always wins over imported source data.
- A source-managed `PRIMARY` may be updated only when no manual primary exists.
- When the incoming source primary differs, first remove or demote the old source-managed `PRIMARY` in the same transaction, then write the new primary.
- Never automatically promote the first processed value or any upserted row to `PRIMARY`.
- `replaceSourceManaged` 默认 false；只有完整全量导入显式传 true 才清理本次未出现的
  source-managed 行。
- 所有 source 行 `update/delete/demote` 必须同时带
  `{ id, enterpriseId, isSourceManaged: true }` 条件并核对 count；并发人工转换导致
  count 不符时整笔事务失败。
- source 与人工主记录冲突时固定把 source 主值保存为 `OTHER` 并返回安全冲突摘要；
  不提供跳过分支。已有同一人工主记录再次 upsert 返回
  `MANUAL_PRIMARY_PRESERVED`。
- 不保留 `sourceManaged`、`primaryValue` 等兼容别名。

`upsertEnterpriseEmails` follows the same merge and primary coordination rules and persists its own `last4`.

PostgreSQL 集成测试覆盖：人工主记录与 source 并发、两个导入并发、人工保护/行锁、
partial unique 冲突整笔回滚。本地无专用测试库时 skip；CI 设置
`ENTERPRISE_SCHEMA_TEST_DATABASE_URL` 后必须执行。

**Step 3: Run tests and commit**

```powershell
npm run test:run -- src/tests/lib/enterprise-contact-crypto.test.ts src/tests/server/enterprise-contact-storage.test.ts
git add src/lib/enterprise/contact-crypto.ts src/server/enterprise/contact-storage.ts src/tests/lib/enterprise-contact-crypto.test.ts src/tests/server/enterprise-contact-storage.test.ts src/tests/integration/enterprise-contact-storage.postgres.test.ts
git commit -m "fix: harden enterprise contact storage"
```

## Task 7: Parse the fixed Aiqicha export format

**Files:**

- Create: `src/server/enterprise/import-schema.ts`
- Create: `src/server/enterprise/import-xml.ts`
- Create: `src/server/enterprise/import-workspace.ts`
- Create: `src/server/enterprise/parser.ts`
- Create: `src/tests/server/enterprise-import-parser.test.ts`

**Workspace security contract:**

- 临时文件统一放在配置 temp root 下的 `.lawlink-aiqicha-root/`，目录权限 `0700`；若配置值本身已是该目录则直接使用。
- 每个导入 workspace 必须创建 `.lawlink-aiqicha-workspace.json` marker，权限 `0600`，包含与目录名一致的随机 `workspaceId`、`pid`、进程启动随机 `processToken`、`createdAt`、`updatedAt` 和 `state=ACTIVE`。
- 当前 lease 假定单实例/单进程导入；多进程部署必须改用共享 lease，当前不支持。
- 进程内 active workspace registry 与 `processToken` 同时命中时保守跳过；旧进程、PID 复用、未知 token 或 registry 缺失的 ACTIVE marker 超过 `staleWorkspaceMs` 后可清理。
- marker 与 abandoned sidecar 均先在同目录随机 `*.tmp` 上以 `wx`/`0600` 创建，完整写入并 `fsync`，目标不存在时才 rename；Windows `rename`/hard-link 返回 EBADF 时使用 `COPYFILE_EXCL` 独占发布并再次 fsync 目标，失败清理 temp，不覆盖已有目标。
- cleanup 失败时创建独立 `.lawlink-aiqicha-workspace.abandoned.json` sidecar，包含 `workspaceId`、`processToken`、PID 和 `abandonedAt`，不修改 marker；janitor 优先校验 sidecar，不受 PID/registry 保护。
- invalid sidecar 必须计入 failure count 和安全日志，然后继续按 ACTIVE marker/token/registry 规则判断；invalid marker 同样计数，不能永久静默保留。
- sidecar 异常或创建失败只发安全事件，原始 cleanup 错误和后续重试语义保持不变。
- `staleWorkspaceMs` 默认 24 小时；必须是有限整数且至少 1 小时。
- janitor 失败只输出白名单 FS code 和通用计数，不输出路径、企业数据、电话或邮箱。

**Step 1: Write a failing parser test**

The test must generate a small synthetic workbook with ExcelJS, not use real user data.

```ts
// src/tests/server/enterprise-import-parser.test.ts
// @vitest-environment node
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { parseAiqichaWorkbook } from "@/server/enterprise/parser";

async function workbookBuffer() {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("公司查询导出数据");
  sheet.addRow(["企业查询导出数据"]);
  sheet.addRow(["导出说明"]);
  sheet.addRow([
    "企业名称",
    "经营状态",
    "法定代表人",
    "注册资本",
    "实缴资本",
    "成立日期",
    "核准日期",
    "营业期限",
    "所属省份",
    "所属城市",
    "所属区县",
    "电话",
    "更多电话",
    "邮箱",
    "更多邮箱",
    "统一社会信用代码",
    "纳税人识别号",
    "工商注册号",
    "组织机构代码",
    "参保人数",
    "企业类型",
    "所属行业",
    "曾用名",
    "注册地址",
    "最新年报地址",
    "网址",
    "经营范围",
  ]);
  sheet.addRow([
    "测试科技有限公司",
    "在业",
    "测试法人",
    "1000万(元)",
    "-",
    "2020-01-02",
    "2025-01-02",
    "长期",
    "广东省",
    "深圳市",
    "南山区",
    "13800000000",
    "0755-12345678,13800000001",
    "test@example.com",
    "-",
    "91440300MA5T000001",
    "91440300MA5T000001",
    "440300000000001",
    "000000001",
    "10",
    "有限责任公司",
    "科技推广和应用服务业",
    "旧测试科技有限公司",
    "测试地址",
    "-",
    "-",
    "技术开发；技术咨询。",
  ]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

describe("爱企查固定模板解析", () => {
  it("识别第 3 行表头并解析企业行", async () => {
    const rows = await parseAiqichaWorkbook(await workbookBuffer());
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]).toMatchObject({
      name: "测试科技有限公司",
      unifiedSocialCreditCode: "91440300MA5T000001",
      primaryPhone: "13800000000",
      formerNames: ["旧测试科技有限公司"],
      phones: ["13800000000", "075512345678", "13800000001"],
    });
  });
});
```

`phones` 只保存 `normalizeEnterprisePhone` 输出的可检索数字或 `+` 号码，不使用
原始显示格式拼接。原始展示值继续由源工作簿、导入预览和审计上下文保留；如后续
DTO 需要独立展示字段，应另设字段，不得混入 `phones`。

**Step 2: Implement fixed schema**

`import-schema.ts` defines the exact 27 headers in source order and verifies row 3 equals the approved list.

`parser.ts`:

- Uses `ExcelJS.stream.xlsx.WorkbookReader`.
- Starts at row 3.
- Rejects a workbook when the header differs.
- Yields parsed rows in batches.
- Keeps source row numbers.
- Collects row-level validation errors without exposing PII in logs.

**Step 3: Add full sample structural test**

Create `scripts/verify-aiqicha-import.ts` that accepts a file path and reports only:

- row count
- valid/invalid USCC count
- duplicate USCC count
- missing-phone count
- valid-date count

It must not print enterprise names or phone numbers.

**Step 4: Run tests and commit**

```powershell
npm run test:run -- src/tests/server/enterprise-import-parser.test.ts
git add src/server/enterprise/import-schema.ts src/server/enterprise/parser.ts scripts/verify-aiqicha-import.ts src/tests/server/enterprise-import-parser.test.ts
git commit -m "feat: parse fixed Aiqicha enterprise export"
```

## Task 8: Add dry-run and transactional import batches

**Files:**

- Create: `src/server/enterprise/importer.ts`
- Create: `src/server/enterprise/import-actions.ts`
- Create: `src/tests/server/enterprise-import.test.ts`
- Modify: `deploy/nas/compose.yaml`
- Modify: `deploy/nas/.env.example`

**Step 1: Write failing idempotency tests**

```ts
// src/tests/server/enterprise-import.test.ts
// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  classifyImportRecord,
  importFingerprint,
} from "@/server/enterprise/importer";

describe("企业导入幂等", () => {
  it("同一信用代码更新已有企业", () => {
    expect(
      classifyImportRecord({
        incomingUscc: "91440300MA5T000001",
        existingEnterpriseId: "e1",
      }),
    ).toBe("UPDATE");
  });

  it("新信用代码插入企业", () => {
    expect(
      classifyImportRecord({
        incomingUscc: "91440300MA5T000002",
        existingEnterpriseId: null,
      }),
    ).toBe("INSERT");
  });

  it("行指纹不受字段顺序影响", () => {
    expect(importFingerprint({ a: 1, b: "x" })).toBe(
      importFingerprint({ b: "x", a: 1 }),
    );
  });
});
```

同一测试文件还必须覆盖主联系方式替换：

- 已有 `isSourceManaged=true` 的主电话/主邮箱被新导入值替换时，同一事务先删除或降级旧主记录，再写入新主记录。
- 人工维护的主联系方式优先；若导入值与其冲突，保留人工主记录并记录明确冲突结果。
- 禁止仅按 blindIndex 盲 upsert 后直接把新行设为 `PRIMARY`，避免触发 partial unique index。

**Step 2: Add `APP_IMPORT_DIR`**

In NAS compose:

```yaml
environment:
  APP_IMPORT_DIR: /app/imports
```

In `.env.example`:

```dotenv
APP_IMPORT_DIR=/app/imports
```

**Step 3: Implement two-stage import**

`previewEnterpriseImport(file)`:

1. Require `enterprise.import`.
2. Validate extension, MIME and max size.
3. Calculate SHA-256.
4. Store source in `/app/imports/enterprise-aiqicha/<yyyymm>/<sha256>.xlsx`.
5. Parse and classify all rows.
6. Create `EnterpriseImportBatch(PREVIEW)`.
7. Return counts and masked sample errors.

`applyEnterpriseImport(batchId)`:

1. Require `enterprise.import`.
2. Re-read the stored file.
3. Process rows in batches of 500.
4. Use a transaction per batch.
5. Upsert enterprise by `unifiedSocialCreditCodeBlind = blindEnterpriseUscc(normalized)`.
6. Encrypt USCC and identifiers before writing; persist only ciphertext, blind index and last4.
7. Set `sourceType` explicitly from the import source.
8. Replace source-managed phones/emails/former names/identifiers.
   - 先读取并区分人工主联系方式与 source-managed 主联系方式。
   - 人工主联系方式存在时保留人工主记录；新导入主值按明确冲突策略处理。
   - 无人为主记录且主值变化时，在同一事务先删除或降级旧 source-managed `PRIMARY`，再写入新 `PRIMARY`。
   - 不得直接 upsert 两行 `PRIMARY` 造成 partial unique 冲突。
9. Preserve manual notes and manual contact records.
10. Update batch counters.
11. Mark `COMPLETED` only when every row has a final result.

Do not hold one transaction over the full 9,000+ row file.

**Recovery hardening（2026-12-03）**

- 批次保存 `processingToken`、`leaseUntil`、`attempt`。条件抢占覆盖
  `PREVIEW`、`FAILED` 和租约已过期的 `RUNNING`；每个 500 行事务前后续租。
- 新增 `EnterpriseImportRowResult`，以 `(batchId, rowNumber)` 唯一记录行哈希、
  最终状态、企业 ID、错误代码和处理时间。重试跳过已完成行，批次计数始终由
  行结果表汇总，不在重试时清零。
- preview/apply 均先复制到 `enterprise-aiqicha/.work/<random>/source.xlsx`
  私有快照，受限字节数边复制边计算哈希，并从该快照解析；apply 不再重新打开
  可被替换的原路径。
- 相同哈希命中已有批次时复核源文件；缺失或损坏时用本次私有快照安全重建。
  preview 解析失败不发布最终源文件，所有临时快照在任意异常路径清理。
- 最终源发布、批次创建和无引用清理共享 `pg_advisory_xact_lock`（按文件
  SHA-256 派生双 32 位 key）。每日 janitor 清理租约超期的 `.work` 与哈希匹配、
  且无批次引用的陈旧最终源；失败日志只含随机扫描 ID、计数与白名单 fsCode。
- `.work` 使用不可变 `lease-<ms>-<uuid>.json`（`wx`/0600/fsync），续租创建新
  lease 并尽力删除旧 lease；janitor 删除前先创建 `claim-<uuid>.json`，再复核
  最新有效 lease。worker 首次检查、写入 lease 后二次检查、旧 lease 扫描前均
  把 claim/目录消失统一视为 `LEASE_LOST`，避免 TOCTOU。
- `EnterpriseImportRowResult.enterpriseId` 关联企业主档并 `ON DELETE SET NULL`，
  硬删除企业时保留导入行结果。
- `backup.sh` 生成仅含正式 xlsx 的 `imports.tar.gz`（排除 `.work`），manifest
  记录 `imports_path`；`restore.sh` 按数据库、附件、imports 顺序恢复。加密恢复
  先在 staging 完成 manifest、SHA256、解密、tar 可读性和 `pg_restore --list`
  预检，再执行破坏性恢复；staging 使用 0700/0600、信号 trap 与过期目录清理。
  无口令且未显式允许明文时 backup 在 `pg_dump` 前失败；加密失败清理不完整产物。
- 标准 `docker-compose.yml`、NAS Compose、Dockerfile 与忽略文件统一接入
  `APP_IMPORT_DIR=/app/imports`；`imports/` 不进入 Git 或 Docker build context。

**Step 4: Run tests and commit**

```powershell
npm run test:run -- src/tests/server/enterprise-import.test.ts
git add src/server/enterprise/importer.ts src/server/enterprise/import-actions.ts src/tests/server/enterprise-import.test.ts deploy/nas/compose.yaml deploy/nas/.env.example
git commit -m "feat: add staged enterprise import"
```

## Task 9: Implement exact-first enterprise search

**Files:**

- Create: `src/server/enterprise/search.ts`
- Create: `src/tests/server/enterprise-search.test.ts`
- Create: `src/tests/server/enterprise-search-sql.test.ts`
- Create: `src/tests/integration/enterprise-search.postgres.test.ts`
- Modify: `src/lib/enterprise/contact-crypto.ts`
- Modify: `src/tests/lib/enterprise-contact-crypto.test.ts`

**Step 1: Write failing ranking tests**

```ts
// src/tests/server/enterprise-search.test.ts
import { describe, expect, it } from "vitest";
import {
  classifyEnterpriseQuery,
  mergeEnterpriseSearchResults,
} from "@/server/enterprise/search";

describe("企业检索", () => {
  it("识别 18 位 USCC", () => {
    expect(classifyEnterpriseQuery("91440300MA5T000001")).toEqual({
      kind: "USCC",
      normalized: "91440300MA5T000001",
    });
  });

  it("识别手机号", () => {
    expect(classifyEnterpriseQuery("138-0000-0000")).toEqual({
      kind: "PHONE",
      normalized: "13800000000",
    });
  });

  it("USCC 精确结果排在模糊名称之前", () => {
    const merged = mergeEnterpriseSearchResults([
      { id: "fuzzy", rank: 70 },
      { id: "exact", rank: 100 },
    ]);
    expect(merged.map((item) => item.id)).toEqual(["exact", "fuzzy"]);
  });
});
```

**Step 2: Implement query classification**

```ts
export function classifyEnterpriseQuery(input: string) {
  const value = input.normalize("NFKC").trim();
  const compact = value.toUpperCase().replace(/[\s-]/g, "");
  if (/^[0-9A-HJ-NPQRTUWXY]{18}$/.test(compact)) {
    return { kind: "USCC", normalized: compact };
  }
  const phone = normalizeEnterprisePhone(value);
  if (/^\+?\d{7,15}$/.test(phone)) {
    return { kind: "PHONE", normalized: phone };
  }
  return { kind: "TEXT", normalized: normalizeEnterpriseName(value) };
}
```

**Step 3: Implement exact search**

For USCC:

```ts
prisma.enterpriseArchive.findUnique({
  where: { unifiedSocialCreditCodeBlind: blindEnterpriseUscc(normalized) },
});
```

For identifiers:

```ts
const blindIndexes = [
  blindEnterpriseIdentifier("TAXPAYER_ID", normalized),
  blindEnterpriseIdentifier("REGISTRATION_NUMBER", normalized),
  blindEnterpriseIdentifier("ORGANIZATION_CODE", normalized),
];
prisma.enterpriseIdentifier.findMany({
  where: { blindIndex: { in: blindIndexes } },
  include: { enterprise: true },
});
```

`OTHER` 编号仅在用户明确选择或提供 `label` 时，以该规范化标签生成独立盲索引后检索。

For phone/email:

```ts
prisma.enterprisePhone.findMany({
  where: { blindIndex: blindEnterpriseContact("PHONE", normalized) },
  include: { enterprise: true },
});
```

**Step 4: Implement fuzzy fallback**

Use bounded, deterministic candidate branches. Candidate conditions may only
use equality, escaped `ILIKE`, or the pg_trgm `%` operator. Every exact,
prefix, contains, trigram and legal-representative branch has its own `LIMIT
50` and deterministic `ORDER BY`. Each branch SELECT that contains
`ORDER BY`/`LIMIT` must be wrapped in parentheses before `UNION ALL`;
PostgreSQL does not permit another top-level clause before the union keyword.
The outer query only deduplicates and ranks the resulting bounded candidate
set. Exact and prefix matches therefore have their own slots and cannot be
displaced by lower-confidence fuzzy rows. The final result is still the
documented Top 30.

For queries of three or more characters there are eight name/former branches:
current exact, former exact, current prefix, former prefix, current contains,
former contains, current trigram and former trigram. For two-character queries
the six equality/prefix/contains branches run as an explicit limited fallback;
trigram branches are omitted. Prefix branches have a fixed score, so their
pre-`LIMIT`/final same-layer ordering is `updatedAt DESC, id ASC`, not
similarity. Former-name branches use `DISTINCT ON (enterpriseId)` before their
branch limit, selecting the best alias by similarity and alias ID, so one
enterprise with many historical names cannot occupy multiple slots.

```ts
await prisma.$transaction(async (tx) => {
  if (queryLength === 2) {
    await tx.$queryRaw(Prisma.sql`
      SELECT set_config('statement_timeout', '2000ms', true)
    `);
  } else {
    // >= 3 字符时名称和法人候选统一使用 0.22 `%` 候选。
    await tx.$queryRaw(Prisma.sql`
      SELECT set_config('pg_trgm.similarity_threshold', '0.22', true)
    `);
  }
  const names = await tx.$queryRaw(/* bounded name/former branches */);
  const legalRepresentatives = await tx.$queryRaw(
    /* self-contained bounded legalRepresentative builder */
  );
  return [...names, ...legalRepresentatives];
}, queryLength === 2 ? { timeout: 2500 } : undefined);
```

For three-or-more-character queries the legal builder is self-contained:
inside the same 0.22-threshold transaction it uses a bounded `%` candidate
subquery, computes `similarity`, and applies an explicit outer
`similarity >= 0.35` filter. The final rank uses the shared
`legalRepresentativeRank(0.35)` contract (`400 × similarity`, otherwise zero).
No second `set_config` or extra database round-trip is required.

For normalized text of two Unicode characters, current/former name and legal
representative support exact, prefix and contains matching as a limited
fallback. PostgreSQL has no reliable 2-character trigram index for
`ILIKE '%xx%'`; this path may scan and is explicitly **not** claimed as an
indexed trigram match. The search transaction sets a transaction-local
`statement_timeout` of 2,000 ms for each statement and a Prisma interactive
transaction timeout of 2,500 ms for the whole two-statement fallback; these are
not one single total timeout. Every fallback branch remains separately limited
to 50. The documented 9,119-row sample archive is expected to tolerate this
fallback. Larger archives must move to a dedicated bigram solution such as
`pg_bigm` or a generated bigram index rather than increasing these timeouts.
Because pg_trgm returns zero similarity for two-character strings, the
two-character fallback uses explicit branch weights: name/former-name contains
is 500; legal exact/prefix/contains is 400/300/200. These weights are only for
the documented limited fallback and do not change the >=3-character trigram or
0.35 legal contracts.

Three-or-more-character former-name middle substrings are explicitly supported
and tested with a query whose actual pg_trgm similarity is below 0.22, proving
the contains branch is doing the work.

Fuzzy filters (status/industry/province/city/district) apply inside every raw
candidate branch. PostgreSQL integration tests must run only against the
dedicated test database and are skipped locally when
`ENTERPRISE_SCHEMA_TEST_DATABASE_URL` is absent. CI is required to seed at
The current performance corpus inserts 15,000 distribution-varied enterprise
rows and 5,000 former-name rows, runs `VACUUM (ANALYZE)` to
flush the GIN fastupdate pending list, and verify natural
`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` plans separately for current
name middle substring, former name middle substring and legal representative.
The assertions require the concrete trigram GIN index name and no full-table
`Seq Scan` node on the primary/former-name tables, including
`Parallel Seq Scan`. A forced `enable_seqscan = off` plan may remain only as a
supplementary diagnostic, not as the primary proof. On 2026-12-03 the Task9 PG
suite was actually run against a temporary local PostgreSQL 18 ICU zh-CN
database after all migrations: 15/15 passed. CI PostgreSQL 16 validation is
still pending and must not be inferred from the local PG18 result. When
`ENTERPRISE_SCHEMA_TEST_DATABASE_URL` is absent, these tests are skipped, not
passed. The large performance/cleanup transaction and `afterAll` hooks use
120-second timeouts, and the EXPLAIN test uses 180 seconds.

Phone/email exact candidates use a deterministic order:

1. `enterprise.updatedAt DESC`
2. `enterprise.id ASC`
3. contact record `id ASC`

Identifier exact candidates use the same enterprise/record stable tie-breakers.
The schema makes each identifier blind index unique, so one query can yield at
most the standard type matches for an enterprise; the merge-level 30-row
truncation is still tested with synthetic tied candidates.

`OTHER` identifier label normalization, non-empty validation and the 40-Unicode
character limit are implemented once in `contact-crypto.ts` and reused by
search, HMAC/encryption helpers and the import write path. Validation happens
before HMAC with a specific `ActionError`; the top-level search wrapper must
rethrow it rather than collapse it into the generic search failure. No database
migration is added: the schema already enforces non-empty `OTHER` labels, the
new limit is application validation, and adding a database constraint could
break existing rows without a separately approved data assessment.

Ranking:

- USCC exact: 1000.
- Other identifier exact: 950.
- Phone/email exact: 900.
- Current name exact: 800.
- Former name exact: 750.
- Name prefix: 700.
- Name trigram: `600 × similarity`.
- Legal representative: `400 × similarity`.

Return the top 30 unique enterprises after merging.

**Step 5: Run tests and commit**

```powershell
npm run test:run -- src/tests/server/enterprise-search.test.ts src/tests/server/enterprise-search-sql.test.ts src/tests/lib/enterprise-contact-crypto.test.ts
npm run test:run -- src/tests/integration/enterprise-search.postgres.test.ts
git add src/server/enterprise/search.ts src/tests/server/enterprise-search.test.ts src/tests/server/enterprise-search-sql.test.ts src/tests/integration/enterprise-search.postgres.test.ts docs/plans/2026-12-02-local-nas-enterprise-archive.md
git commit -m "feat: search enterprise archives across identifiers"
```

## Task 10: Add enterprise permissions and sensitive reveal audit

**Files:**

- Modify: `src/lib/roles/catalog.ts`
- Create: `src/server/enterprise/access.ts`
- Create: `src/tests/lib/enterprise-permissions.test.ts`
- Create: `src/tests/server/enterprise-access.test.ts`
- Create: `src/tests/integration/enterprise-access.postgres.test.ts`

**Step 1: Write failing permission test**

```ts
// src/tests/lib/enterprise-permissions.test.ts
import { describe, expect, it } from "vitest";
import {
  CLIENT_ADVISOR_ENTERPRISE_GRANTS,
  enterpriseScopeFor,
} from "@/lib/roles/catalog";

describe("企业档案权限", () => {
  it("客户顾问可读但不可导入", () => {
    const user = {
      role: "CLIENT_ADVISOR",
      rolePermissions: CLIENT_ADVISOR_ENTERPRISE_GRANTS,
    };
    expect(enterpriseScopeFor(user, "enterprise.read")).toBe("ALL");
    expect(enterpriseScopeFor(user, "enterprise.import")).toBeUndefined();
  });

  it("合伙人可导入和导出", () => {
    const user = { role: "PRINCIPAL_LAWYER" };
    expect(enterpriseScopeFor(user, "enterprise.import")).toBe("ALL");
    expect(enterpriseScopeFor(user, "enterprise.export")).toBe("ALL");
  });
});
```

**Step 2: Add permissions**

`enterprise.import` 已由 Task8 在权限目录中注册；Task10 只新增其余企业档案权限，
不得重复注册同一 key。

```ts
{ key: "enterprise.read", label: "查看企业档案", group: "企业档案", scopes: ["ALL"] },
{ key: "enterprise.write", label: "维护企业档案", group: "企业档案", scopes: ["ALL"] },
{ key: "enterprise.export", label: "导出企业档案", group: "企业档案", scopes: ["ALL"] },
{ key: "enterprise.sensitive.reveal", label: "查看完整企业联系方式", group: "企业档案", scopes: ["OWN", "ALL"] },
```

```
CLIENT_ADVISOR_ENTERPRISE_GRANTS:
- enterprise.read ALL
- enterprise.sensitive.reveal OWN
PRINCIPAL_ENTERPRISE_GRANTS:
- enterprise.read ALL
- enterprise.write ALL
- enterprise.import ALL
- enterprise.export ALL
- enterprise.sensitive.reveal ALL
```

**Step 3: Add reveal audit**

`revealEnterprisePhone(phoneId)`:

- Requires `enterprise.sensitive.reveal`.
- Uses one Prisma interactive transaction.
- Fixed lock order is `EnterpriseArchive FOR SHARE -> EnterprisePhone FOR SHARE`,
  matching contact writes that lock `EnterpriseArchive` before phone rows.
- First reads only the phone `enterpriseId`; it then locks the enterprise, locks
  and re-reads the phone, and rechecks existence, ownership and soft-delete state.
- Decrypts the single contact.
- Writes `ENTERPRISE_PHONE_REVEAL` through `auditTx` in the same transaction.
- OWN audit detail contains `enterpriseId` and `salesLeadId`; ALL detail contains
  only `enterpriseId`. Neither includes plaintext or ciphertext.
- Never returns all phone numbers in one call.

**Step 4: Run tests and commit**

```powershell
npm run test:run -- src/tests/lib/enterprise-permissions.test.ts
git add src/lib/roles/catalog.ts src/server/enterprise/access.ts src/tests/lib/enterprise-permissions.test.ts
git commit -m "feat: add enterprise archive permissions"
```

**Task 10 verification boundary（2026-12-03）**

- 新增 `enterprise-access.postgres.test.ts` 5 例：事务提交后审计存在、软删除拒绝、
  soft-delete 并发阻塞、联系方式真实写入等待而非 `40P01` 死锁、审计抛错同事务回滚。
- 5 例已在隔离 PostgreSQL 18.1 临时库实际通过；CI 目标 PostgreSQL 16 尚未执行，
  不能据此宣称 PG16 已验证。
- 未设置 `ENTERPRISE_SCHEMA_TEST_DATABASE_URL` 时，集成测试按既有守卫 skipped；
  这不是 PostgreSQL 通过。
- `CLIENT_ADVISOR` 的真实 `UserRole`/`BUILTIN_ROLES` materialization 和
  `SalesLead` OWN predicate 属后续 CRM 依赖；当前生产 OWN 默认 fail-closed。
- Task 11 的 API-specific 401/403 wrapper 不在本任务内。
- 本任务不修改 Schema、migration 或企业搜索代码。

## Task 11: Add enterprise read and detail server APIs

**Files:**

- Create: `src/server/enterprise/actions.ts`
- Create: `src/server/enterprise/detail.ts`
- Create: `src/tests/server/enterprise-actions.test.ts`

**Step 1: Write failing tests**

Cover:

- Search requires `enterprise.read`.
- Detail hides encrypted contact values by default.
- Client advisor receives masked phone/email.
- Partner receives masked values until explicit reveal.
- Soft-deleted enterprises are omitted.

**Step 2: Implement server actions**

- `searchEnterprises({ query, page, filters })`
- `getEnterpriseArchive(id)`
- `listEnterpriseImportBatches()`
- `revealEnterpriseEmail(emailId)`

All actions:

- Use `requireEnterpriseSession`.
- Return server-filtered fields.
- Validate input with Zod.
- Search is a single Top30 page: `page` only accepts `1`; response returns
  `page=1`, `pageSize=30`, snapshot-visible `total`, and `atLimit`.
- `atLimit=true` means the underlying search reached its Top30 cap and may have
  more matches; exactly 30 can also be true.
- Audit search only when the query matches a unique USCC/phone or a detail is opened; do not log ordinary search text.
- `searchEnterprises` starts exactly one outer `RepeatableRead` interactive
  transaction with a 5s timeout; Task9 search and result projection are not run
  in separate transactions.
- Task9 search receives a flat `$transaction` wrapper that reuses the same
  outer `tx` and invokes its callback directly. It must not start a nested
  Prisma transaction.
- Task9 rank/result set, archive summary re-read, PRIMARY phone query, DTO
  schema parse and unique USCC/PHONE `auditTx` all use this one MVCC snapshot.
- Search takes no row locks. Concurrent soft deletion does not block an
  in-flight search: the current response follows its snapshot and a later
  request excludes the row.
- Because search holds no enterprise row locks, concurrent B→A import locking
  cannot form a `40P01` deadlock with an A/B search.
- Detail keeps one `EnterpriseArchive FOR SHARE` lock with an explicit 5s
  timeout, then performs same-transaction detail reads, DTO/schema construction
  and `auditTx`.
- Detail does not expose internal `notes`. Former names, identifiers, phones,
  emails and linked clients are capped at 100 rows each.
- Email reveal follows phone OWN/ALL and lock semantics and is audited as
  `ENTERPRISE_EMAIL_REVEAL`.

**Step 3: Add result projection**

Public result:

```ts
{
  items: [{
    id,
    name,
    unifiedSocialCreditCode,
    legalRepresentative,
    registrationStatus,
    province,
    city,
    district,
    industry,
    maskedPrimaryPhone,
    rank,
    updatedAt,
  }],
  total,
  page: 1,
  pageSize: 30,
  atLimit,
}
```

这里的 `unifiedSocialCreditCode` 是服务层解密后的授权 DTO 字段；数据库只保存密文、盲索引和末四位。

Never include businessScope in list results.

**Step 4: Run tests and commit**

```powershell
npm run test:run -- src/tests/server/enterprise-actions.test.ts
git add src/server/enterprise/actions.ts src/server/enterprise/detail.ts src/tests/server/enterprise-actions.test.ts
git commit -m "feat: expose enterprise archive queries"
```

**Task 11 verification boundary（2026-12-03）**

- 服务端查询实现为 `src/server/enterprise/actions.ts` 与 `detail.ts`，输入和输出
  均由 strict Zod schema 校验；搜索列表使用批量 archive + PRIMARY phone 查询，
  不逐企业查询。
- `getEnterpriseSession` 提供 API-safe 判权：未登录返回 `null`，无企业权限抛
  `ActionError`；现有 `requireEnterpriseSession` 的 redirect 行为保持不变。
- 新增 `enterprise-actions.postgres.test.ts` 7 例、更新
  `enterprise-access.postgres.test.ts` 为 6 例，共 13 例已在隔离 PostgreSQL
  18.1 临时库实际通过：唯一 USCC 搜索审计、详情解密与 Client 关联、软删除剔除、
  search 快照与并发软删除、detail 并发软删除等待、B→A 导入锁与 A/B 搜索并发
  无 40P01、email reveal 审计与软删除拒绝。
- CI 目标 PostgreSQL 16 尚未执行；未设置 `ENTERPRISE_SCHEMA_TEST_DATABASE_URL`
  时集成测试 skipped，不能表述为 PostgreSQL 通过。
- `SalesLead` 仍未建模，详情固定返回 `salesLeads: []`；CLIENT_ADVISOR 真实
  `UserRole`/`BUILTIN_ROLES` 和 OWN predicate 仍属后续 CRM 依赖。
- 本任务不修改 Schema、migration、企业搜索核心或增加依赖。

## Task 12: Add enterprise search and detail UI

**Files:**

- Create: `src/app/(app)/enterprise/page.tsx`
- Create: `src/app/(app)/enterprise/[id]/page.tsx`
- Create: `src/app/(app)/enterprise/_components/enterprise-search.tsx`
- Create: `src/app/(app)/enterprise/_components/enterprise-result-card.tsx`
- Create: `src/app/(app)/enterprise/_components/enterprise-detail.tsx`
- Modify: `src/components/layout/nav-config.ts`
- Modify: `src/components/layout/sidebar.tsx`
- Modify: `src/components/layout/mobile-bottom-nav.tsx`
- Create: `src/tests/app/enterprise-search.test.tsx`

**Step 1: Write failing UI test**

```tsx
// src/tests/app/enterprise-search.test.tsx
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { EnterpriseSearch } from "@/app/(app)/enterprise/_components/enterprise-search";

vi.mock("@/server/enterprise/actions", () => ({
  searchEnterprises: vi.fn(async () => ({
    items: [],
    total: 0,
    page: 1,
    pageSize: 30,
    atLimit: false,
  })),
}));

describe("企业搜索", () => {
  it("有搜索标签和明确的空状态", async () => {
    render(<EnterpriseSearch />);
    expect(screen.getByRole("searchbox", { name: "搜索企业" })).toBeVisible();
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索企业" }), {
      target: { value: "科技有限公司" },
    });
    fireEvent.submit(screen.getByRole("search"));
    expect(
      await screen.findByText("没有找到匹配企业，请尝试企业简称、信用代码或完整电话"),
    ).toBeVisible();
  });
});
```

**Step 2: Implement search UI**

- Search is primary; no dashboard before the search box.
- Search delay 300ms after typing; explicit Enter search.
- When `atLimit=true`, show “可能还有更多，请补充条件”; do not offer page 2.
- Exact match group appears before fuzzy results.
- Desktop uses a dense table; mobile uses cards.
- No horizontal page scroll.
- Filters: province, city, district, industry, registration status.
- Result actions: view detail, create SalesLead, link Client.

**Step 3: Implement detail page**

- Show company names and status.
- Show identifiers.
- Show encrypted phone/email values masked.
- Reveal button per contact with audit.
- Show former names.
- Show addresses and business scope.
- Show linked clients and SalesLeads.

**Step 4: Navigation**

Add “企业档案”:

- Desktop sidebar for users with `enterprise.read`.
- Keep the approved five-item mobile CRM bottom navigation.
- Add a prominent “企业档案” search action in the CRM header and in the “客户” page.
- Do not add a sixth bottom-navigation item.

**Step 5: Run tests and commit**

```powershell
npm run test:run -- src/tests/app/enterprise-search.test.tsx
npm run typecheck
git add "src/app/(app)/enterprise" src/components/layout/nav-config.ts src/components/layout/sidebar.tsx src/components/layout/mobile-bottom-nav.tsx src/tests/app/enterprise-search.test.tsx
git commit -m "feat: add enterprise archive search UI"
```

### Task 12 双审修复（2026-12-03）

GitHub 调研记录：

- 参考 `braintree/sanitize-url` 的“危险协议返回不可导航结果”思路，以及
  `sindresorhus/normalize-url` 的裸域名补协议思路；本项目只允许
  `http/https`，不新增依赖。
- 参考 `next-safe-action/next-safe-action` 的 Server Action 输入校验边界，
  继续复用现有 Zod + `ActionError`，`client-actions.ts` 仍只导出 async wrapper。

本轮修复：

1. `getEnterpriseArchive` 不再通过 EnterpriseArchive nested select 读取 Client。
   CLIENT_ADVISOR 显式不读取客户；CUSTOM 仅在具备 `clients.read` 时读取；
   其他现有内置角色沿用客户 legacy，但统一应用
   `clientVisibilityFilter(userId, role, rolePermissions)`。无权限不查询客户，
   最多返回 100 个未删除客户。
2. 顶栏按 `canSeeEnterpriseNavigation(user)` 显示“企业档案”。桌面显示文字，
   窄屏为 44px icon-only Link 并带 `aria-label`；移动底部导航仍保持五项。
3. 电话/邮箱 reveal service 对 ID 做 NFKC trim、非空和最多 100 字符 Zod 校验；
   原始 Prisma/解密/审计异常统一转换为稳定 `ActionError`。
4. 企业搜索在 query/filter 变化时同步递增请求序号，并使用 in-flight key
   防止同条件重复提交；旧请求即使在防抖窗口返回也不得写入结果。少于 2 个字符
   不发请求，显示并播报“请至少输入2个字符”。
5. 企业网站只允许 `http/https`，裸域名补 `https://`；危险协议、带凭据 URL
   和无效 URL 仅显示原文与“地址格式无效”。
6. 电话/邮箱揭示后提供“重新遮挡”，客户端按联系人维护 in-flight lock，
   防止双击重复触发审计。
7. `/enterprise` 与 `/enterprise/[id]` 使用 Next.js `forbidden()` + 企业档案
   forbidden boundary 返回真实 403 状态和专用页面；未登录仍由 `requireSession`
   跳转登录，详情不存在/编号非法仍走 404。

验证边界：

- 单元与页面测试覆盖权限矩阵、客户可见性过滤、搜索竞态、URL 协议白名单、
  重新遮挡和 403/404 路由语义。
- PostgreSQL 集成测试已同步客户顾问空列表、普通律师仅本人客户、合伙人全所客户；
  未设置 `ENTERPRISE_SCHEMA_TEST_DATABASE_URL` 时按既有机制跳过，CI 隔离库执行。
- `next.config.mjs` 仅开启 `experimental.authInterrupts`，用于 App Router
  `forbidden()`；未改 schema、migration、搜索排名核心或企业联系方式锁序。
- 2026-12-03 本地验证：企业档案定向测试 97 通过 / 8 跳过；全量 Vitest
  1349 通过 / 54 跳过；ESLint 与 `git diff --check` 通过。
- `next build` 已完成应用编译并进入 TypeScript 阶段；全仓仍有 43 个既有测试类型错误
  （主要是 `ProcessEnv` mock 与 ES2017 正则标志），本轮改动文件为 0 个类型错误。
- Next dev 实例验证 `forbidden()` 页面返回 HTTP 403，公开验证页返回 HTTP 200。
  ego-browser 进入页面时触发系统通知权限提示，按工具规则停止自动控制，因此本轮
  未完成截图级浏览器验收；响应式与可访问性由组件测试和计算样式断言覆盖。

## Task 13: Add the administrator import interface

**Files:**

- Create: `src/app/(admin)/admin/enterprise-import/page.tsx`
- Create: `src/app/(admin)/admin/enterprise-import/_components/import-uploader.tsx`
- Create: `src/app/(admin)/admin/enterprise-import/_components/import-preview.tsx`
- Create: `src/app/(admin)/admin/enterprise-import/_components/import-history.tsx`
- Modify: `src/components/layout/admin-shell.tsx`
- Create: `src/tests/app/enterprise-import-ui.test.tsx`

**Step 1: Write failing UI tests**

Cover:

- Reject `.xls`, `.csv`, and renamed non-xlsx files.
- Display file name and size.
- Start preview.
- Show inserted/updated/skipped/failed counts.
- Require a second confirmation before applying.
- Display history without enterprise names or contact values.

**Step 2: Implement**

Routes:

- `/admin/enterprise-import`

Workflow:

1. Upload official `.xlsx`.
2. Preview.
3. Review counts and first 20 masked errors.
4. Confirm apply.
5. Show progress.
6. Show completed batch.

PRIMARY actions:

- “预检”
- “确认导入”

Do not place the apply action beside the upload button; preview must complete first.

**Step 3: Run tests and commit**

```powershell
npm run test:run -- src/tests/app/enterprise-import-ui.test.tsx
git add "src/app/(admin)/admin/enterprise-import" src/components/layout/admin-shell.tsx src/tests/app/enterprise-import-ui.test.tsx
git commit -m "feat: add enterprise import administration UI"
```

### Task 13 实施记录（2026-12-03）

- GitHub 快速检索未找到可直接复用、且符合本项目权限/安全边界的 XLSX import
  wizard；最终复用现有 `Input type=file`、Dialog、Checkbox、Moan semantic tokens
  和 `/admin/import` 交互模式，未新增依赖。
- `/admin/enterprise-import` 先校验登录和 `enterprise.import`，再读取最近 20 个
  安全批次摘要。AdminShell 新增 `canImportEnterprise` prop，由 admin layout 使用
  `enterpriseScopeFor(user, "enterprise.import")` 计算；移动和桌面导航共用该权限。
- 客户端仅接受官方 `.xlsx`，检查 20 MB 上限、MIME 和 ZIP magic；服务端仍为最终
  校验。客户端与服务端共用 `MAX_ENTERPRISE_IMPORT_BYTES` 和稳定超限错误，preview
  Action 在读取 `arrayBuffer()`、调用 importer 前先检查文件大小。当前存在三层
  不同限额：UI/Server Action 文件上限 20 MB，全站 Server Action 请求体上限
  25 MB，导入安全服务层压缩包/单条目解压上限 64 MB。当前预检会把文件整体读入
  Server Action，不能因服务层支持 64 MB 就放宽 UI 或无限制提高全站 25 MB。
- 预检、确认 Dialog、不可关闭的进度区、按 `batchId` 直查的 2 秒安全状态轮询、
  终态接管挂起的 apply Promise、失败批次重试说明和历史安全摘要均已完成。公开
  DTO 对 preview/apply/poll 使用同一严格白名单，只返回批次状态、计数和安全问题；
  `issue` 仅显式投影 row/column/header/reason，不返回 raw cell、hash、storage
  path、blind index 或 last4。
- apply 请求连接中断后先按 `batchId` 回查：回查为 RUNNING 时保留
  progress/activeBatch/applying 与 applyLock，显示“连接中断，服务端仍在导入”
  并继续 2 秒轮询直至 COMPLETED/FAILED；只有 PREVIEW、null 或回查异常才结束为
  可重试错误，避免仍在运行的批次被误判失败或重新开放确认按钮。
- 公开 issue 的 header 仅允许 null、空串或爱企查固定表头，reason 仅允许
  `^[A-Z][A-Z0-9_]{0,63}$`；legacy 摘要中的 PII header 映射为 null，非法 reason
  映射为 `IMPORT_ERROR`，非法 row/column 整条丢弃，避免任意字符串进入浏览器。
- AdminShell 同时接收 `canUseAdminWorkspace` 与 `canImportEnterprise`：只有企业
  导入权限的用户只看到企业档案导入入口，管理品牌链接和数据导入模式文案指向该页；
  `/admin` 会重定向到 `/admin/enterprise-import`，不会渲染管理概览或调用管理统计。
- 安全展示只使用 `SafeImportIssue` 的行号、列号/header 和固定 reason；不渲染
  enterprise name、phone、USCC、email、raw cell、storagePath、fileSha256 或 raw issue。
- P3 后续（本轮不做）：将纯企业导入页面拆为独立 route group/layout，避免仅导入
  权限用户继续经过管理首页布局；将整体 `arrayBuffer()` 上传迁移为流式 Route
  Handler，直接落临时文件后再预检，以支撑更大的文件而不提高全站 Action 限额。
- 本轮回归先得到 `23 failed / 10 passed` 及 4 个未处理错误，覆盖公开 DTO、按
  `batchId` 直查、20 MB/MIME、终态播报、reused 矩阵、轮询终态与 Admin 边界；
  修复后 Task13 定向 5 个文件 34 通过，全量 Vitest 1390 通过 / 54 跳过。
- 最终收口回归先得到 `4 failed / 35 passed`，覆盖 reject 回查 RUNNING、服务端
  20 MB 前置校验和 legacy issue 值白名单；修复后定向 5 个文件 39 通过，全量
  Vitest 1395 通过 / 54 跳过。ESLint、`git diff --check` 通过；本轮改动路径
  TypeScript 错误为 0。
- `next build` 成功编译应用，随后仍被仓库既有 43 个测试类型错误（`ProcessEnv`
  mock 与 ES2017 regex 配置）阻断。
- GEO/ego-browser 使用临时公开 harness 验证 390×844 与 1440×1000 预设：
  页面无横向滚动，移动/桌面历史表格切换正确，移动管理导航、文件输入、预检/确认
  按钮及 Dialog 关闭/取消/确认按钮均为 44px；Dialog 标题自动聚焦。截图接口失败
  且未产出文件，按 ego-browser 规则未重试。

## Task 14: Link enterprise archives to clients and sales leads

**Files:**

- Modify: `src/server/clients/actions.ts`
- Modify: `src/app/(app)/clients/_components/client-sheet.tsx`
- Modify: `src/server/crm/leads.ts`
- Modify: `src/app/(app)/crm/_components/lead-card.tsx`
- Create: `src/tests/server/enterprise-client-link.test.ts`

**Step 1: Write failing link tests**

```ts
// src/tests/server/enterprise-client-link.test.ts
// @vitest-environment node
import { describe, expect, it } from "vitest";
import { clientPrefillFromEnterprise } from "@/server/enterprise/link";

describe("企业档案转客户预填", () => {
  it("带入名称、USCC、法人和地址", () => {
    expect(
      clientPrefillFromEnterprise({
        id: "enterprise-id",
        name: "测试科技有限公司",
        unifiedSocialCreditCode: "91440300MA5T000001",
        legalRepresentative: "测试法人",
        registeredAddress: "测试地址",
        industry: "科技",
      }),
    ).toEqual({
      name: "测试科技有限公司",
      type: "COMPANY",
      idType: "USCC",
      idNumber: "91440300MA5T000001",
      legalRep: "测试法人",
      address: "测试地址",
      industry: "科技",
      enterpriseArchiveId: "enterprise-id",
    });
  });
});
```

**Step 2: Implement client prefill**

- `Client.enterpriseArchiveId` set only after the user confirms.
- Existing client ID identity check still runs.
- Use the existing client ID encryption and blind index.
- Do not overwrite an existing client’s ID number or legal representative silently.

**Step 3: Implement SalesLead creation**

- When creating a lead from `/enterprise/[id]`, set `enterpriseArchiveId`.
- If the enterprise has no linked Client, create or select Client first.
- Reuse the CRM client advisor permission and owner assignment.

**Step 4: Run tests and commit**

```powershell
npm run test:run -- src/tests/server/enterprise-client-link.test.ts
git add src/server/clients/actions.ts "src/app/(app)/clients/_components/client-sheet.tsx" src/server/crm/leads.ts "src/app/(app)/crm/_components/lead-card.tsx" src/server/enterprise/link.ts src/tests/server/enterprise-client-link.test.ts
git commit -m "feat: link enterprise archives to CRM records"
```

## Task 15: Add NAS cutover and restore rehearsal

**Files:**

- Create: `docs/NAS-LOCAL-DEPLOYMENT.md`
- Create: `scripts/export-cloud-lawlink.sh`
- Create: `scripts/verify-nas-cutover.sh`
- Create: `deploy/nas/cutover-checklist.md`

**Step 1: Add export script**

The export script runs on the current Tencent server and writes:

```text
lawlink-export-YYYYMMDD-HHMMSS/
├── database.dump
├── storage.tar.gz
├── lawlink.env
├── SHA256SUMS
└── manifest.json
```

It must not print secrets.

**Step 2: Add NAS verification**

`verify-nas-cutover.sh` verifies:

- `lawlink-db` healthy.
- `lawlink-app` running.
- `lawlink-caddy` running.
- No PostgreSQL host port.
- `/app/storage` write/read.
- `/app/imports` write/read.
- HTTP health endpoint.
- Internal HTTPS certificate.
- Container architecture is `linux/arm64`.

**Step 3: Add cutover checklist**

1. Stop writes on cloud.
2. Export database/storage/env.
3. SHA-256 verify transfer.
4. Restore into NAS isolated project.
5. Start app and check migrations.
6. Verify representative matter documents.
7. Configure WireGuard and cloud stream.
8. Change DNS/reverse proxy.
9. Verify internal and external access.
10. Keep cloud containers stopped for rollback.
11. Do not delete cloud export until user explicitly accepts cutover.

**Step 4: Commit**

```powershell
git add docs/NAS-LOCAL-DEPLOYMENT.md scripts/export-cloud-lawlink.sh scripts/verify-nas-cutover.sh deploy/nas/cutover-checklist.md
git commit -m "docs: add NAS migration and cutover procedure"
```

## Task 16: Verify the real Aiqicha sample without exposing data

**Files:**

- Modify: `scripts/verify-aiqicha-import.ts`
- Create: `docs/RELEASE-VALIDATION-enterprise-archive.md`

**Step 1: Run structural verification**

```powershell
npx tsx scripts/verify-aiqicha-import.ts --file "C:\Users\Administrator\Downloads\企业查询数据导出-【爱企查】-D738725056617960834462433.xlsx"
```

Expected facts:

```text
rows=9119
headers=27
unique_uscc=9119
duplicate_uscc=0
invalid_uscc=0
```

The command must not print names, phone numbers, emails or company addresses.

**Step 2: Import into an isolated NAS test database**

- Confirm inserted rows.
- Confirm unique enterprise count.
- Confirm primary and additional phone counts.
- Confirm multi-email count.
- Confirm former-name count.

**Step 3: Search checks**

- Exact USCC returns one enterprise.
- Exact phone returns the correct enterprise.
- Current name exact search.
- Former name search.
- Legal representative fuzzy search.
- No unrelated legal data returned to an enterprise-only role.

**Step 4: Commit validation report**

```powershell
git add scripts/verify-aiqicha-import.ts docs/RELEASE-VALIDATION-enterprise-archive.md
git commit -m "test: validate Aiqicha enterprise archive import"
```

## Task 17: Final acceptance

**Files:**

- Create: `src/tests/server/enterprise-e2e.test.ts`
- Create: `scripts/verify-nas-enterprise-flow.ts`

**Step 1: End-to-end synthetic test**

1. Import synthetic xlsx.
2. Verify exact and fuzzy search.
3. Reveal one phone as an authorized user.
4. Verify the reveal is audited.
5. Create Client from enterprise.
6. Create SalesLead from enterprise.
7. Re-import the same file and assert zero duplicates.
8. Update the same USCC with a renamed company.
9. Verify old name becomes a former-name alias.

**Step 2: NAS browser checks**

- Desktop Chrome through public domain.
- iPhone/Android narrow viewport.
- Local NAS LAN URL.
- Upload, download and preview attachments.
- Record audio file into a synthetic case.
- Enterprise search and phone reveal.
- Restart NAS project and verify persistence.

**Step 3: Quality gates**

```powershell
npm run lint
npm run typecheck
npm run prisma:validate
npm run test:run
npm run build
```

Expected:

- Zero lint errors.
- Zero type errors.
- Prisma valid.
- All tests pass.
- Production build succeeds.

**Step 4: NAS quality gates**

```bash
docker compose config
docker compose ps
docker compose exec -T app uname -m
docker compose exec -T app curl -fsS http://127.0.0.1:3000/api/health
```

Expected:

- Config valid.
- DB healthy.
- App and Caddy running.
- Architecture `aarch64`.
- Health response `status: ok`.

**Step 5: Final commit**

```powershell
git add src/tests/server/enterprise-e2e.test.ts scripts/verify-nas-enterprise-flow.ts
git commit -m "test: verify NAS and enterprise archive workflows"
```

---

## Acceptance checklist

- [ ] DH4300 Plus project starts with pinned ARM64 image.
- [ ] PostgreSQL has no host port.
- [ ] Application is reachable only through Caddy or Docker internal network.
- [ ] Cloud host stores no database, attachments, imports or recordings.
- [ ] Public access works through TLS passthrough.
- [ ] Internal LAN access works without the cloud relay.
- [ ] All 9,119 sample rows import successfully.
- [ ] USCC and enterprise names remain unique.
- [ ] Additional phones/emails are split into child records.
- [ ] Phone and email values are encrypted and exact-searchable.
- [ ] Former-name and legal-representative search work.
- [ ] Client advisor cannot import or export enterprise data.
- [ ] Sensitive contact reveal is audited.
- [ ] Client and SalesLead links preserve the source enterprise.
- [ ] Re-import is idempotent.
- [ ] No executable or backup claim is made for the current single-disk deployment.

**Plan status:** Ready for TDD execution.
