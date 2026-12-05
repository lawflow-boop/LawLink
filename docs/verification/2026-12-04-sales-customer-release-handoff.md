# 销售快捷建档发布交接

- 分支：`feature/client-crm-mobile-pool`
- Task17 验证基线 HEAD：`d686450b1ebf39085a0e30dfbe6fe2c7dff08a47`
- Task17 docs-only baseline：`495e478bb9b76f73573a410fa809fbadbd02c114`
- Release-control revision：`495e478` 之后的 docs/config/log 提交；最终不可变 SHA 在提交后由 `git rev-parse HEAD` 记录
- 验证日期：2026-12-05（Asia/Shanghai）
- 发布范围：`/crm/customers/new` 销售快捷建档、客户复用/查重、销售机会联系人快照及对应权限、事务和 CI 门禁
- 当前结论：本地执行门禁已完成，发布分支可继续评审；远端 CI 尚未运行，未执行任何部署或生产迁移

## 变更区域

- 新增客户路由与响应式桌面/手机界面：
  `src/app/(app)/crm/customers/new/`，包括企业选择、个人客户、重复确认和销售机会字段。
- 销售客户服务层与 Server Actions：
  `src/server/crm/customer-entry/`，覆盖企业候选搜索、个人查重、安全关系分类、
  事务内客户/销售机会创建与复用、联系人快照和状态处理。
- CRM 页面权限与 403 边界：
  `src/lib/crm/page-session.ts`、`src/app/(app)/crm/layout.tsx`、
  `src/app/(app)/forbidden.tsx`、`src/app/(app)/crm/forbidden.tsx`，并更新销售机会入口和移动导航。
- 联系人电话规范化、企业检索和销售机会展示：
  `src/lib/enterprise/contact-phone.ts`、`src/server/enterprise/search.ts`、
  CRM lead card/detail 及相关测试。
- 事务计数器和完整 PostgreSQL runner：
  `src/lib/system-counter.ts`、`src/server/clients/code-generator.ts`、
  `scripts/test-crm-counter-postgres.mjs`、`scripts/support/` 及真实数据库测试。
- CI 与验证文件：`.github/workflows/ci.yml`、Task 15/16 证据和本交接文档。
- Docker build context：`.dockerignore` 排除 `.tmp/`、Next 生成目录、构建缓存及日志，
  并由现有构建上下文测试锁定；`.gitignore` 仅为本次脱敏 PostgreSQL 日志增加例外。
- 销售快捷建档自身唯一的数据库迁移：
  `prisma/migrations/20261204190000_sales_lead_contact_snapshot/migration.sql`。
  Task17 没有新增迁移。

## 硬门禁结果

| 门禁 | 结果 |
|---|---|
| 计划指定通用相关套件，默认并行，排除专用 PostgreSQL 文件 | 24/24 文件，377/377 测试通过 |
| Windows `pwsh` 清理测试单独复跑 | 3/3 文件，10/10 测试通过 |
| Task10 权限/清理 8 文件门禁 | 8/8 文件，31/31 测试通过 |
| 真实 PostgreSQL full runner | 1/1 文件，20/20 测试通过，0 skipped |
| Next typegen | 通过 |
| `tsc --noEmit` | 通过 |
| ESLint | 通过 |
| CI 契约测试 | 1/1 文件，4/4 测试通过 |
| Docker build context / CI / plan gate | 3/3 文件，25/25 测试通过 |
| Webpack 生产构建 | 通过 |

通用套件和 Task10 门禁均未出现测试或子进程 timeout。Windows 专项覆盖环境变量
absent、empty、nonempty 三种恢复路径，以及嵌套 junction/reparse-point 拒绝。

## PostgreSQL 20 项矩阵

管理员连接从项目 `.pg0` 实例元数据安全读取，密码和数据库 URL 未写入日志。
本次实际运行时间 UTC 为 `2026-12-05T03:26:52.718Z`，源码 SHA 为
`495e478bb9b76f73573a410fa809fbadbd02c114`，PostgreSQL 服务端为 `18.1`。
runner 生成了随机 schema `crm_counter_test_64519dc0e5ff9d55`，应用全部 11 个迁移并执行：

```text
Test Files  1 passed (1)
Tests       20 passed (20)

CRM_COUNTER_SCHEMA_REMOVED=crm_counter_test_64519dc0e5ff9d55
CRM_COUNTER_SCHEMA_PATTERN_REMAINING=0
CRM_PUBLIC_BUSINESS_TABLES_UNCHANGED=true
CRM_TEST_ENV_RESTORED=true
RUNNER_EXIT_CODE=0
```

脱敏原始日志：[task17-postgres-evidence.log](./assets/task17-postgres-evidence.log)。

20 项覆盖客户/销售机会原子性、重复约束、回滚、重放、联系人快照、所有客户关系
分支、受限连接池并发、事务内计数器回滚、连续客户编号，以及非新建分支不消耗编号。

## 静态检查与生产构建

静态门禁使用隔离的 `.next-dev`，执行：

```text
npx next typegen
npx tsc --noEmit
npm run lint
```

生产构建使用随机临时 32 字节 `STORAGE_ENCRYPTION_KEY`、禁止遥测并设置
`NEXT_DIST_DIR=.next-build`，执行 `npx next build --webpack`。密钥未打印或持久化，
三个环境变量均在 finally 中恢复。

构建路由证据：

```text
├ ƒ /crm/customers/new
BUILD_APP_PATH=/(app)/crm/customers/new/page
```

两个 forbidden 边界模块均进入生产构建：

```text
static/chunks/app/(app)/forbidden-cb0ea0eada7bb603.js
static/chunks/app/(app)/crm/forbidden-cb0ea0eada7bb603.js
```

构建产物还分别包含 `route-group` 与 `crm-segment` 边界标记。
`.next-dev` 与 `.next-build` 已按范围校验后删除，Git 索引/状态中无残留。
仓库根目录既有的 `.next/` 与 `.next-verify/` 不属于 Task17 生成物，未删除、未修改。
因为本次构建目录已清理，本次没有可交付构建包或构建包 SHA-256；发布包需在正式
部署流程中重新构建。

## HTTP 状态矩阵

本矩阵直接采用已提交的 Task16 真实 HTTP JSON：
[原始证据](./assets/task16-http-matrix.json)。Task16 验收说明见
[销售快捷建档桌面与手机验收](./2026-12-04-sales-customer-quick-create.md)。

| 身份/权限 | 路径 | 状态 | 结果 |
|---|---|---:|---|
| 未登录 | `/crm/customers/new` | 307 | `Location: /login?callbackUrl=%2Fcrm%2Fcustomers%2Fnew` |
| 内置 `CLIENT_ADVISOR` | `/crm/customers/new` | 200 | 渲染新增客户页面 |
| 内置 `CASE_CONSULTANT` | `/crm/customers/new` | 200 | 渲染新增客户页面 |
| CUSTOM `crm.read + crm.write + enterprise.read` | `/crm/customers/new` | 200 | 企业与个人路径可用 |
| CUSTOM `crm.read + crm.write` | `/crm/customers/new` | 200 | 个人路径可用，企业明确禁用 |
| CUSTOM `crm.write` only | `/crm/customers/new` | 403 | `route-group` 边界，由父 CRM layout 拒绝 |
| CUSTOM `crm.read` only | `/crm/customers/new` | 403 | `crm-segment` 边界，由页面 guard 拒绝 |

所有 200 证据均检测到创建页 Shell；两个 403 证据均未渲染创建页 Shell；未登录请求
保留 NextAuth 登录重定向，没有被转换为 CRM 403。JSON 的
`assertions.passed=true`。

## 浏览器证据

- [Task16 完整桌面/手机验收](./2026-12-04-sales-customer-quick-create.md)
- 200：[内置谈案助理](./assets/task16-case-consultant-200.png)、
  [自定义读写+企业](./assets/task16-custom-rw-enterprise-200.png)
- 403：[write-only route-group](./assets/task16-write-only-403-route-group.png)、
  [read-only crm-segment](./assets/task16-read-only-403-crm-segment.png)
- 307：[未登录跳转登录页](./assets/task16-unauthenticated-login.png)
- 桌面：[销售机会入口](./assets/task16-desktop-leads.png)、
  [企业预览](./assets/task16-enterprise-preview-desktop.png)、
  [创建成功](./assets/task16-created-lead-desktop.png)、
  [公海联系方式隐藏](./assets/task16-pool-privacy.png)
- 手机：[个人客户表单](./assets/task16-mobile-personal.png)、
  [弱重复确认后创建](./assets/task16-mobile-created-lead.png)、
  [离线状态](./assets/task16-mobile-offline.png)

Task16 的 390px 手机验证使用视口收缩模拟软键盘，不等同于真实 Android 软键盘测试。

## CI 发布门禁

`.github/workflows/ci.yml` 已由 `js-yaml` 成功解析，`verify` job 的
`timeout-minutes` 为 30。CI 刻意运行全量 Vitest 并仅排除专用 CRM PostgreSQL
文件；它是 Task17 本地 24 文件相关套件的严格超集，因此接受更严格的 CI 口径。
测试步骤顺序为：

1. `npx vitest run --exclude src/tests/integration/crm-customer-entry.postgres.test.ts`
2. `npm run test:crm-customer-entry-postgres`
3. `npm run build`

两步测试均未设置 `if` 或 `continue-on-error`，失败会阻断后续构建。
`enterprise-ci-workflow.test.ts` 4/4 通过，验证了命令、顺序、30 分钟超时及
PostgreSQL 服务配置。

以上只是本地契约验证，不代表远端 CI 已通过。分支尚未 push，远端 CI 状态为
**未运行**。发布前必须先取得用户明确授权的 push/PR，并确认最终提交的 CI
工作流为 green；远端 CI 未通过不得部署。

## 发布前控制（本次未执行）

以下步骤只有在同时满足三项条件后才能开始：用户新指令明确包含“部署”；
用户另行授权 push/PR；最终发布提交的远端 CI 已 green。部署目录、镜像 digest、
私有网络和健康检查约定参见
[NAS 部署说明：首次准备](../../deploy/nas/README.md#首次准备) 与
[日常启动](../../deploy/nas/README.md#日常启动)。

当前 NAS 说明明确处于“不启用自动备份”阶段，不能把同机或自动任务视为已有备份；
本节要求的是发布前人工备份门禁。另见
[备份与恢复风险](../../deploy/nas/README.md#备份与恢复风险)。

### a. 记录当前基线并完成数据库备份

以 NAS 部署管理员身份进入 `/volume1/docker/lawlink`。新镜像 tag/digest 必须由
发布负责人提供，以下尖括号内容不得原样用于部署：

```sh
cd /volume1/docker/lawlink
umask 077
RELEASE_ID="$(date -u +%Y%m%dT%H%M%SZ)"
NEW_IMAGE_TAG='lawlink-app:<USER-PROVIDED-NEW-TAG>'
NEW_IMAGE_DIGEST='sha256:<USER-PROVIDED-NEW-DIGEST>'
NEW_IMAGE_REFERENCE="${NEW_IMAGE_TAG}@${NEW_IMAGE_DIGEST}"
ROLLBACK_IMAGE_TAG='lawlink-app:20261204-stagestatus'

printf '%s\n' "$NEW_IMAGE_REFERENCE" |
  grep -Eq '@sha256:[0-9a-f]{64}$' ||
  { echo "invalid NEW_IMAGE_DIGEST" >&2; exit 1; }
docker image inspect "$NEW_IMAGE_TAG" >/dev/null
docker image inspect "$NEW_IMAGE_REFERENCE" >/dev/null
test "$(
  docker image inspect "$NEW_IMAGE_REFERENCE" --format '{{.Architecture}}'
)" = 'arm64'
```

先验证回滚标签实际存在，记录当前应用镜像 tag、内容 digest 和 `.env` 中现有的
完整 `LAWLINK_IMAGE` 引用。不得打印 `.env` 全文：

```sh
docker image inspect "$ROLLBACK_IMAGE_TAG" >/dev/null
CURRENT_IMAGE_ID="$(
  docker image inspect "$ROLLBACK_IMAGE_TAG" --format '{{.Id}}'
)"
CURRENT_REPO_DIGESTS="$(
  docker image inspect "$ROLLBACK_IMAGE_TAG" --format '{{join .RepoDigests ","}}'
)"
CURRENT_APPLICATION_IMAGE_REFERENCE="$(
  awk -F= '$1 == "LAWLINK_IMAGE" { sub(/^[^=]*=/, ""); print; exit }' .env
)"

printf '%s\n' "$CURRENT_APPLICATION_IMAGE_REFERENCE" |
  grep -Eq '@sha256:[0-9a-f]{64}$' ||
  { echo "current LAWLINK_IMAGE lacks an immutable digest" >&2; exit 1; }
printf '%s\n' "$CURRENT_APPLICATION_IMAGE_REFERENCE" |
  grep -Fqx "$ROLLBACK_IMAGE_TAG@$CURRENT_IMAGE_ID" ||
  echo "record tag/content digest separately for rollback audit" >&2
```

`lawlink-app:20261204-stagestatus` 是发布负责人指定的当前已知良好 tag，但 Task17
没有登录 NAS 验证其实际存在，也未取得其 digest。实际部署开始前若
`docker image inspect` 失败、当前镜像引用没有 digest，或日志无法记录，直接停止。

随后创建独立备份目录、数据库自定义格式 dump、校验和及可读列表。当前阶段没有
自动备份，因此备份命令必须由发布操作人现场执行：

```sh
BACKUP_DIR="/volume1/docker/lawlink/backups/pre-sales-customer-${RELEASE_ID}"
BACKUP_PATH="${BACKUP_DIR}/postgres.dump"
install -d -m 0700 "$BACKUP_DIR"

docker compose --env-file .env -f compose.yaml exec -T db sh -lc \
  'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom' \
  > "$BACKUP_PATH"
chmod 600 "$BACKUP_PATH"
test -s "$BACKUP_PATH"
sha256sum "$BACKUP_PATH" | tee "${BACKUP_DIR}/SHA256SUMS"
docker compose --env-file .env -f compose.yaml exec -T db \
  pg_restore --list < "$BACKUP_PATH" > "${BACKUP_DIR}/postgres.list"
test -s "${BACKUP_DIR}/postgres.list"
```

在发布记录中写入 `CURRENT_IMAGE_ID`、`CURRENT_REPO_DIGESTS`、
`CURRENT_APPLICATION_IMAGE_REFERENCE`、`BACKUP_DIR` 和 `BACKUP_PATH`。数据库备份
失败、校验和失败或 `pg_restore --list` 失败均不得继续。若安全策略要求可恢复性，
还必须把加密备份复制到批准的异机介质；同一 NAS 上的副本不构成灾难恢复。

### b. 在部署新应用前执行前向迁移

使用用户提供的新镜像运行且仅运行 `prisma migrate deploy`。禁止先切换 app，禁止
运行会展开并打印数据库 URL 的 Compose 配置输出：

```sh
docker compose --env-file .env -f compose.yaml ps
LAWLINK_IMAGE="$NEW_IMAGE_REFERENCE" \
  docker compose --env-file .env -f compose.yaml -f compose.init.yaml \
  --profile init run --rm --no-deps -T init \
  sh -lc 'npx prisma migrate deploy'
```

该命令在 `init` 服务内使用生产 `DATABASE_URL`，但不会让新应用接流量，也不会执行
`seed`。迁移失败时停止发布，继续运行当前 app；不要通过删除迁移记录、改成
`db push` 或跳过失败迁移继续。

### c. 验证迁移状态和新增列

先用同一个新镜像验证 Prisma migration status：

```sh
LAWLINK_IMAGE="$NEW_IMAGE_REFERENCE" \
  docker compose --env-file .env -f compose.yaml -f compose.init.yaml \
  --profile init run --rm --no-deps -T init \
  sh -lc 'npx prisma migrate status'
```

预期没有 pending migration。随后直接查询生产库，输出必须包含
`contactName|text`、`contactPhone|text`，且目标迁移 `finished_at` 非空：

```sh
docker compose --env-file .env -f compose.yaml exec -T db sh -s <<'SH'
psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" <<'SQL'
SELECT column_name || '|' || data_type
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'SalesLead'
  AND column_name IN ('contactName', 'contactPhone')
ORDER BY column_name;

SELECT migration_name || '|' || (finished_at IS NOT NULL)::text
FROM "_prisma_migrations"
WHERE migration_name = '20261204190000_sales_lead_contact_snapshot';
SQL
SH
```

列缺失、迁移未完成、存在额外 pending migration 或查询报错时停止，不切换 app。

### d. 部署用户提供的精确新镜像

发布操作人只能在 `.env` 中把 `LAWLINK_IMAGE` 更新为
`NEW_IMAGE_REFERENCE`，不得使用 `latest/main/stable/production`，不得打印 `.env`。
镜像引用验证通过后，只重建 app，不重启 db：

```sh
ACTUAL_IMAGE_REFERENCE="$(
  awk -F= '$1 == "LAWLINK_IMAGE" { sub(/^[^=]*=/, ""); print; exit }' .env
)"
test "$ACTUAL_IMAGE_REFERENCE" = "$NEW_IMAGE_REFERENCE"
docker compose --env-file .env -f compose.yaml config --quiet
docker compose --env-file .env -f compose.yaml up -d --no-deps --wait app

EXPECTED_IMAGE_ID="$(
  docker image inspect "$NEW_IMAGE_REFERENCE" --format '{{.Id}}'
)"
RUNNING_IMAGE_ID="$(
  docker inspect lawlink-app --format '{{.Image}}'
)"
test "$RUNNING_IMAGE_ID" = "$EXPECTED_IMAGE_ID"
```

`config --quiet` 必须成功，app 必须由 Compose 健康检查转为 healthy，运行容器镜像 ID
必须与用户提供的 digest 对应。应用镜像应在 CI 或其他构建主机构建，不在 NAS 构建。

### e. 健康、ready、权限 smoke 与回滚触发

上线后至少执行：

```sh
LAWLINK_DOMAIN="$(
  awk -F= '$1 == "LAWLINK_DOMAIN" { sub(/^[^=]*=/, ""); print; exit }' .env
)"
curl --fail --silent --show-error \
  "https://${LAWLINK_DOMAIN}/api/health" >/dev/null
curl --fail --silent --show-error \
  "https://${LAWLINK_DOMAIN}/api/ready" >/dev/null
test "$(
  curl --silent --show-error -o /dev/null \
    -w '%{http_code}' "https://${LAWLINK_DOMAIN}/login"
)" = "200"
test "$(
  curl --silent --show-error -o /dev/null \
    -w '%{http_code}' "https://${LAWLINK_DOMAIN}/crm/customers/new"
)" = "307"
docker compose --env-file .env -f compose.yaml ps
```

还要在 GEO 浏览器使用合成账号复验 Task16 权限矩阵：具备 `crm.read + crm.write`
的销售角色访问 `/crm/customers/new` 为 200；write-only 为 `route-group` 403；
read-only 为 `crm-segment` 403；未登录为 `/login` 307。任何创建页 5xx、错误
200/403、客户表单未渲染或迁移列不可用均视为失败。

以下任一条件触发回滚：

- app 在 `--wait` 后仍未 healthy，或 `/api/health`、`/api/ready` 非 200。
- 登录页、创建页或权限矩阵持续出现 500、错误跳转或错误 403。
- app 日志出现 Prisma 列缺失、数据库连接失败、持续崩溃循环或新增迁移不可用。
- 运行镜像 ID 与 `NEW_IMAGE_REFERENCE` 不一致。

回滚时先停新 app，恢复部署前记录的精确当前镜像引用，再启动旧 app：

```sh
docker image inspect "$ROLLBACK_IMAGE_TAG" >/dev/null
test -n "$CURRENT_APPLICATION_IMAGE_REFERENCE"
docker compose --env-file .env -f compose.yaml stop app
# 在 .env 中把 LAWLINK_IMAGE 恢复为 CURRENT_APPLICATION_IMAGE_REFERENCE，禁止打印全文
docker compose --env-file .env -f compose.yaml config --quiet
docker compose --env-file .env -f compose.yaml up -d --no-deps --wait app
docker inspect lawlink-app --format '{{.Image}}'
curl --fail --silent --show-error \
  "https://${LAWLINK_DOMAIN}/api/ready" >/dev/null
```

实际回滚前必须再次确认 `lawlink-app:20261204-stagestatus` 及记录的 digest 存在。
保留 `SalesLead.contactName` / `contactPhone` 两列是向后兼容的；禁止盲目执行
down migration、删除列或重建数据库。只有确认数据库损坏且应用回滚不能恢复时，
才可由数据库负责人在明确的数据丢失窗口内批准从 `BACKUP_PATH` 恢复；备份之后的
新增业务数据会丢失。

## 已知限制与后续项

以下不是本次发布硬门禁的未完成项，而是上线前或上线后的容量/真机跟进：

- 个人重复查重限流是进程内固定窗口，仅约束单个应用进程，不是多实例全局硬限制。
- 多实例或高流量上线前，应增加规范化搜索键/表达式索引及基础设施级限流，并在
  生产代表性客户量下验证阈值和事务内 3 秒 `statement_timeout`。
- 已软删除的 Client 可能仍保留 open SalesLead；客户删除时的联动清理/约束是独立后续项。
- 真实 Android 软键盘的点击、收展和安全区行为仍需在目标真机检查。
- 企业法人/法律主体检索在大规模数据下仍需生产规模压测；`%keyword%` 回退可能顺序扫描，
  应按实际企业量评估规范化检索键、表达式索引或扫描超时。

## 回滚与迁移

销售快捷建档对应的唯一迁移是
`20261204190000_sales_lead_contact_snapshot`，仅向 `SalesLead` 增加可空的
`contactName`、`contactPhone` 两列，并设置 5 秒 `lock_timeout`；旧应用可忽略这两列。

回滚顺序必须是：

1. 先回滚应用版本。
2. 再经独立数据库回滚评审后移除两列。

直接删除两列会永久丢失已保存的销售机会联系人快照。本仓库没有为此生成或执行自动
破坏性回滚脚本。

## 部署状态

未部署腾讯云、NAS 或公网；未执行生产数据库迁移；未修改线上密钥或业务数据。
本次只生成可发布分支和本交接文档。正式部署必须收到包含“部署”的新用户指令。
