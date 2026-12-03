# LawLink 客户经营、移动 PWA 与公海池实施计划

> **For implementer:** Use TDD throughout. Write the failing test first. Run it and watch it fail. Then implement the smallest change that makes it pass.

**Goal:** 在 LawLink 中交付销售客户经营、移动 PWA、有效跟进、公海回收、自行领取和主管分配，并保持案件、财务、材料与审批权限隔离。

**Architecture:** 以 `Client` 为客户主体、`SalesLead` 为一次销售机会。所有销售动作围绕 `SalesLead` 记录；移动端与桌面端共享现有 Next.js Server Actions、Prisma 和 PostgreSQL。公海规则由纯函数计算、服务端事务执行、cron 定时扫描；离线补交通过幂等操作接口完成。

**Tech Stack:** Next.js 16、React 19、TypeScript、Prisma 5、PostgreSQL 16、NextAuth、Vitest、Testing Library、Tailwind/shadcn、Serwist 9.6。

**Design source:** `docs/plans/2026-12-02-client-crm-mobile-pool-design.md`

**Implementation branch:** `feature/client-crm-mobile-pool`

---

## 执行纪律

- 每个任务先写失败测试，再写实现，再跑测试，绿色后提交。
- 不修改冲突检索、收案审批、案件权限、财务权限的现有语义。
- 所有服务端 action 和 route handler 都必须重新校验身份、权限、状态和版本，不信任客户端。
- 所有归属变更、公海回收、规则变更、领取和分配必须写审计。
- 移动 PWA 只缓存静态壳层和 `/_next/static`，不得缓存带客户数据的 HTML、API 响应或 Server Action 结果。
- 每次提交只包含当前任务文件，避免把设计文档或后续任务混入。

## Task 1: 用 Prisma 契约测试锁定 CRM 数据模型

**Files:**

- Create: `src/tests/lib/crm-schema.test.ts`
- Modify: `prisma/schema.prisma`

**Step 1: Write the failing test**

```ts
// src/tests/lib/crm-schema.test.ts
// @vitest-environment node
import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";

const modelNames = () =>
  Prisma.dmmf.datamodel.models.map((model) => model.name);

describe("CRM Prisma 契约", () => {
  it("声明客户经营、公海和幂等模型", () => {
    expect(modelNames()).toEqual(
      expect.arrayContaining([
        "SalesLead",
        "ClientSource",
        "ClientActivity",
        "ClientFollowUp",
        "SalesLeadOwnershipEvent",
        "LeadPoolRule",
        "CrmOperationReceipt",
      ]),
    );
  });

  it("Intake 可关联销售机会", () => {
    const intake = Prisma.dmmf.datamodel.models.find(
      (model) => model.name === "Intake",
    );
    expect(intake?.fields.some((field) => field.name === "salesLeadId")).toBe(
      true,
    );
  });
});
```

**Step 2: Run the test and confirm it fails**

Command:

```powershell
npm run test:run -- src/tests/lib/crm-schema.test.ts
```

Expected: FAIL because the CRM models are absent from Prisma DMMF.

**Step 3: Add enums and models**

In `prisma/schema.prisma`, add `CLIENT_ADVISOR` to `UserRole`:

```prisma
enum UserRole {
  CUSTOM
  PRINCIPAL_LAWYER
  INDEPENDENT_LAWYER
  LAWYER
  ASSISTANT
  FINANCE
  CLIENT_ADVISOR
}
```

Add these enums near the existing client enums:

```prisma
enum SalesLeadStage {
  NEW
  CONTACTED
  NEED_CONFIRMED
  VISIT_BOOKED
  VISITED
  HANDED_TO_LAWYER
  CONVERTED
  NURTURING
  LOST
}

enum LeadIntentLevel {
  A
  B
  C
}

enum LeadPoolStatus {
  OWNED
  WARNING
  POOL
  CLOSED
}

enum LeadSourceCategory {
  REFERRAL
  EXISTING_CLIENT
  ONLINE
  SOCIAL
  EVENT
  PARTNER
  OTHER
}

enum SalesLeadActivityOutcome {
  NO_ANSWER
  CONNECTED
  VISIT_BOOKED
  DEFERRED
  NO_INTENT
  OTHER
}

enum SalesLeadActivityDirection {
  OUTBOUND
  INBOUND
  INTERNAL
}

enum SalesLeadFollowUpType {
  CALL
  WECHAT
  MEETING
  OFFICE_VISIT
  MATERIAL
  OTHER
}

enum SalesLeadFollowUpStatus {
  PENDING
  DONE
  CANCELED
}

enum SalesLeadOwnershipAction {
  ASSIGN
  CLAIM
  TRANSFER
  RECLAIM
  MANUAL_RETURN
  PROTECT
  UNPROTECT
}
```

Add relations to `Client`:

```prisma
model Client {
  // ...existing fields
  salesLeads SalesLead[]
  activities ClientActivity[]
}
```

Add the new models:

```prisma
model ClientSource {
  id             String             @id @default(cuid())
  name           String             @unique
  normalizedName String             @unique
  category       LeadSourceCategory @default(OTHER)
  active         Boolean            @default(true)
  createdById    String?
  createdBy      User?              @relation("ClientSourceCreator", fields: [createdById], references: [id], onDelete: SetNull)
  salesLeads     SalesLead[]
  createdAt      DateTime           @default(now())
  updatedAt      DateTime           @updatedAt

  @@index([active, category])
}

model SalesLead {
  id                       String                  @id @default(cuid())
  clientId                 String
  client                   Client                  @relation(fields: [clientId], references: [id], onDelete: Restrict)
  title                    String
  summary                  String?
  ownerId                  String?
  owner                    User?                   @relation("SalesLeadOwner", fields: [ownerId], references: [id], onDelete: SetNull)
  createdById              String
  createdBy                User                    @relation("SalesLeadCreator", fields: [createdById], references: [id], onDelete: Restrict)
  sourceId                 String?
  source                   ClientSource?           @relation(fields: [sourceId], references: [id], onDelete: SetNull)
  stage                    SalesLeadStage          @default(NEW)
  intentLevel              LeadIntentLevel?
  lastEffectiveFollowUpAt  DateTime?
  nextFollowUpAt           DateTime?
  ownerAssignedAt          DateTime?
  firstFollowUpDueAt       DateTime?
  poolStatus               LeadPoolStatus          @default(OWNED)
  poolEnteredAt            DateTime?
  lastOwnerId              String?
  lastOwner                User?                   @relation("SalesLeadLastOwner", fields: [lastOwnerId], references: [id], onDelete: SetNull)
  returnReason             String?
  protectionUntil          DateTime?
  protectionReason         String?
  protectedById            String?
  protectedBy              User?                   @relation("SalesLeadProtector", fields: [protectedById], references: [id], onDelete: SetNull)
  closedAt                 DateTime?
  lostReason               String?
  revision                 Int                     @default(0)
  activities               ClientActivity[]
  followUps                ClientFollowUp[]
  ownershipEvents          SalesLeadOwnershipEvent[]
  intake                   Intake?
  createdAt                DateTime                @default(now())
  updatedAt                DateTime                @updatedAt

  @@index([ownerId, poolStatus, nextFollowUpAt])
  @@index([poolStatus, nextFollowUpAt])
  @@index([poolStatus, poolEnteredAt])
  @@index([sourceId, createdAt])
  @@index([clientId, closedAt])
}

model ClientActivity {
  id             String                      @id @default(cuid())
  salesLeadId    String
  salesLead      SalesLead                   @relation(fields: [salesLeadId], references: [id], onDelete: Restrict)
  clientId       String
  client         Client                      @relation(fields: [clientId], references: [id], onDelete: Restrict)
  channel        NoteChannel                 @default(PHONE)
  direction      SalesLeadActivityDirection  @default(OUTBOUND)
  outcome        SalesLeadActivityOutcome
  summary        String
  intentLevel    LeadIntentLevel?
  occurredAt     DateTime                    @default(now())
  visitAt        DateTime?
  nextAction     String?
  nextFollowUpAt DateTime?
  operationId    String?
  createdById    String
  createdBy      User                        @relation("ClientActivityCreator", fields: [createdById], references: [id], onDelete: Restrict)
  createdAt      DateTime                    @default(now())

  @@index([salesLeadId, occurredAt])
  @@index([clientId, occurredAt])
  @@index([createdById, occurredAt])
  @@unique([salesLeadId, operationId])
}

model ClientFollowUp {
  id           String                   @id @default(cuid())
  salesLeadId  String
  salesLead    SalesLead                @relation(fields: [salesLeadId], references: [id], onDelete: Restrict)
  assigneeId   String
  assignee     User                     @relation("ClientFollowUpAssignee", fields: [assigneeId], references: [id], onDelete: Restrict)
  type         SalesLeadFollowUpType    @default(CALL)
  title        String
  dueAt        DateTime
  status       SalesLeadFollowUpStatus  @default(PENDING)
  priority     Int                      @default(0)
  completedAt  DateTime?
  result       String?
  createdById  String
  createdBy    User                     @relation("ClientFollowUpCreator", fields: [createdById], references: [id], onDelete: Restrict)
  createdAt    DateTime                 @default(now())
  updatedAt    DateTime                 @updatedAt

  @@index([salesLeadId, status, dueAt])
  @@index([assigneeId, status, dueAt])
}

model SalesLeadOwnershipEvent {
  id              String                    @id @default(cuid())
  salesLeadId     String
  salesLead       SalesLead                 @relation(fields: [salesLeadId], references: [id], onDelete: Restrict)
  action          SalesLeadOwnershipAction
  fromOwnerId     String?
  fromOwner       User?                     @relation("SalesLeadOwnershipFrom", fields: [fromOwnerId], references: [id], onDelete: Restrict)
  toOwnerId       String?
  toOwner         User?                     @relation("SalesLeadOwnershipTo", fields: [toOwnerId], references: [id], onDelete: Restrict)
  actorId         String?
  actor           User?                     @relation("SalesLeadOwnershipActor", fields: [actorId], references: [id], onDelete: Restrict)
  ruleVersion     Int?
  reason          String?
  protectedUntil  DateTime?
  createdAt       DateTime                   @default(now())

  @@index([salesLeadId, createdAt])
}

model LeadPoolRule {
  id                 String   @id @default("default")
  version            Int      @default(1)
  enabled            Boolean  @default(true)
  warningDays        Int      @default(7)
  graceDays          Int      @default(3)
  firstFollowUpHours Int      @default(24)
  maxActiveLeads     Int?
  timezone           String   @default("Asia/Shanghai")
  lastScannedAt      DateTime?
  updatedById        String?
  updatedBy          User?    @relation("LeadPoolRuleUpdater", fields: [updatedById], references: [id], onDelete: SetNull)
  createdAt          DateTime @default(now())
  updatedAt          DateTime @updatedAt
}

model CrmOperationReceipt {
  id          String   @id @default(cuid())
  operationId String
  actorId     String
  actor       User     @relation("CrmOperationActor", fields: [actorId], references: [id], onDelete: Cascade)
  action      String
  targetId    String
  payloadHash String
  status      String
  resultJson  Json?
  createdAt   DateTime @default(now())
  expiresAt   DateTime

  @@unique([actorId, operationId])
  @@index([expiresAt])
}
```

Add the reverse relations to `User` without changing existing fields:

```prisma
model User {
  // ...existing relations
  createdClientSources         ClientSource[]                @relation("ClientSourceCreator")
  ownedSalesLeads              SalesLead[]                    @relation("SalesLeadOwner")
  createdSalesLeads            SalesLead[]                    @relation("SalesLeadCreator")
  lastOwnedSalesLeads          SalesLead[]                    @relation("SalesLeadLastOwner")
  protectedSalesLeads          SalesLead[]                    @relation("SalesLeadProtector")
  createdClientActivities      ClientActivity[]               @relation("ClientActivityCreator")
  assignedClientFollowUps      ClientFollowUp[]               @relation("ClientFollowUpAssignee")
  createdClientFollowUps       ClientFollowUp[]               @relation("ClientFollowUpCreator")
  outgoingSalesLeadOwnerships  SalesLeadOwnershipEvent[]       @relation("SalesLeadOwnershipFrom")
  incomingSalesLeadOwnerships  SalesLeadOwnershipEvent[]       @relation("SalesLeadOwnershipTo")
  actedSalesLeadOwnerships     SalesLeadOwnershipEvent[]       @relation("SalesLeadOwnershipActor")
  updatedLeadPoolRules         LeadPoolRule[]                 @relation("LeadPoolRuleUpdater")
  crmOperations                CrmOperationReceipt[]           @relation("CrmOperationActor")
}
```

Add `salesLeadId` to `Intake` and reverse relation:

```prisma
model Intake {
  // ...existing fields
  salesLeadId String?   @unique
  salesLead   SalesLead? @relation(fields: [salesLeadId], references: [id], onDelete: SetNull)
}
```

**Step 4: Generate and validate**

Commands:

```powershell
npm run prisma:generate
npm run prisma:validate
npm run test:run -- src/tests/lib/crm-schema.test.ts
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add prisma/schema.prisma src/tests/lib/crm-schema.test.ts
git commit -m "feat: define CRM and lead pool schema"
```

## Task 2: Add migrations, partial uniqueness and default rule

**Files:**

- Create: `prisma/migrations/20261203140000_client_crm_mobile_pool/migration.sql`
- Create: `prisma/migrations/20261203150000_client_crm_invariants/migration.sql`

**Step 1: Create migration from the schema**

Command:

```powershell
npx prisma migrate dev --name client_crm_mobile_pool --create-only
```

Expected: Prisma creates a SQL migration without applying destructive changes.

**Step 2: Append the partial unique index and seed timestamp**

```sql
CREATE UNIQUE INDEX "SalesLead_one_open_per_client"
ON "SalesLead" ("clientId")
WHERE "closedAt" IS NULL;
```

**Step 3: Validate migrations on an empty database**

Commands:

```powershell
npx prisma migrate deploy
npx prisma validate
```

Expected: both commands exit 0.

**Step 4: Commit**

```powershell
git add prisma/migrations
git commit -m "feat: migrate CRM lead pool tables"
```

**Task 2 verification（2026-12-03）**

- 建表迁移 `20261203140000_client_crm_mobile_pool` 由已应用 7 个旧迁移的
  PostgreSQL 18.1 测试库通过 `prisma migrate diff` 生成，再人工移除 Prisma
  schema 无法表达的既有企业 trigram 索引删除语句。该迁移一经提交不得原地改写。
- 后续审查发现双关联一致性、规则收窄、归属历史防清空等约束，全部放入增量迁移
  `20261203150000_client_crm_invariants`，保证已应用建表迁移的数据库也能升级。
- 建表迁移包含：
  - `SalesLead_one_open_per_client` 部分唯一索引；
  - `closedAt` 与 `poolStatus=CLOSED` 等价约束；
  - `POOL` 无负责人且有公海进入时间，`OWNED/WARNING` 必须有负责人且不保留
    公海进入时间；
  - `revision >= 0`；
  - `LeadPoolRule` 仅允许 `id='default'`、版本/天数/首跟小时/容量/时区范围；
  - 幂等种入默认规则：7 天预警、3 天宽限、24 小时首跟、Asia/Shanghai。
- 增量迁移完成：
  - `ClientActivity.clientId` 从所属 `SalesLead.clientId` 回填后设为非空，增加
    Restrict 外键和 `(clientId, occurredAt)` 索引；
  - 数据库 trigger 在并发写入时校验活动与销售机会的客户一致，并在活动已存在时
    禁止更改 `SalesLead.clientId`；
  - `warningDays/graceDays/maxActiveLeads` 收紧为 `1..365`、`1..90`、`1..1000`；
  - `SalesLeadOwnershipEvent` 的三个用户外键改为 Restrict，用户只能停用不能硬删除；
  - 归属事件禁止 UPDATE、DELETE 和 TRUNCATE，落实完整“只追加”约束；
  - 销售机会、跟进和活动历史均不能随线索硬删除。
- CI schema drift 改为运行 `scripts/check_prisma_schema_drift.py`：只允许 Prisma
  schema 无法表达的三条企业 `pg_trgm` GIN 索引差异，其他 drift 仍失败。
- 本机 PostgreSQL 18.1 已执行验收：
  1. 全新空库顺序应用全部 9 个迁移成功；
  2. 用不包含增量迁移的 8 个旧迁移建库，预置一条没有 `clientId` 的
     `ClientActivity`，再应用增量迁移成功，回填值与所属 `SalesLead.clientId` 一致；
  3. `crm-schema.postgres.test.ts` 10 项约束测试在全新库和升级库均通过；
  4. CRM schema/migration 单测 19 项通过；
  5. Prisma generate/validate、schema drift 和 ESLint 通过；三条企业 trigram 索引
     在全新库中仍存在；
  6. 全量 Vitest 共 1432 项通过、64 项跳过；唯一失败为既有企业导入测试在 Windows
     临时 symlink 目录清理时偶发 `ENOTEMPTY`，单独复跑该文件 70 项通过、4 项跳过。
- 本机临时测试库为 PostgreSQL 18.1；CI PostgreSQL 16 仍需流水线实际执行。

## Task 3: Add CRM permissions and the client-advisor role

**Files:**

- Modify: `src/lib/roles/catalog.ts`
- Modify: `src/lib/enums.ts`
- Modify: `src/server/users/actions.ts`
- Modify: `src/app/(admin)/admin/users/_components/users-view.tsx`
- Create: `src/tests/lib/crm-permissions.test.ts`
- Modify: `src/tests/app/roles-view.test.tsx`

**Step 1: Write failing permission tests**

```ts
// src/tests/lib/crm-permissions.test.ts
import { describe, expect, it } from "vitest";
import {
  CLIENT_ADVISOR_GRANTS,
  crmScopeFor,
  hasCrmPermission,
} from "@/lib/roles/catalog";

describe("CRM 权限", () => {
  it("客户顾问只拥有本人 CRM 权限", () => {
    const user = {
      role: "CLIENT_ADVISOR",
      rolePermissions: CLIENT_ADVISOR_GRANTS,
    };
    expect(hasCrmPermission(user, "crm.read")).toBe(true);
    expect(hasCrmPermission(user, "crm.write")).toBe(true);
    expect(hasCrmPermission(user, "crm.pool.assign")).toBe(false);
    expect(crmScopeFor(user, "crm.read")).toBe("OWN");
  });

  it("合伙人可分配公海但不会获得案件写入之外的新权限", () => {
    const user = { role: "PRINCIPAL_LAWYER" };
    expect(crmScopeFor(user, "crm.read")).toBe("ALL");
    expect(crmScopeFor(user, "crm.pool.assign")).toBe("ALL");
    expect(crmScopeFor(user, "matters.write")).toBeUndefined();
  });

  it("自定义角色按显式 CRM 授权工作", () => {
    const user = {
      role: "CUSTOM",
      rolePermissions: [{ permissionKey: "crm.read", scope: "ALL" }],
    };
    expect(crmScopeFor(user, "crm.read")).toBe("ALL");
    expect(crmScopeFor(user, "crm.write")).toBeUndefined();
  });
});
```

**Step 2: Run and confirm failure**

```powershell
npm run test:run -- src/tests/lib/crm-permissions.test.ts
```

Expected: FAIL because CRM permissions and helpers do not exist.

**Step 3: Add permissions and helpers**

Add to `PERMISSIONS`:

```ts
{ key: "crm.read", label: "查看客户经营", group: "客户经营", scopes: ["OWN", "ALL"] },
{ key: "crm.write", label: "维护客户经营", group: "客户经营", scopes: ["OWN", "ALL"] },
{ key: "crm.pool.assign", label: "分配公海客户", group: "客户经营", scopes: ["ALL"] },
{ key: "crm.rules.manage", label: "管理公海规则", group: "客户经营", scopes: ["ALL"] },
{ key: "crm.analytics", label: "查看客户经营分析", group: "客户经营", scopes: ["OWN", "ALL"] },
```

Add fixed grants:

```ts
export const CLIENT_ADVISOR_GRANTS: RoleGrant[] = [
  { permissionKey: "crm.read", scope: "OWN" },
  { permissionKey: "crm.write", scope: "OWN" },
];

export const PRINCIPAL_CRM_GRANTS: RoleGrant[] = [
  { permissionKey: "crm.read", scope: "ALL" },
  { permissionKey: "crm.write", scope: "OWN" },
  { permissionKey: "crm.pool.assign", scope: "ALL" },
  { permissionKey: "crm.rules.manage", scope: "ALL" },
  { permissionKey: "crm.analytics", scope: "ALL" },
];

export function crmGrantsForRole(role: string): RoleGrant[] {
  if (role === "CLIENT_ADVISOR") return CLIENT_ADVISOR_GRANTS;
  if (role === "PRINCIPAL_LAWYER") return PRINCIPAL_CRM_GRANTS;
  return [];
}

export function crmScopeFor(
  user: RoleUser,
  key: "crm.read" | "crm.write" | "crm.pool.assign" | "crm.rules.manage" | "crm.analytics",
): RoleScope | undefined {
  const custom = user.role === "CUSTOM" ? scopeFor(user, key) : undefined;
  if (custom) return custom;
  return [...crmGrantsForRole(user.role), ...(user.managerAuthorized ? MANAGER_GRANTS : [])]
    .find((grant) => grant.permissionKey === key)?.scope;
}

export function hasCrmPermission(user: RoleUser, key: Parameters<typeof crmScopeFor>[1]): boolean {
  return Boolean(crmScopeFor(user, key));
}
```

Add `{ id: "CLIENT_ADVISOR", name: "客户顾问", description: "维护本人销售机会、通话与跟进，不可访问案件、材料、财务及审批。" }` to `BUILTIN_ROLES`.

Update `copyBuiltinGrants()` for `CLIENT_ADVISOR` to return `CLIENT_ADVISOR_GRANTS`.

Extend `MANAGER_GRANTS` with:

```ts
{ permissionKey: "crm.read", scope: "ALL" },
{ permissionKey: "crm.pool.assign", scope: "ALL" },
{ permissionKey: "crm.analytics", scope: "ALL" },
```

Add `CLIENT_ADVISOR: "客户顾问"` to `userRoleLabel`.

Add `"CLIENT_ADVISOR"` to the `ROLES` whitelist in user administration and the built-in assignment validator in `src/server/users/actions.ts`.

Update `src/tests/app/roles-view.test.tsx` expected built-in role count from 6 to 7 and assert “客户顾问” exists.

**Step 4: Run tests**

```powershell
npm run test:run -- src/tests/lib/crm-permissions.test.ts src/tests/app/roles-view.test.tsx src/tests/server/user-profile.test.ts
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add src/lib/roles/catalog.ts src/lib/enums.ts src/server/users/actions.ts "src/app/(admin)/admin/users/_components/users-view.tsx" src/tests/lib/crm-permissions.test.ts src/tests/app/roles-view.test.tsx
git commit -m "feat: add client advisor CRM permissions"
```

## Task 4: Implement server-side CRM visibility and authorization

**Files:**

- Create: `src/lib/crm/access.ts`
- Create: `src/lib/crm/session.ts`
- Create: `src/tests/lib/crm-access.test.ts`

**Step 1: Write failing tests**

```ts
// src/tests/lib/crm-access.test.ts
import { describe, expect, it } from "vitest";
import { salesLeadVisibilityFilter } from "@/lib/crm/access";

describe("SalesLead 可见性", () => {
  it("客户顾问看到本人或公海客户", () => {
    expect(
      salesLeadVisibilityFilter("u1", "CLIENT_ADVISOR"),
    ).toEqual({
      OR: [
        { ownerId: "u1" },
        { poolStatus: "POOL", closedAt: null },
      ],
    });
  });

  it("合伙人看到全部", () => {
    expect(
      salesLeadVisibilityFilter("u1", "PRINCIPAL_LAWYER"),
    ).toEqual({});
  });

  it("无关自定义角色看不到任何销售机会", () => {
    expect(
      salesLeadVisibilityFilter("u1", "CUSTOM"),
    ).toEqual({ id: { in: [] } });
  });
});
```

**Step 2: Run and confirm failure**

```powershell
npm run test:run -- src/tests/lib/crm-access.test.ts
```

Expected: FAIL because the module does not exist.

**Step 3: Implement pure visibility and session helper**

`src/lib/crm/access.ts`:

```ts
import type { Prisma } from "@prisma/client";
import { ActionError } from "@/lib/action-error";
import {
  crmGrantsForRole,
  crmScopeFor,
  type RoleUser,
} from "@/lib/roles/catalog";

export function salesLeadVisibilityFilter(
  userId: string,
  role: string,
  grants?: RoleUser["rolePermissions"],
  managerAuthorized = false,
): Prisma.SalesLeadWhereInput {
  const user = { role, rolePermissions: grants, managerAuthorized };
  const readScope = crmScopeFor(user, "crm.read");
  if (!readScope) return { id: { in: [] } };
  if (readScope === "ALL") return {};
  return {
    OR: [
      { ownerId: userId },
      { createdById: userId },
      { poolStatus: "POOL", closedAt: null },
    ],
  };
}

export function canWriteSalesLead(
  user: RoleUser & { id: string },
  lead: { ownerId: string | null; createdById: string; poolStatus: string },
): boolean {
  const scope = crmScopeFor(user, "crm.write");
  if (!scope) return false;
  if (scope === "ALL") return true;
  return lead.ownerId === user.id || lead.createdById === user.id;
}

export function assertAssignableOwner(input: { active: boolean; role: string }) {
  if (!input.active) throw new ActionError("销售账号已停用");
  if (!crmGrantsForRole(input.role).some((grant) => grant.permissionKey === "crm.write")) {
    throw new ActionError("目标账号无客户经营权限");
  }
}
```

`src/lib/crm/session.ts`:

```ts
import { ActionError } from "@/lib/action-error";
import { requireSession } from "@/lib/auth/session";
import { crmScopeFor, type RoleScope } from "@/lib/roles/catalog";

export async function requireCrmSession(
  permission:
    | "crm.read"
    | "crm.write"
    | "crm.pool.assign"
    | "crm.rules.manage"
    | "crm.analytics",
): Promise<{ session: Awaited<ReturnType<typeof requireSession>>; scope: RoleScope }> {
  const session = await requireSession("personal");
  const scope = crmScopeFor(session.user, permission);
  if (!scope) {
    throw new ActionError("当前岗位无权执行客户经营操作");
  }
  return { session, scope };
}
```

**Step 4: Run tests and typecheck**

```powershell
npm run test:run -- src/tests/lib/crm-access.test.ts
npm run typecheck
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add src/lib/crm/access.ts src/lib/crm/session.ts src/tests/lib/crm-access.test.ts
git commit -m "feat: enforce CRM data visibility"
```

## Task 5: Normalize customer sources

**Files:**

- Create: `src/lib/crm/source.ts`
- Create: `src/tests/lib/crm-source.test.ts`
- Create: `src/server/crm/sources.ts`

**Step 1: Write failing normalization tests**

```ts
// src/tests/lib/crm-source.test.ts
import { describe, expect, it } from "vitest";
import {
  inferSourceCategory,
  normalizeSourceName,
} from "@/lib/crm/source";

describe("客户来源归一化", () => {
  it("统一全角、空白和大小写", () => {
    expect(normalizeSourceName("  老客户 转介绍 ")).toBe("老客户 转介绍");
    expect(normalizeSourceName("ＡＢＣ")).toBe("abc");
  });

  it("识别常见来源分类", () => {
    expect(inferSourceCategory("老客户转介绍")).toBe("EXISTING_CLIENT");
    expect(inferSourceCategory("朋友介绍")).toBe("REFERRAL");
    expect(inferSourceCategory("抖音咨询")).toBe("SOCIAL");
    expect(inferSourceCategory("官网留资")).toBe("ONLINE");
  });
});
```

**Step 2: Run and confirm failure**

```powershell
npm run test:run -- src/tests/lib/crm-source.test.ts
```

**Step 3: Implement normalization and lookup**

```ts
// src/lib/crm/source.ts
import type { LeadSourceCategory } from "@prisma/client";

export function normalizeSourceName(name: string): string {
  return name.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("zh-CN");
}

export function inferSourceCategory(name: string): LeadSourceCategory {
  const value = normalizeSourceName(name);
  if (/老客户|复购|续聘/.test(value)) return "EXISTING_CLIENT";
  if (/介绍|推荐|转介|转介绍/.test(value)) return "REFERRAL";
  if (/抖音|小红书|微信|微博|视频号|快手/.test(value)) return "SOCIAL";
  if (/官网|网站|公众号|搜索|百度|知乎/.test(value)) return "ONLINE";
  if (/活动|展会|讲座|沙龙/.test(value)) return "EVENT";
  if (/合作|协会|机构|园区/.test(value)) return "PARTNER";
  return "OTHER";
}
```

`src/server/crm/sources.ts` exposes `ensureClientSource(name, userId)`:

```ts
export async function ensureClientSource(name: string, userId: string) {
  const normalizedName = normalizeSourceName(name);
  return prisma.clientSource.upsert({
    where: { normalizedName },
    create: {
      name: name.normalize("NFKC").trim().replace(/\s+/g, " "),
      normalizedName,
      category: inferSourceCategory(name),
      createdById: userId,
    },
    update: { active: true },
  });
}
```

**Step 4: Run tests**

```powershell
npm run test:run -- src/tests/lib/crm-source.test.ts
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add src/lib/crm/source.ts src/server/crm/sources.ts src/tests/lib/crm-source.test.ts
git commit -m "feat: normalize CRM lead sources"
```

## Task 6: Create and list SalesLead records

**Files:**

- Create: `src/server/crm/schemas.ts`
- Create: `src/server/crm/leads.ts`
- Create: `src/tests/server/crm-leads.test.ts`

**Step 1: Write failing schema tests**

```ts
// src/tests/server/crm-leads.test.ts
// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  createSalesLeadSchema,
  salesLeadListQuerySchema,
} from "@/server/crm/schemas";

describe("SalesLead 输入校验", () => {
  it("新销售机会必须有客户和标题", () => {
    expect(
      createSalesLeadSchema.safeParse({
        clientId: "cmcrmlead0000000000000001",
        title: "劳动争议咨询",
        sourceName: "老客户介绍",
        stage: "NEW",
      }).success,
    ).toBe(true);
  });

  it("标题不能为空", () => {
    expect(
      createSalesLeadSchema.safeParse({
        clientId: "cmcrmlead0000000000000001",
        title: "  ",
      }).success,
    ).toBe(false);
  });

  it("列表分页有上限", () => {
    expect(
      salesLeadListQuerySchema.safeParse({ page: 1, pageSize: 101 }).success,
    ).toBe(false);
  });
});
```

**Step 2: Run and confirm failure**

```powershell
npm run test:run -- src/tests/server/crm-leads.test.ts
```

**Step 3: Implement schemas**

```ts
// src/server/crm/schemas.ts
import { z } from "zod";

export const createSalesLeadSchema = z.object({
  clientId: z.string().cuid(),
  title: z.string().trim().min(1, "请填写咨询事项").max(160),
  summary: z.string().trim().max(2000).optional().or(z.literal("")),
  sourceName: z.string().trim().max(80).optional().or(z.literal("")),
  ownerId: z.string().cuid().optional().or(z.literal("")),
  stage: z
    .enum([
      "NEW",
      "CONTACTED",
      "NEED_CONFIRMED",
      "VISIT_BOOKED",
      "VISITED",
      "HANDED_TO_LAWYER",
      "CONVERTED",
      "NURTURING",
      "LOST",
    ])
    .default("NEW"),
  intentLevel: z.enum(["A", "B", "C"]).optional().nullable(),
  nextFollowUpAt: z.coerce.date().optional().nullable(),
});

export const salesLeadListQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  scope: z.enum(["mine", "all", "pool"]).default("mine"),
  stage: z.string().optional(),
  intentLevel: z.enum(["A", "B", "C"]).optional(),
  ownerId: z.string().cuid().optional(),
  poolStatus: z.enum(["OWNED", "WARNING", "POOL", "CLOSED"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(30),
});

export type CreateSalesLeadInput = z.infer<typeof createSalesLeadSchema>;
export type SalesLeadListQuery = z.infer<typeof salesLeadListQuerySchema>;
```

**Step 4: Implement create/list server functions**

`src/server/crm/leads.ts`:

```ts
"use server";

import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { ActionError } from "@/lib/action-error";
import { prisma } from "@/lib/prisma";
import { audit } from "@/server/audit";
import { salesLeadVisibilityFilter } from "@/lib/crm/access";
import { requireCrmSession } from "@/lib/crm/session";
import { ensureClientSource } from "./sources";
import {
  createSalesLeadSchema,
  salesLeadListQuerySchema,
  type CreateSalesLeadInput,
  type SalesLeadListQuery,
} from "./schemas";

export async function listSalesLeads(input: Partial<SalesLeadListQuery> = {}) {
  const { session, scope } = await requireCrmSession("crm.read");
  const query = salesLeadListQuerySchema.parse(input);
  const visibility = salesLeadVisibilityFilter(
    session.user.id,
    session.user.role,
    session.user.rolePermissions,
    session.user.managerAuthorized,
  );
  const where: Prisma.SalesLeadWhereInput = {
    AND: [
      visibility,
      query.scope === "mine" ? { ownerId: session.user.id } : {},
      query.scope === "all" && scope === "OWN" ? { ownerId: session.user.id } : {},
      query.scope === "pool" ? { poolStatus: "POOL", closedAt: null } : {},
      query.stage ? { stage: query.stage as never } : {},
      query.intentLevel ? { intentLevel: query.intentLevel } : {},
      query.ownerId ? { ownerId: query.ownerId } : {},
      query.poolStatus ? { poolStatus: query.poolStatus } : {},
      query.search
        ? {
            OR: [
              { title: { contains: query.search, mode: "insensitive" } },
              { client: { name: { contains: query.search, mode: "insensitive" } } },
              { client: { phone: { contains: query.search } } },
            ],
          }
        : {},
    ],
  };
  const [items, total] = await Promise.all([
    prisma.salesLead.findMany({
      where,
      orderBy: [{ nextFollowUpAt: "asc" }, { updatedAt: "desc" }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
      include: {
        client: { select: { id: true, name: true, type: true, phone: true } },
        owner: { select: { id: true, name: true } },
        source: true,
        _count: { select: { activities: true, followUps: true } },
      },
    }),
    prisma.salesLead.count({ where }),
  ]);
  return { items, total, page: query.page, pageSize: query.pageSize };
}

export async function createSalesLead(input: CreateSalesLeadInput) {
  const { session, scope } = await requireCrmSession("crm.write");
  const data = createSalesLeadSchema.parse(input);
  const ownerId =
    scope === "ALL" && data.ownerId
      ? data.ownerId
      : session.user.id;
  if (ownerId !== session.user.id) {
    const target = await prisma.user.findUnique({
      where: { id: ownerId },
      select: { active: true, role: true },
    });
    if (!target) throw new ActionError("负责人不存在");
    assertAssignableOwner(target);
  }
  const source = data.sourceName
    ? await ensureClientSource(data.sourceName, session.user.id)
    : null;

  const lead = await prisma.$transaction(async (tx) => {
    const open = await tx.salesLead.findFirst({
      where: { clientId: data.clientId, closedAt: null },
      select: { id: true },
    });
    if (open) throw new ActionError("该客户已有进行中的销售机会");
    const created = await tx.salesLead.create({
      data: {
        clientId: data.clientId,
        title: data.title,
        summary: data.summary || null,
        sourceId: source?.id,
        ownerId,
        createdById: session.user.id,
        stage: data.stage,
        intentLevel: data.intentLevel ?? null,
        ownerAssignedAt: new Date(),
        firstFollowUpDueAt: null,
        nextFollowUpAt: data.nextFollowUpAt ?? null,
        poolStatus: ownerId ? "OWNED" : "POOL",
        poolEnteredAt: ownerId ? null : new Date(),
      },
      select: { id: true, clientId: true },
    });
    await tx.salesLeadOwnershipEvent.create({
      data: {
        salesLeadId: created.id,
        action: ownerId ? "ASSIGN" : "MANUAL_RETURN",
        toOwnerId: ownerId,
        actorId: session.user.id,
        reason: ownerId ? "创建销售机会" : "创建时未分配负责人",
      },
    });
    return created;
  });

  await audit({
    userId: session.user.id,
    action: "CRM_SALES_LEAD_CREATE",
    targetType: "SalesLead",
    targetId: lead.id,
    detail: { clientId: lead.clientId, title: data.title },
  });
  revalidatePath("/crm");
  revalidatePath("/clients");
  return { ok: true, id: lead.id };
}
```

**Step 5: Run tests and typecheck**

```powershell
npm run test:run -- src/tests/server/crm-leads.test.ts
npm run typecheck
```

Expected: PASS.

**Step 6: Commit**

```powershell
git add src/server/crm/schemas.ts src/server/crm/leads.ts src/tests/server/crm-leads.test.ts
git commit -m "feat: create and list CRM sales leads"
```

## Task 7: Add idempotent CRM operation receipts

**Files:**

- Create: `src/lib/crm/operation.ts`
- Create: `src/server/crm/operation-receipt.ts`
- Create: `src/tests/lib/crm-operation.test.ts`

**Step 1: Write failing hash and replay tests**

```ts
// src/tests/lib/crm-operation.test.ts
import { describe, expect, it } from "vitest";
import { stableCrmPayloadHash } from "@/lib/crm/operation";

describe("CRM 操作幂等", () => {
  it("字段顺序不影响 hash", () => {
    expect(stableCrmPayloadHash({ a: 1, b: 2 })).toBe(
      stableCrmPayloadHash({ b: 2, a: 1 }),
    );
  });

  it("内容不同则 hash 不同", () => {
    expect(stableCrmPayloadHash({ a: 1 })).not.toBe(
      stableCrmPayloadHash({ a: 2 }),
    );
  });
});
```

**Step 2: Run and confirm failure**

```powershell
npm run test:run -- src/tests/lib/crm-operation.test.ts
```

**Step 3: Implement canonical hash**

```ts
// src/lib/crm/operation.ts
import { createHash } from "node:crypto";

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonicalize(item)]),
    );
  }
  return value;
}

export function stableCrmPayloadHash(payload: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(canonicalize(payload)))
    .digest("hex");
}
```

**Step 4: Implement transaction receipt helper**

```ts
// src/server/crm/operation-receipt.ts
import type { Prisma } from "@prisma/client";
import { ActionError } from "@/lib/action-error";
import { stableCrmPayloadHash } from "@/lib/crm/operation";

export async function replayOrReserveOperation(
  tx: Prisma.TransactionClient,
  input: {
    operationId: string;
    actorId: string;
    action: string;
    targetId: string;
    payload: unknown;
  },
) {
  const payloadHash = stableCrmPayloadHash(input.payload);
  const existing = await tx.crmOperationReceipt.findUnique({
    where: {
      actorId_operationId: {
        actorId: input.actorId,
        operationId: input.operationId,
      },
    },
  });
  if (existing) {
    if (existing.payloadHash !== payloadHash) {
      throw new ActionError("操作编号已用于不同内容，请刷新后重试");
    }
    return { replay: true, result: existing.resultJson };
  }
  await tx.crmOperationReceipt.create({
    data: {
      operationId: input.operationId,
      actorId: input.actorId,
      action: input.action,
      targetId: input.targetId,
      payloadHash,
      status: "RUNNING",
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60_000),
    },
  });
  return { replay: false, result: null };
}

export async function finishOperation(
  tx: Prisma.TransactionClient,
  actorId: string,
  operationId: string,
  result: Prisma.InputJsonValue,
) {
  await tx.crmOperationReceipt.update({
    where: { actorId_operationId: { actorId, operationId } },
    data: { status: "SUCCESS", resultJson: result },
  });
}
```

**Step 5: Run tests and commit**

```powershell
npm run test:run -- src/tests/lib/crm-operation.test.ts
git add src/lib/crm/operation.ts src/server/crm/operation-receipt.ts src/tests/lib/crm-operation.test.ts
git commit -m "feat: add idempotent CRM operation receipts"
```

## Task 8: Record effective customer interactions

**Files:**

- Create: `src/server/crm/activities.ts`
- Create: `src/tests/server/crm-activities.test.ts`

**Step 1: Write failing schema tests**

```ts
// src/tests/server/crm-activities.test.ts
// @vitest-environment node
import { describe, expect, it } from "vitest";
import { recordActivitySchema } from "@/server/crm/schemas";

describe("CRM 沟通记录", () => {
  it("接通电话必须有摘要", () => {
    expect(
      recordActivitySchema.safeParse({
        salesLeadId: "cmcrmlead0000000000000001",
        channel: "PHONE",
        outcome: "CONNECTED",
        summary: "客户询问代理费",
        operationId: "11111111-1111-4111-8111-111111111111",
      }).success,
    ).toBe(true);
    expect(
      recordActivitySchema.safeParse({
        salesLeadId: "cmcrmlead0000000000000001",
        channel: "PHONE",
        outcome: "CONNECTED",
        summary: "",
        operationId: "11111111-1111-4111-8111-111111111111",
      }).success,
    ).toBe(false);
  });
});
```

**Step 2: Add `recordActivitySchema`**

```ts
export const recordActivitySchema = z.object({
  salesLeadId: z.string().cuid(),
  channel: z.enum(["PHONE", "WECHAT", "EMAIL", "MEETING", "OTHER"]),
  direction: z.enum(["OUTBOUND", "INBOUND", "INTERNAL"]).default("OUTBOUND"),
  outcome: z.enum([
    "NO_ANSWER",
    "CONNECTED",
    "VISIT_BOOKED",
    "DEFERRED",
    "NO_INTENT",
    "OTHER",
  ]),
  summary: z.string().trim().max(3000),
  intentLevel: z.enum(["A", "B", "C"]).optional().nullable(),
  occurredAt: z.coerce.date().default(() => new Date()),
  visitAt: z.coerce.date().optional().nullable(),
  nextAction: z.string().trim().max(500).optional().or(z.literal("")),
  nextFollowUpAt: z.coerce.date().optional().nullable(),
  operationId: z.string().uuid(),
});
```

**Step 3: Implement transaction**

`recordSalesLeadActivity` must:

1. Call `requireCrmSession("crm.write")`.
2. Load lead with visibility and validate ownership.
3. Run `replayOrReserveOperation`.
4. Replay existing result if found.
5. Create `ClientActivity`.
6. Set `lastEffectiveFollowUpAt` for effective outcomes:
   - `CONNECTED`, `VISIT_BOOKED`, `DEFERRED`, `NO_INTENT`.
7. Do not reset for `NO_ANSWER` or empty `OTHER`.
8. Update `intentLevel`, `nextFollowUpAt`, `stage` and `revision`.
9. Mark matching pending follow-up done when `operationId` matches accepted completion.
10. Write audit and finish operation receipt.

Core update:

```ts
const effective = ["CONNECTED", "VISIT_BOOKED", "DEFERRED", "NO_INTENT"].includes(data.outcome);
await tx.salesLead.update({
  where: { id: data.salesLeadId, revision: lead.revision },
  data: {
    lastEffectiveFollowUpAt: effective ? data.occurredAt : lead.lastEffectiveFollowUpAt,
    nextFollowUpAt: data.nextFollowUpAt ?? null,
    intentLevel: data.intentLevel ?? lead.intentLevel,
    firstFollowUpDueAt: effective ? null : lead.firstFollowUpDueAt,
    stage:
      data.outcome === "VISIT_BOOKED"
        ? "VISIT_BOOKED"
        : data.outcome === "NO_INTENT"
          ? "LOST"
          : lead.stage,
    revision: { increment: 1 },
  },
});
```

**Step 4: Run tests**

```powershell
npm run test:run -- src/tests/server/crm-activities.test.ts
npm run typecheck
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add src/server/crm/activities.ts src/server/crm/schemas.ts src/tests/server/crm-activities.test.ts
git commit -m "feat: record effective sales lead interactions"
```

## Task 9: Add sales follow-up tasks

**Files:**

- Create: `src/server/crm/follow-ups.ts`
- Create: `src/tests/server/crm-follow-ups.test.ts`
- Modify: `src/server/crm/schemas.ts`

**Step 1: Write failing tests**

```ts
// src/tests/server/crm-follow-ups.test.ts
// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createFollowUpSchema } from "@/server/crm/schemas";

describe("销售跟进任务", () => {
  it("跟进必须有截止时间和标题", () => {
    expect(
      createFollowUpSchema.safeParse({
        salesLeadId: "cmcrmlead0000000000000001",
        type: "CALL",
        title: "确认是否到所",
        dueAt: new Date().toISOString(),
      }).success,
    ).toBe(true);
  });

  it("拒绝无效日期", () => {
    expect(
      createFollowUpSchema.safeParse({
        salesLeadId: "cmcrmlead0000000000000001",
        type: "CALL",
        title: "确认是否到所",
        dueAt: "not-a-date",
      }).success,
    ).toBe(false);
  });
});
```

**Step 2: Implement schema and actions**

```ts
export const createFollowUpSchema = z.object({
  salesLeadId: z.string().cuid(),
  type: z.enum(["CALL", "WECHAT", "MEETING", "OFFICE_VISIT", "MATERIAL", "OTHER"]),
  title: z.string().trim().min(1).max(200),
  dueAt: z.coerce.date(),
  assigneeId: z.string().cuid().optional(),
  priority: z.coerce.number().int().min(0).max(2).default(0),
});
```

`createSalesFollowUp()` must:

- Require `crm.write`.
- Validate target sales lead ownership/access.
- Add the new follow-up in a transaction.
- Set the lead's `nextFollowUpAt` to the earliest pending follow-up.
- Send an in-app notification to the assignee when different from creator.
- Audit `CRM_FOLLOW_UP_CREATE`.

`completeSalesFollowUp()` must:

- Require a non-empty result.
- Set `DONE`, `completedAt`, and `result`.
- Recompute the lead's earliest pending `nextFollowUpAt`.

**Step 3: Run tests and commit**

```powershell
npm run test:run -- src/tests/server/crm-follow-ups.test.ts
git add src/server/crm/follow-ups.ts src/server/crm/schemas.ts src/tests/server/crm-follow-ups.test.ts
git commit -m "feat: add sales lead follow-up tasks"
```

## Task 10: Implement the pure lead-pool policy

**Files:**

- Create: `src/lib/crm/pool-policy.ts`
- Create: `src/tests/lib/crm-pool-policy.test.ts`

**Step 1: Write boundary tests**

```ts
// src/tests/lib/crm-pool-policy.test.ts
import { describe, expect, it } from "vitest";
import { evaluateLeadPool } from "@/lib/crm/pool-policy";

const now = new Date("2026-12-20T09:00:00+08:00");
const base = {
  now,
  warningDays: 7,
  graceDays: 3,
  firstFollowUpHours: 24,
};

describe("公海规则", () => {
  it("第 6 天仍为 OWNED", () => {
    expect(
      evaluateLeadPool({
        ...base,
        ownerAssignedAt: new Date("2026-12-14T09:00:00+08:00"),
        lastEffectiveFollowUpAt: null,
        nextFollowUpAt: null,
        protectionUntil: null,
        poolStatus: "OWNED",
        hasOpenIntake: false,
        hasMatter: false,
        closedAt: null,
      }).status,
    ).toBe("OWNED");
  });

  it("第 7 天进入 WARNING", () => {
    expect(
      evaluateLeadPool({
        ...base,
        ownerAssignedAt: new Date("2026-12-13T09:00:00+08:00"),
        lastEffectiveFollowUpAt: null,
        nextFollowUpAt: null,
        protectionUntil: null,
        poolStatus: "OWNED",
        hasOpenIntake: false,
        hasMatter: false,
        closedAt: null,
      }).status,
    ).toBe("WARNING");
  });

  it("第 10 天进入 POOL", () => {
    expect(
      evaluateLeadPool({
        ...base,
        ownerAssignedAt: new Date("2026-12-10T09:00:00+08:00"),
        lastEffectiveFollowUpAt: null,
        nextFollowUpAt: null,
        protectionUntil: null,
        poolStatus: "WARNING",
        hasOpenIntake: false,
        hasMatter: false,
        closedAt: null,
      }).status,
    ).toBe("POOL");
  });

  it("保护期内不回收", () => {
    expect(
      evaluateLeadPool({
        ...base,
        ownerAssignedAt: new Date("2026-12-01T09:00:00+08:00"),
        lastEffectiveFollowUpAt: null,
        nextFollowUpAt: null,
        protectionUntil: new Date("2026-12-21T09:00:00+08:00"),
        poolStatus: "OWNED",
        hasOpenIntake: false,
        hasMatter: false,
        closedAt: null,
      }).status,
    ).toBe("PROTECTED");
  });

  it("未来跟进计划暂停计时", () => {
    expect(
      evaluateLeadPool({
        ...base,
        ownerAssignedAt: new Date("2026-12-01T09:00:00+08:00"),
        lastEffectiveFollowUpAt: null,
        nextFollowUpAt: new Date("2026-12-22T09:00:00+08:00"),
        protectionUntil: null,
        poolStatus: "OWNED",
        hasOpenIntake: false,
        hasMatter: false,
        closedAt: null,
      }).status,
    ).toBe("SCHEDULED");
  });
});
```

**Step 2: Implement pure evaluator**

```ts
// src/lib/crm/pool-policy.ts
export type LeadPoolDecision =
  | { status: "CLOSED"; reason: "CLOSED" }
  | { status: "EXCLUDED"; reason: "OPEN_INTAKE" | "MATTER" }
  | { status: "PROTECTED"; until: Date }
  | { status: "SCHEDULED"; until: Date }
  | { status: "OWNED"; anchor: Date; idleDays: number }
  | { status: "WARNING"; anchor: Date; idleDays: number; dueAt: Date }
  | { status: "POOL"; anchor: Date; idleDays: number; reason: "INACTIVITY" | "FOLLOW_UP_MISSED" };

export function evaluateLeadPool(input: {
  now: Date;
  warningDays: number;
  graceDays: number;
  firstFollowUpHours: number;
  ownerAssignedAt: Date | null;
  lastEffectiveFollowUpAt: Date | null;
  nextFollowUpAt: Date | null;
  protectionUntil: Date | null;
  poolStatus: string;
  firstFollowUpDueAt?: Date | null;
  hasOpenIntake: boolean;
  hasMatter: boolean;
  closedAt: Date | null;
}): LeadPoolDecision {
  if (input.closedAt) return { status: "CLOSED", reason: "CLOSED" };
  if (input.hasOpenIntake) return { status: "EXCLUDED", reason: "OPEN_INTAKE" };
  if (input.hasMatter) return { status: "EXCLUDED", reason: "MATTER" };
  if (input.protectionUntil && input.protectionUntil > input.now) {
    return { status: "PROTECTED", until: input.protectionUntil };
  }

  if (input.firstFollowUpDueAt && input.firstFollowUpDueAt <= input.now) {
    return {
      status: "POOL",
      anchor: input.ownerAssignedAt ?? input.now,
      idleDays: input.warningDays + input.graceDays,
      reason: "FOLLOW_UP_MISSED",
    };
  }

  if (input.nextFollowUpAt && input.nextFollowUpAt > input.now) {
    return { status: "SCHEDULED", until: input.nextFollowUpAt };
  }

  const anchor =
    input.lastEffectiveFollowUpAt ??
    input.ownerAssignedAt ??
    input.now;
  const idleMs = Math.max(0, input.now.getTime() - anchor.getTime());
  const idleDays = Math.floor(idleMs / 86_400_000);
  const enterPoolDays = input.warningDays + input.graceDays;
  if (idleDays >= enterPoolDays) {
    return { status: "POOL", anchor, idleDays, reason: "INACTIVITY" };
  }
  if (idleDays >= input.warningDays) {
    return {
      status: "WARNING",
      anchor,
      idleDays,
      dueAt: new Date(anchor.getTime() + enterPoolDays * 86_400_000),
    };
  }
  return { status: "OWNED", anchor, idleDays };
}
```

**Step 3: Run and commit**

```powershell
npm run test:run -- src/tests/lib/crm-pool-policy.test.ts
git add src/lib/crm/pool-policy.ts src/tests/lib/crm-pool-policy.test.ts
git commit -m "feat: add lead pool policy engine"
```

## Task 11: Persist and preview the global pool rule

**Files:**

- Create: `src/server/crm/rules.ts`
- Create: `src/tests/server/crm-rules.test.ts`
- Modify: `src/server/crm/schemas.ts`

**Step 1: Write failing rule-validation tests**

```ts
// src/tests/server/crm-rules.test.ts
// @vitest-environment node
import { describe, expect, it } from "vitest";
import { leadPoolRuleSchema } from "@/server/crm/schemas";

describe("公海规则输入", () => {
  it("接受默认规则", () => {
    expect(
      leadPoolRuleSchema.safeParse({
        version: 1,
        enabled: true,
        warningDays: 7,
        graceDays: 3,
        firstFollowUpHours: 24,
        maxActiveLeads: null,
      }).success,
    ).toBe(true);
  });

  it("拒绝负数和 0 天", () => {
    expect(
      leadPoolRuleSchema.safeParse({
        version: 1,
        enabled: true,
        warningDays: 0,
        graceDays: 3,
        firstFollowUpHours: 24,
      }).success,
    ).toBe(false);
  });
});
```

**Step 2: Add rule schema**

```ts
export const leadPoolRuleSchema = z.object({
  version: z.number().int().min(1),
  enabled: z.boolean(),
  warningDays: z.number().int().min(1).max(365),
  graceDays: z.number().int().min(1).max(90),
  firstFollowUpHours: z.number().int().min(1).max(720),
  maxActiveLeads: z.number().int().min(1).max(1000).nullable().optional(),
});
```

**Step 3: Implement get/save/preview**

`getLeadPoolRule()` returns the `default` row or creates the default values.

`saveLeadPoolRule(input)`:

- Requires `crm.rules.manage`.
- Uses `version` optimistic locking.
- Rejects a save when the stored version changed.
- Writes `CRM_POOL_RULE_UPDATE` audit with before/after values.
- Increments the stored version.

`previewLeadPoolRule(input)`:

- Reads open leads in batches.
- Calls `evaluateLeadPool()` for each.
- Returns counts for `OWNED`, `WARNING`, `POOL`, `PROTECTED`, `SCHEDULED`, `EXCLUDED`.
- Does not write data.

**Step 4: Run tests and commit**

```powershell
npm run test:run -- src/tests/server/crm-rules.test.ts
git add src/server/crm/rules.ts src/server/crm/schemas.ts src/tests/server/crm-rules.test.ts
git commit -m "feat: manage global lead pool rules"
```

## Task 12: Scan warnings and reclaim inactive leads

**Files:**

- Create: `src/server/crm/pool-scan.ts`
- Create: `src/server/cron/jobs/scan-crm-lead-pool.ts`
- Create: `src/tests/server/crm-pool-scan.test.ts`
- Modify: `src/server/cron/scheduler.ts`

**Step 1: Write failing scan tests**

```ts
// src/tests/server/crm-pool-scan.test.ts
// @vitest-environment node
import { describe, expect, it } from "vitest";
import { shouldNotifyPoolWarning } from "@/server/crm/pool-scan";

describe("公海扫描通知", () => {
  it("同一天只通知一次", () => {
    expect(
      shouldNotifyPoolWarning({
        lastNotifiedAt: new Date("2026-12-20T10:00:00+08:00"),
        now: new Date("2026-12-20T18:00:00+08:00"),
      }),
    ).toBe(false);
  });

  it("跨日后可以再次通知", () => {
    expect(
      shouldNotifyPoolWarning({
        lastNotifiedAt: new Date("2026-12-20T10:00:00+08:00"),
        now: new Date("2026-12-21T09:00:00+08:00"),
      }),
    ).toBe(true);
  });
});
```

**Step 2: Implement the pure notification guard**

```ts
export function shouldNotifyPoolWarning(input: {
  lastNotifiedAt: Date | null;
  now: Date;
}): boolean {
  if (!input.lastNotifiedAt) return true;
  return (
    input.lastNotifiedAt.toLocaleDateString("sv-SE", {
      timeZone: "Asia/Shanghai",
    }) !==
    input.now.toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" })
  );
}
```

**Step 3: Implement scan**

`scanCrmLeadPool()` must:

1. Load the enabled global rule.
2. Batch-read open `SalesLead` records with client, intake and matter state.
3. Evaluate each record with `evaluateLeadPool()`.
4. For `WARNING`, change `poolStatus` to `WARNING` and notify the owner once per Shanghai day.
5. For `POOL`, use a transaction to:
   - Re-read the lead and confirm revision.
   - Set `ownerId=null`, `lastOwnerId`, `poolStatus=POOL`, `poolEnteredAt`, `returnReason`.
   - Create a `RECLAIM` ownership event.
   - Update `lastScannedAt` on the rule.
6. Write summary audit `CRM_POOL_SCAN`.
7. Return `{ warnings, reclaimed, skipped, failed }`.

Notification content must not contain full phone numbers:

```ts
await createNotification({
  userId: lead.ownerId,
  type: "SYSTEM",
  priority: result.status === "POOL" ? "HIGH" : "NORMAL",
  title:
    result.status === "POOL"
      ? "客户即将进入公海"
      : "客户跟进入口预警",
  content: `${lead.client.name} 已连续 ${result.idleDays} 天无有效跟进`,
  href: `/crm/leads/${lead.id}`,
  refType: "SalesLeadPool",
  refId: lead.id,
});
```

**Step 4: Register the cron**

Add to `registerCronJobs()`:

```ts
cron.schedule(
  "0 * * * *",
  () =>
    runWithFailureAudit(
      "客户公海扫描",
      "CRM_POOL_SCAN_FAILED_CRON",
      () => scanCrmLeadPool(),
    ),
  { timezone: TIMEZONE },
);
```

Update the final registered-job count and log string.

**Step 5: Run tests and commit**

```powershell
npm run test:run -- src/tests/server/crm-pool-scan.test.ts src/tests/lib/crm-pool-policy.test.ts
git add src/server/crm/pool-scan.ts src/server/cron/jobs/scan-crm-lead-pool.ts src/server/cron/scheduler.ts src/tests/server/crm-pool-scan.test.ts
git commit -m "feat: scan and reclaim inactive sales leads"
```

## Task 13: Claim a public-pool lead safely

**Files:**

- Create: `src/server/crm/claims.ts`
- Create: `src/tests/server/crm-claims.test.ts`

**Step 1: Write failing state tests**

```ts
// src/tests/server/crm-claims.test.ts
// @vitest-environment node
import { describe, expect, it } from "vitest";
import { assertClaimableLead } from "@/server/crm/claims";
import { ActionError } from "@/lib/action-error";

const poolLead = {
  id: "lead1",
  poolStatus: "POOL" as const,
  ownerId: null,
  closedAt: null,
  revision: 4,
};

describe("公海领取", () => {
  it("可领取公海客户", () => {
    expect(() => assertClaimableLead(poolLead)).not.toThrow();
  });

  it("已被领取时明确拒绝", () => {
    expect(() =>
      assertClaimableLead({ ...poolLead, poolStatus: "OWNED", ownerId: "u2" }),
    ).toThrow(ActionError);
  });

  it("已关闭客户不可领取", () => {
    expect(() =>
      assertClaimableLead({ ...poolLead, closedAt: new Date() }),
    ).toThrow(ActionError);
  });
});
```

**Step 2: Implement claim service**

```ts
export function assertClaimableLead(lead: {
  poolStatus: "POOL" | "OWNED" | "WARNING" | "CLOSED";
  ownerId: string | null;
  closedAt: Date | null;
}) {
  if (lead.closedAt) throw new ActionError("客户已关闭，不能领取");
  if (lead.poolStatus !== "POOL" || lead.ownerId) {
    throw new ActionError("该客户已被领取或已分配");
  }
}
```

`claimSalesLead({ salesLeadId, operationId })`:

1. Requires `crm.write` with OWN scope.
2. Starts a serializable transaction.
3. Uses `replayOrReserveOperation`.
4. Replays old result if the operation already completed.
5. Reads the lead and calls `assertClaimableLead`.
6. Executes a conditional update:

```ts
const changed = await tx.salesLead.updateMany({
  where: {
    id: salesLeadId,
    revision,
    poolStatus: "POOL",
    ownerId: null,
    closedAt: null,
  },
  data: {
    ownerId: session.user.id,
    ownerAssignedAt: now,
    firstFollowUpDueAt: new Date(now.getTime() + rule.firstFollowUpHours * 3_600_000),
    poolStatus: "OWNED",
    poolEnteredAt: null,
    revision: { increment: 1 },
  },
});
if (changed.count !== 1) throw new ActionError("该客户刚刚已被其他人领取");
```

7. Creates `CLAIM` ownership event.
8. Finishes the operation receipt and writes audit.

**Step 3: Add a real PostgreSQL concurrency verification script**

Create `scripts/verify-crm-claim-concurrency.ts` that starts two promises with the same lead revision and asserts exactly one succeeds. The script must use generated synthetic records only and clean them up.

**Step 4: Run tests and commit**

```powershell
npm run test:run -- src/tests/server/crm-claims.test.ts
git add src/server/crm/claims.ts src/tests/server/crm-claims.test.ts scripts/verify-crm-claim-concurrency.ts
git commit -m "feat: claim public pool leads atomically"
```

## Task 14: Assign, protect and manually return leads

**Files:**

- Create: `src/server/crm/ownership.ts`
- Create: `src/tests/server/crm-ownership.test.ts`

**Step 1: Write failing batch rules**

```ts
// src/tests/server/crm-ownership.test.ts
// @vitest-environment node
import { describe, expect, it } from "vitest";
import { assertAssignableOwner } from "@/lib/crm/access";

describe("主管分配", () => {
  it("拒绝停用销售", () => {
    expect(() =>
      assertAssignableOwner({ active: true, role: "CLIENT_ADVISOR" }),
    ).not.toThrow();
    expect(() =>
      assertAssignableOwner({ active: false, role: "CLIENT_ADVISOR" }),
    ).toThrow("销售账号已停用");
  });

  it("拒绝没有 CRM 写入权限的账号", () => {
    expect(() =>
      assertAssignableOwner({ active: true, role: "FINANCE" }),
    ).toThrow("目标账号无客户经营权限");
  });
});
```

**Step 2: Implement manager operations**

- `assignSalesLead({ salesLeadId, ownerId, reason, operationId })`
- `bulkAssignSalesLeads({ salesLeadIds, ownerId, reason })`
- `protectSalesLead({ salesLeadId, until, reason })`
- `unprotectSalesLead({ salesLeadId, reason })`
- `returnSalesLeadToPool({ salesLeadId, reason, operationId })`

All require `crm.pool.assign` except `returnSalesLeadToPool`, which permits the current owner with `crm.write`.

Batch assignment uses one transaction and a maximum of 50 unique IDs. If any ID is missing, closed, or already owned by another user, the whole batch rolls back.

Protection updates:

```ts
{
  protectionUntil: until,
  protectionReason: reason,
  protectedById: session.user.id,
  revision: { increment: 1 },
}
```

Every operation writes a `SalesLeadOwnershipEvent` and audit row.

**Step 3: Run tests and commit**

```powershell
npm run test:run -- src/tests/server/crm-ownership.test.ts src/tests/lib/crm-permissions.test.ts
git add src/server/crm/ownership.ts src/tests/server/crm-ownership.test.ts
git commit -m "feat: assign and protect sales lead ownership"
```

## Task 15: Add PWA manifest and conservative service worker

**Files:**

- Modify: `package.json`
- Modify: `package-lock.json`
- Modify: `next.config.mjs`
- Modify: `src/app/layout.tsx`
- Create: `src/app/manifest.ts`
- Create: `src/app/offline/page.tsx`
- Create: `src/app/sw.ts`
- Create: `public/icons/icon-192.png`
- Create: `public/icons/icon-512.png`
- Create: `public/icons/maskable-512.png`
- Create: `src/tests/lib/pwa-cache-policy.test.ts`

**Step 1: Install Serwist 9.6**

```powershell
$env:npm_config_cache = 'D:\CODEX数据库\AI法律\.tmp\npm-cache'
npm install @serwist/next@9.6.0 @serwist/cli@9.6.0 serwist@9.6.0
```

Expected: lockfile updates and no peer-dependency error for Next.js 16.

**Step 2: Write failing cache-policy test**

The test imports exported constants from `src/app/sw-policy.ts`:

```ts
// src/tests/lib/pwa-cache-policy.test.ts
import { describe, expect, it } from "vitest";
import { shouldCacheRequest } from "@/app/sw-policy";

describe("PWA 缓存白名单", () => {
  it("缓存构建静态资源", () => {
    expect(
      shouldCacheRequest(new Request("https://firm.test/_next/static/app.js")),
    ).toBe(true);
  });

  it("不缓存客户页面和接口", () => {
    expect(
      shouldCacheRequest(new Request("https://firm.test/crm/leads/1")),
    ).toBe(false);
    expect(
      shouldCacheRequest(new Request("https://firm.test/api/crm/operations")),
    ).toBe(false);
  });
});
```

Run:

```powershell
npm run test:run -- src/tests/lib/pwa-cache-policy.test.ts
```

Expected: FAIL.

**Step 3: Implement cache policy**

Create `src/app/sw-policy.ts`:

```ts
export const STATIC_CACHE = "lawlink-static-v1";

export function shouldCacheRequest(request: Request): boolean {
  const url = new URL(request.url);
  if (request.method !== "GET") return false;
  if (url.pathname.startsWith("/api/")) return false;
  if (/^\/(?:crm|clients|matters|intakes|finance|approvals)(?:\/|$)/.test(url.pathname)) {
    return false;
  }
  return (
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/icons/") ||
    url.pathname === "/favicon.svg" ||
    url.pathname === "/favicon.ico"
  );
}
```

**Step 4: Add Next.js/Serwist config**

```js
import withSerwistInit from "@serwist/next";

const withSerwist = withSerwistInit({
  cacheOnNavigation: false,
  swSrc: "src/app/sw.ts",
  swDest: "public/sw.js",
});

export default withSerwist(nextConfig);
```

`src/app/sw.ts` must use custom runtime caching and only call `shouldCacheRequest`; do not use `defaultCache`.

```ts
import { shouldCacheRequest } from "./sw-policy";
import { CacheFirst } from "serwist";
import { Serwist } from "serwist";

declare global {
  interface WorkerGlobalScope {
    __SW_MANIFEST: (import("serwist").PrecacheEntry | string)[] | undefined;
  }
}

declare const self: ServiceWorkerGlobalScope & WorkerGlobalScope;

const serwist = new Serwist({
  precacheEntries: self.__SW_MANIFEST,
  skipWaiting: false,
  clientsClaim: true,
  navigationPreload: true,
  runtimeCaching: [
    {
      matcher: ({ request }) => shouldCacheRequest(request),
      handler: new CacheFirst(),
    },
  ],
  fallbacks: {
    entries: [{ url: "/offline", matcher: ({ request }) => request.destination === "document" }],
  },
});
```

Do not import or use `defaultCache`; it would cache more than the approved whitelist.

**Step 5: Add manifest and offline page**

`src/app/manifest.ts`:

```ts
import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "LawLink 客户经营",
    short_name: "LawLink",
    start_url: "/crm",
    display: "standalone",
    background_color: "#F2F4F3",
    theme_color: "#007B7F",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
```

Add `manifest: "/manifest.webmanifest"` and `appleWebApp` metadata in `src/app/layout.tsx`.

`/offline` states that client data is not cached and offers a retry button.

**Step 6: Run tests and build**

```powershell
npm run test:run -- src/tests/lib/pwa-cache-policy.test.ts
npm run build
```

Expected: PASS and `public/sw.js` is generated.

**Step 7: Commit**

```powershell
git add package.json package-lock.json next.config.mjs src/app/layout.tsx src/app/manifest.ts src/app/offline/page.tsx src/app/sw.ts src/app/sw-policy.ts public/icons src/tests/lib/pwa-cache-policy.test.ts
git commit -m "feat: add installable offline-safe PWA shell"
```

## Task 16: Add the minimal offline outbox and replay endpoint

**Files:**

- Modify: `package.json`
- Modify: `package-lock.json`
- Create: `src/lib/crm/outbox.ts`
- Create: `src/app/api/crm/operations/activity/route.ts`
- Create: `src/server/crm/activity-core.ts`
- Create: `src/tests/lib/crm-outbox.test.ts`
- Modify: `src/server/crm/activities.ts`

Only `RECORD_ACTIVITY` can be queued while offline. Claims, manager assignments, protection and rule changes require an online connection because they depend on current ownership and may conflict with another salesperson.

**Step 1: Install the IndexedDB test helper**

```powershell
$env:npm_config_cache = 'D:\CODEX数据库\AI法律\.tmp\npm-cache'
npm install --save-dev fake-indexeddb
```

**Step 2: Write failing outbox tests**

```ts
// src/tests/lib/crm-outbox.test.ts
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import {
  clearCrmOutbox,
  listCrmOutbox,
  queueCrmActivity,
  removeCrmOutboxItem,
} from "@/lib/crm/outbox";

describe("CRM 断网队列", () => {
  beforeEach(async () => {
    await clearCrmOutbox();
  });

  it("只保存最小活动字段", async () => {
    await queueCrmActivity({
      operationId: "11111111-1111-4111-8111-111111111111",
      salesLeadId: "lead1",
      payload: {
        channel: "PHONE",
        direction: "OUTBOUND",
        outcome: "CONNECTED",
        summary: "客户考虑中",
        intentLevel: "B",
        occurredAt: "2026-12-20T10:00:00+08:00",
        nextAction: "发送报价",
        nextFollowUpAt: "2026-12-21T10:00:00+08:00",
      },
      createdAt: new Date("2026-12-20T10:00:00+08:00"),
    });
    const rows = await listCrmOutbox();
    expect(rows).toHaveLength(1);
    expect(rows[0].payload).not.toHaveProperty("client");
    expect(rows[0].payload).not.toHaveProperty("phone");
  });

  it("同步成功后可以删除单项", async () => {
    await queueCrmActivity({
      operationId: "22222222-2222-4222-8222-222222222222",
      salesLeadId: "lead1",
      payload: {
        channel: "PHONE",
        direction: "OUTBOUND",
        outcome: "NO_ANSWER",
        summary: "未接",
        occurredAt: "2026-12-20T10:00:00+08:00",
      },
      createdAt: new Date(),
    });
    await removeCrmOutboxItem("22222222-2222-4222-8222-222222222222");
    expect(await listCrmOutbox()).toHaveLength(0);
  });
});
```

**Step 3: Implement IndexedDB queue**

Use a database named `lawlink-crm-outbox`, version `1`, object store `activities`, key path `operationId`.

Expose:

```ts
export type QueuedCrmActivity = {
  operationId: string;
  salesLeadId: string;
  payload: {
    channel: string;
    direction: string;
    outcome: string;
    summary: string;
    intentLevel?: "A" | "B" | "C" | null;
    occurredAt: string;
    visitAt?: string | null;
    nextAction?: string;
    nextFollowUpAt?: string | null;
  };
  createdAt: Date;
};

export async function queueCrmActivity(item: QueuedCrmActivity): Promise<void>;
export async function listCrmOutbox(): Promise<QueuedCrmActivity[]>;
export async function removeCrmOutboxItem(operationId: string): Promise<void>;
export async function clearCrmOutbox(): Promise<void>;
```

Expire entries older than 7 days when listing. Report them as failed and never silently replay.

**Step 4: Refactor activity recording into a transaction core**

Move the database transaction from `src/server/crm/activities.ts` into:

```ts
export async function recordSalesLeadActivityTx(
  tx: Prisma.TransactionClient,
  actor: { id: string; role: string; rolePermissions?: RoleGrant[]; managerAuthorized?: boolean },
  input: RecordActivityInput,
  now = new Date(),
)
```

The online Server Action and the API route must both call this same core. Do not duplicate the activity, idempotency or lead update rules.

**Step 5: Add the replay route**

`src/app/api/crm/operations/activity/route.ts`:

```ts
export async function POST(request: Request) {
  const session = await getSession();
  if (!session?.user) {
    return Response.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }
  const json = await request.json();
  const parsed = recordActivitySchema.safeParse(json);
  if (!parsed.success) {
    return Response.json(
      { error: "INVALID_INPUT", issues: parsed.error.flatten() },
      { status: 400 },
    );
  }
  try {
    const result = await recordSalesLeadActivity(parsed.data);
    return Response.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "同步失败";
    return Response.json({ error: message }, { status: 409 });
  }
}
```

The frontend outbox flushes only when:

- `navigator.onLine` is true.
- The page becomes visible.
- The user presses “立即同步”.

Do not depend exclusively on `SyncManager` or iOS Background Sync.

**Step 6: Run tests and commit**

```powershell
npm run test:run -- src/tests/lib/crm-outbox.test.ts src/tests/server/crm-activities.test.ts
git add package.json package-lock.json src/lib/crm/outbox.ts src/server/crm/activity-core.ts src/server/crm/activities.ts "src/app/api/crm/operations/activity/route.ts" src/tests/lib/crm-outbox.test.ts
git commit -m "feat: replay offline CRM activity records"
```

## Task 17: Add mobile CRM navigation and core screens

**Files:**

- Create: `src/components/layout/mobile-bottom-nav.tsx`
- Modify: `src/components/layout/app-shell.tsx`
- Modify: `src/components/layout/nav-config.ts`
- Create: `src/app/(app)/crm/layout.tsx`
- Create: `src/app/(app)/crm/page.tsx`
- Create: `src/app/(app)/crm/leads/page.tsx`
- Create: `src/app/(app)/crm/leads/[id]/page.tsx`
- Create: `src/app/(app)/crm/pool/page.tsx`
- Create: `src/app/(app)/crm/follow-ups/page.tsx`
- Create: `src/app/(app)/crm/me/page.tsx`
- Create: `src/app/(app)/crm/_components/lead-card.tsx`
- Create: `src/app/(app)/crm/_components/pool-lead-card.tsx`
- Create: `src/app/(app)/crm/_components/call-outcome-sheet.tsx`
- Create: `src/app/(app)/crm/_components/sync-status.tsx`
- Create: `src/tests/app/crm-mobile-nav.test.tsx`
- Create: `src/tests/app/crm-call-outcome.test.tsx`

**Step 1: Write failing mobile-nav test**

```tsx
// src/tests/app/crm-mobile-nav.test.tsx
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/crm/pool",
}));

import { MobileBottomNav } from "@/components/layout/mobile-bottom-nav";

describe("客户顾问底部导航", () => {
  it("包含五个不超过拇指触达范围的入口", () => {
    render(<MobileBottomNav isClientAdvisor />);
    for (const label of ["今日", "客户", "公海", "跟进", "我的"]) {
      expect(screen.getByRole("link", { name: label })).toBeVisible();
    }
    expect(screen.getByRole("link", { name: "公海" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });
});
```

**Step 2: Implement bottom navigation**

Rules:

- Visible below `md`.
- Five links only.
- Each target has at least 44×44 CSS pixels.
- Use `env(safe-area-inset-bottom)`.
- `aria-current="page"` follows `usePathname()`.
- For non-CRM roles, do not render this bar.
- The app main content receives bottom padding while the bar is visible.

Links:

```ts
[
  { href: "/crm", label: "今日", icon: PhoneCall },
  { href: "/crm/leads", label: "客户", icon: Users },
  { href: "/crm/pool", label: "公海", icon: Waves },
  { href: "/crm/follow-ups", label: "跟进", icon: CalendarClock },
  { href: "/crm/me", label: "我的", icon: UserRound },
]
```

**Step 3: Build mobile pages**

`/crm`:

- Today’s calls
- Office visits
- Approaching warnings
- Pending outbox count

`/crm/leads`:

- Cards, not a wide table.
- Filters: mine/all, stage, intent, overdue.
- Card action: call, log call, schedule follow-up.

`/crm/leads/[id]`:

- Client identity and stage
- A/B/C intent
- Phone and call button
- Message timeline
- Follow-up list
- “移交律师” action for permitted states

`/crm/pool`:

- Masked phone until claim
- Show source, intent, last effective follow-up, pool reason and entry time
- Claim confirmation explains the 24-hour SLA
- No manager actions for plain client advisors

`/crm/follow-ups`:

- Overdue, today and upcoming groups
- Complete with required result

`/crm/me`:

- Outbox status
- PWA install instructions
- Sign out and clear local queue

**Step 4: Call result sheet**

`CallOutcomeSheet` must:

- Default to `CONNECTED`.
- Offer A/B/C intent chips.
- Require summary for connected outcomes.
- Offer next follow-up date shortcuts: tomorrow, 3 days, 7 days, custom.
- Require either a next follow-up or `DEFERRED` reason.
- For `VISIT_BOOKED`, require visit date/time.
- Generate a UUID `operationId` once when the sheet opens.
- Reuse the same operation ID on retry.
- If the request fails with a network error, queue the payload and show “等待网络”.

**Step 5: Responsive and accessibility checks**

- `min-h-dvh` instead of fixed `h-screen`.
- `inputMode="tel"` for phone fields.
- Visible labels.
- 44px minimum targets with 8px spacing.
- Focus moves to the first invalid field.
- Background scroll locks only while a sheet/dialog is open.

**Step 6: Run tests and commit**

```powershell
npm run test:run -- src/tests/app/crm-mobile-nav.test.tsx src/tests/app/crm-call-outcome.test.tsx
npm run typecheck
git add "src/app/(app)/crm" src/components/layout/mobile-bottom-nav.tsx src/components/layout/app-shell.tsx src/components/layout/nav-config.ts src/tests/app/crm-mobile-nav.test.tsx src/tests/app/crm-call-outcome.test.tsx
git commit -m "feat: add mobile CRM workspace"
```

## Task 18: Add the public-pool management and rule UI

**Files:**

- Create: `src/app/(admin)/admin/crm-rules/page.tsx`
- Create: `src/app/(admin)/admin/crm-rules/_components/pool-rule-form.tsx`
- Create: `src/app/(admin)/admin/crm-rules/_components/pool-rule-preview.tsx`
- Modify: `src/components/layout/admin-shell.tsx`
- Create: `src/tests/app/crm-rule-form.test.tsx`

**Step 1: Write failing form test**

```tsx
// src/tests/app/crm-rule-form.test.tsx
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const save = vi.fn();
vi.mock("@/server/crm/rules", () => ({
  saveLeadPoolRule: save,
  previewLeadPoolRule: vi.fn(),
}));

import { PoolRuleForm } from "@/app/(admin)/admin/crm-rules/_components/pool-rule-form";

describe("公海规则表单", () => {
  it("保存 7 天预警、3 天宽限和 24 小时首跟", async () => {
    save.mockResolvedValue({ ok: true });
    render(
      <PoolRuleForm
        initial={{
          version: 1,
          enabled: true,
          warningDays: 7,
          graceDays: 3,
          firstFollowUpHours: 24,
          maxActiveLeads: null,
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "保存规则" }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        version: 1,
        enabled: true,
        warningDays: 7,
        graceDays: 3,
        firstFollowUpHours: 24,
        maxActiveLeads: null,
      }),
    );
  });
});
```

**Step 2: Implement the page**

- Add “客户公海规则” under “业务规则”.
- Display that this is a global rule.
- Fields: enable, warning days, grace days, first follow-up hours, optional capacity.
- Preview button shows counts before saving.
- Save uses version conflict messages.
- Display last scan timestamp and result summary.

**Step 3: Run tests and commit**

```powershell
npm run test:run -- src/tests/app/crm-rule-form.test.tsx src/tests/server/crm-rules.test.ts
git add "src/app/(admin)/admin/crm-rules" src/components/layout/admin-shell.tsx src/tests/app/crm-rule-form.test.tsx
git commit -m "feat: add CRM public pool rule administration"
```

## Task 19: Connect SalesLead to Intake and Matter conversion

**Files:**

- Modify: `src/server/intakes/schemas.ts`
- Modify: `src/server/intakes/actions.ts`
- Create: `src/tests/server/crm-intake-conversion.test.ts`

**Step 1: Write failing transition tests**

```ts
// src/tests/server/crm-intake-conversion.test.ts
// @vitest-environment node
import { describe, expect, it } from "vitest";
import { assertSalesLeadReadyForIntake } from "@/server/crm/conversion";
import { ActionError } from "@/lib/action-error";

describe("销售机会转收案", () => {
  it("只有已移交律师的销售机会可创建收案", () => {
    expect(() =>
      assertSalesLeadReadyForIntake({
        stage: "HANDED_TO_LAWYER",
        closedAt: null,
        intakeId: null,
      }),
    ).not.toThrow();
    expect(() =>
      assertSalesLeadReadyForIntake({
        stage: "CONTACTED",
        closedAt: null,
        intakeId: null,
      }),
    ).toThrow(ActionError);
  });

  it("已有关联收案时不可重复创建", () => {
    expect(() =>
      assertSalesLeadReadyForIntake({
        stage: "HANDED_TO_LAWYER",
        closedAt: null,
        intakeId: "intake1",
      }),
    ).toThrow("该销售机会已创建收案");
  });
});
```

**Step 2: Implement conversion guard**

Create `src/server/crm/conversion.ts`:

```ts
export function assertSalesLeadReadyForIntake(lead: {
  stage: string;
  closedAt: Date | null;
  intakeId: string | null;
}) {
  if (lead.closedAt) throw new ActionError("销售机会已关闭");
  if (lead.intakeId) throw new ActionError("该销售机会已创建收案");
  if (lead.stage !== "HANDED_TO_LAWYER") {
    throw new ActionError("销售机会尚未移交律师");
  }
}
```

**Step 3: Extend Intake input**

Add optional `salesLeadId` to `intakeCreateSchema`:

```ts
salesLeadId: z.string().cuid().optional(),
```

In `createIntake()`:

- When `salesLeadId` exists, load the lead and its client.
- Require an authenticated lawyer or manager; client advisors cannot call this path.
- Verify the selected `clientId` matches `SalesLead.clientId`.
- Call `assertSalesLeadReadyForIntake`.
- Write `salesLeadId` to the new Intake in the same transaction.
- Update the lead stage to `HANDED_TO_LAWYER` if necessary and increment revision.
- Write audit `CRM_LEAD_HANDOFF_INTAKE`.

The Intake wizard may be prefilled from a query parameter, but the server remains the source of truth.

**Step 4: Update successful conversion**

Inside the successful `convertIntakeToMatter()` transaction, when `intake.salesLeadId` exists:

```ts
await tx.salesLead.update({
  where: { id: intake.salesLeadId },
  data: {
    stage: "CONVERTED",
    poolStatus: "CLOSED",
    closedAt: new Date(),
    ownerAssignedAt: null,
    firstFollowUpDueAt: null,
    revision: { increment: 1 },
  },
});
await tx.client.update({
  where: { id: intake.clientId! },
  data: { cooperationStatus: "SIGNED" },
});
```

Do not clear historical activity or ownership data.

**Step 5: Run tests and commit**

```powershell
npm run test:run -- src/tests/server/crm-intake-conversion.test.ts src/tests/server/intake-convert.test.ts
git add src/server/intakes/schemas.ts src/server/intakes/actions.ts src/server/crm/conversion.ts src/tests/server/crm-intake-conversion.test.ts
git commit -m "feat: connect sales leads to intake conversion"
```

## Task 20: Add CRM analytics for managers

**Files:**

- Create: `src/server/crm/analytics.ts`
- Create: `src/app/(app)/crm/analytics/page.tsx`
- Create: `src/tests/server/crm-analytics.test.ts`

**Step 1: Write pure metric tests**

```ts
// src/tests/server/crm-analytics.test.ts
// @vitest-environment node
import { describe, expect, it } from "vitest";
import { rate } from "@/server/crm/analytics";

describe("CRM 指标", () => {
  it("分母为零返回 null", () => {
    expect(rate(0, 0)).toBeNull();
  });

  it("按百分比保留一位小数", () => {
    expect(rate(1, 3)).toBe(33.3);
  });
});
```

**Step 2: Implement metrics**

`getCrmAnalytics({ from, to })` returns:

- new leads
- currently pooled
- warnings in the next 7 days
- automatic reclaims
- manual returns
- claims
- manager assignments
- 24-hour first-response rate
- average time in pool before claim
- pool-to-intake conversion rate
- A/B/C distribution
- source-to-intake conversion

Only `crm.read` with ALL scope or `crm.analytics` with ALL scope may see firm-wide metrics. OWN scope sees only the current advisor.

**Step 3: Build the page**

- Keep the existing “墨案” visual language.
- Use compact metric cards and one source conversion table.
- No decorative charts without accessible labels.
- Add a link on `/crm/me` and the desktop client center for authorized managers.

**Step 4: Run tests and commit**

```powershell
npm run test:run -- src/tests/server/crm-analytics.test.ts
git add src/server/crm/analytics.ts "src/app/(app)/crm/analytics/page.tsx" src/tests/server/crm-analytics.test.ts
git commit -m "feat: add CRM conversion analytics"
```

## Task 21: Backfill existing clients without destructive changes

**Files:**

- Create: `scripts/backfill-crm.ts`
- Create: `src/lib/crm/backfill.ts`
- Create: `src/tests/lib/crm-backfill.test.ts`
- Modify: `prisma/seed.ts`

**Step 1: Write failing idempotency tests**

```ts
// src/tests/lib/crm-backfill.test.ts
import { describe, expect, it } from "vitest";
import { sourceFromLegacyValue } from "@/lib/crm/backfill";

describe("CRM 历史回填", () => {
  it("相同自由文本生成相同标准来源", () => {
    expect(sourceFromLegacyValue(" 老客户介绍 ")).toEqual(
      sourceFromLegacyValue("老客户介绍"),
    );
  });

  it("空来源不生成字典项", () => {
    expect(sourceFromLegacyValue("  ")).toBeNull();
  });
});
```

**Step 2: Implement planning logic**

`sourceFromLegacyValue()` uses `normalizeSourceName()` and `inferSourceCategory()`.

The backfill planner includes a client only when:

- `deletedAt` is null.
- `cooperationStatus` is `POTENTIAL` or `NEGOTIATING`.
- There is no open `SalesLead`.
- There is no active `Intake` already representing the opportunity.

Owner resolution:

1. Most recent open Intake owner.
2. Most recent Matter owner.
3. `null`, which places the lead in the public pool.

Never fabricate a user or assign the administrator automatically.

**Step 3: Implement the script**

Commands:

```powershell
npm run backfill:crm -- --dry-run
npm run backfill:crm -- --apply
```

Add scripts to `package.json`:

```json
"backfill:crm": "tsx scripts/backfill-crm.ts"
```

The script must print:

- clients scanned
- leads planned
- leads created
- sources created
- owners resolved
- leads placed in pool
- skipped records

It must be idempotent and must not delete legacy `Client.source`.

**Step 4: Seed the default rule**

Add to `prisma/seed.ts`:

```ts
await prisma.leadPoolRule.upsert({
  where: { id: "default" },
  create: {
    id: "default",
    enabled: true,
    warningDays: 7,
    graceDays: 3,
    firstFollowUpHours: 24,
    timezone: "Asia/Shanghai",
  },
  update: {},
});
```

**Step 5: Run tests and commit**

```powershell
npm run test:run -- src/tests/lib/crm-backfill.test.ts
npm run prisma:generate
git add package.json prisma/seed.ts scripts/backfill-crm.ts src/lib/crm/backfill.ts src/tests/lib/crm-backfill.test.ts
git commit -m "feat: backfill legacy CRM leads"
```

## Task 22: Verify authorization, concurrency, mobile behavior and regressions

**Files:**

- Create: `src/tests/server/crm-authorization.test.ts`
- Create: `src/tests/server/crm-end-to-end.test.ts`
- Create: `scripts/verify-crm-mobile-flow.ts`
- Create: `docs/RELEASE-VALIDATION-crm.md`

**Step 1: Authorization matrix**

Cover:

| Actor | Allowed | Forbidden |
|---|---|---|
| CLIENT_ADVISOR | own leads, own activities, claim public leads | matters, materials, finance, conflict conclusions, manager assignment |
| LAWYER | attached handoff leads, intake conversion | other advisors’ leads |
| PRINCIPAL_LAWYER | all CRM, pool assignment, rule view | direct bypass of intake approval |
| CUSTOM with crm.read ALL | all CRM reads | matters unless separately granted |
| FINANCE | none by CRM default | lead list, pool, calls |

**Step 2: End-to-end flow**

Use synthetic data only:

1. Create CLIENT_ADVISOR user.
2. Create Client and SalesLead.
3. Record a connected call.
4. Schedule follow-up.
5. Book office visit.
6. Simulate 7 days idle and assert WARNING.
7. Simulate 3 more days and assert POOL.
8. Claim with second advisor.
9. Simulate 24 hours without follow-up and assert return to POOL.
10. Manager assigns and protects.
11. Lawyer creates Intake.
12. Approve and convert to Matter.
13. Assert lead closed, client SIGNED and historical timeline intact.

**Step 3: Real PostgreSQL concurrency**

Run:

```powershell
npx tsx scripts/verify-crm-claim-concurrency.ts
```

Expected:

```text
claim-a: success
claim-b: already_claimed
success_count=1
```

**Step 4: Browser verification**

Use GEO browser against the local or staging server with synthetic records:

- Install PWA on desktop Chrome and inspect the manifest.
- Exercise narrow viewport through responsive mode.
- Call link renders with the correct phone number.
- Call result sheet requires a summary.
- Simulate offline by stopping network in browser devtools.
- Queue a call result, restore network, click retry, verify one record only.
- Claim the same lead from two browser contexts, verify one success.
- Owner can see the lead; unrelated advisor cannot.
- Client advisor cannot open matter, finance, approval or document URLs.

**Step 5: Regression commands**

```powershell
npm run lint
npm run typecheck
npm run prisma:validate
npm run test:run
npm run build
```

Expected:

- Zero lint errors.
- Zero TypeScript errors.
- Prisma schema valid.
- All tests pass.
- Production build succeeds.

**Step 6: Migration rehearsal**

1. Back up the v2.0.1 database.
2. Restore into an isolated database.
3. Apply the migration.
4. Run `backfill:crm --dry-run`.
5. Run `backfill:crm --apply`.
6. Re-run apply and verify zero duplicate leads.
7. Verify existing clients, intakes, matters, files and permissions.
8. Record the rehearsal result in `docs/RELEASE-VALIDATION-crm.md`.

**Step 7: Commit**

```powershell
git add src/tests/server/crm-authorization.test.ts src/tests/server/crm-end-to-end.test.ts scripts/verify-crm-mobile-flow.ts docs/RELEASE-VALIDATION-crm.md
git commit -m "test: verify CRM mobile and lead pool workflows"
```

---

## Final acceptance checklist

- [ ] A client advisor cannot access legal matter data.
- [ ] A new opportunity remains visible to its owner before any Intake exists.
- [ ] A 7-day idle lead enters warning without duplicate notices.
- [ ] A 10-day idle lead enters the public pool with complete history.
- [ ] Protection and future follow-up pause reclaim.
- [ ] Two advisors cannot claim the same lead.
- [ ] A manager can assign one or many pool leads transactionally.
- [ ] Claimed leads without a first effective follow-up return to the pool.
- [ ] A call summary saved while offline replays exactly once.
- [ ] PWA caches no client, matter or financial response.
- [ ] Intake and Matter conversion retain the original SalesLead history.
- [ ] Existing client, matter, conflict, finance and archive tests still pass.

**Plan status:** Ready for TDD execution.
