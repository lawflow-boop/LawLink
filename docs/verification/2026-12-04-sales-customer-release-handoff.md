# 销售快捷建档发布交接

- 分支：`feature/client-crm-mobile-pool`
- Task17 验证基线 HEAD：`d686450b1ebf39085a0e30dfbe6fe2c7dff08a47`
- 验证日期：2026-12-05（Asia/Shanghai）
- 发布范围：`/crm/customers/new` 销售快捷建档、客户复用/查重、销售机会联系人快照及对应权限、事务和 CI 门禁
- 当前结论：硬门禁全部完成，可交接发布分支；未执行任何部署或生产迁移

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
| Webpack 生产构建 | 通过 |

通用套件和 Task10 门禁均未出现测试或子进程 timeout。Windows 专项覆盖环境变量
absent、empty、nonempty 三种恢复路径，以及嵌套 junction/reparse-point 拒绝。

## PostgreSQL 20 项矩阵

管理员连接从项目 `.pg0` 实例元数据安全读取，密码未输出、未写入仓库。runner
生成了随机 schema `crm_counter_test_67ec8758bf63d15d`，应用全部 11 个迁移并执行：

```text
Test Files  1 passed (1)
Tests       20 passed (20)

CRM_COUNTER_SCHEMA_REMOVED=crm_counter_test_67ec8758bf63d15d
CRM_COUNTER_SCHEMA_PATTERN_REMAINING=0
CRM_PUBLIC_BUSINESS_TABLES_UNCHANGED=true
CRM_TEST_ENV_RESTORED=true
```

独立只读复核结果：

```text
crm_counter_test_schemas=0
public_tables=25
```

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
`.next-dev` 与 `.next-build` 已安全删除，Git 索引/状态中无残留。因为构建目录已清理，
本次没有可交付构建包或构建包 SHA-256；发布包需在正式部署流程中重新构建。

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
`timeout-minutes` 为 30。测试步骤顺序为：

1. `npx vitest run --exclude src/tests/integration/crm-customer-entry.postgres.test.ts`
2. `npm run test:crm-customer-entry-postgres`
3. `npm run build`

两步测试均未设置 `if` 或 `continue-on-error`，失败会阻断后续构建。
`enterprise-ci-workflow.test.ts` 4/4 通过，验证了命令、顺序、30 分钟超时及
PostgreSQL 服务配置。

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
