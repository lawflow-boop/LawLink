# 超级管理员企业导入入口发布验证

日期：2026-12-04
分支：`feature/client-crm-mobile-pool`
代码提交：`6a16618`、`d44a957`

## 发布内容

- 企业档案页仅 `SUPER_ADMIN` 显示“导入爱企查数据”入口。
- 导入页、管理后台导航、预检、执行、轮询、批次历史和状态查询均只允许系统超级管理员。
- 从可配置权限及合伙人模板中移除 `enterprise.import`。
- 角色读取过滤已退役权限，旧角色仍可编辑保存。

## 验证结果

- 全量 Vitest：181 个测试文件，173 通过、8 跳过；1701 项测试，1637 通过、64 跳过。
- ESLint：0 error、0 warning。
- `npx tsc --noEmit`：通过。
- 生产构建：57 个路由生成成功。
- 规格审查：PASS，无权限绕行路径。
- 代码质量审查：Approve，无 Critical/Important 问题。
- 首次发布镜像：`lawlink-app:20261204-importfix`
- 当前线上镜像：`lawlink-app:20261204-importfix2`
- 当前镜像 ID：`sha256:b752a5a0fceaf78f5fe3301f957507c22dc440ab0f5580df33ce242bda996e55`
- 镜像内检查：`linux/arm64`、Node `v22.23.5`，编译产物包含“导入爱企查数据”。

## 线上问题与修复

- 首次发布后，真实 Excel 预检触发 React `#441`。
- 根因：PostgreSQL 将两个 advisory lock 参数推断为不存在的
  `pg_advisory_xact_lock(bigint, bigint)` 重载。
- 修复：两个锁键显式转换为 `integer`，提交 `d44a957`。
- 使用隔离数据库和用户提供的真实爱企查 XLSX 完成端到端预检：
  9119 行解析成功，9054 行待新增、65 行校验失败、0 冲突。
- 正式环境完成真实导入：批次 `cmx8irrnu00024aw457in6lk7`，
  新增 9054 条、失败 65 条、0 冲突，耗时约 7 分 05 秒。
- 导入过程逐批提交，每批 500 行；界面显示“正在导入”时数据库仍持续写入，
  不应重复确认或关闭页面。

## 导入性能优化

- 提交 `432c694`：批大小提升到 1000 行，每批只预查一次企业档案，
  逐行结果改为一次批量写入。
- 提交 `5d1ade3`：全新企业的档案、电话、邮箱、曾用名和企业编号分别批量写入；
  已有企业仍走原有的人工数据保护与更新流程。
- 使用同一份 9119 行真实爱企查导出文件和同一份导入前快照完成隔离基准：
  - 优化前正式导入：约 425 秒。
  - 第一阶段隔离基准：397.0 秒。
  - 第二阶段隔离基准：69.2 秒；预览约 7.9 秒。
  - 第二阶段仍为 9054 条新增、65 条失败、0 冲突，较优化前约快 6.1 倍。
- 两阶段隔离库的业务数据逐表计数一致：企业档案 9054、电话 44249、
  邮箱 35984、曾用名 1698、企业编号 18108、逐行结果 9119。
- 全量 Vitest：174 个测试文件通过、8 个跳过；1641 项测试通过、
  64 项按环境跳过。TypeScript 与 ESLint 通过。
- 性能版标签：`lawlink-app:20261204-importperf2`
- 原性能版镜像 ID：`sha256:9462d70a6909ab0d08210429a0352904354d3748417dde60865aebba91e82b7c`
- 隔离基准完成后已停止并删除两块含生产快照的临时 PostgreSQL 数据目录。

## 企业筛选修复发布

- 提交 `14b1361`：允许不填企业关键词，仅按状态、行业、省、市、区浏览；
  单次最多返回 30 条，并显示“筛选结果”分组。
- 部署前快照：
  `/volume1/docker/lawlink/backups/pre-filterfix-20261204-20261204T062518Z`
- 快照已通过 SHA256、`pg_restore --list`、runtime/storage/imports
  压缩包完整性校验。
- 当前镜像标签：`lawlink-app:20261204-importperf2`
- 当前镜像 ID：`sha256:21e984e6b3ddab380f3fb3c25b551d4127fb139710dad9e10790c6caee26cae8`
- 首次切换时应用容器在初始化任务完成前退出；初始化结束后手动启动应用，
  当前 `lawlink-app`、`lawlink-db`、`lawlink-caddy` 均为运行状态。
- 公网 `/api/ready` 返回 `{"status":"ready","database":"ok"}`。
- GEO 浏览器验收：搜索词为空、状态填写“开业”时，按钮可点击，
  页面显示“筛选结果”及 30 条企业档案。
- 回滚应用镜像：`lawlink-app:20261204-importfix2`
  （`sha256:b752a5a0fceaf78f5fe3301f957507c22dc440ab0f5580df33ce242bda996e55`）。

## 备份

- 首次部署前快照：`/volume1/docker/lawlink/backups/pre-importfix-20261204-20261204T034641Z`
- 首次部署后快照：`/volume1/docker/lawlink/backups/post-importfix-20261204-20261204T035547Z`
- 修正版部署前快照：`/volume1/docker/lawlink/backups/pre-importfix2-20261204-20261204T045938Z`
- 修正版部署后快照：`/volume1/docker/lawlink/backups/post-importfix2-20261204-20261204T050041Z`
- 爱企查正式导入后快照：`/volume1/docker/lawlink/backups/post-enterprise-import-20261204-20261204T051334Z`
- 所有快照均通过 SHA256、`pg_restore --list`、runtime/storage/imports 压缩包完整性校验。

## 隔离演练

- 从部署前快照恢复独立 PostgreSQL。
- 9 个迁移均已存在，无待应用迁移。
- Prisma Schema 校验通过。
- 新镜像 `/api/ready` 和登录页检查通过。
- 演练完成后已删除临时生产数据副本和临时容器。

## 正式部署

- `lawlink-app` 与 `lawlink-init` 已切换为 `lawlink-app:20261204-importfix2`。
- 初始化迁移与 seed 成功。
- `lawlink-db`、`lawlink-app`、`lawlink-caddy` 均为运行状态。
- 公网 `https://lawlink.hlhlawyer.cn/api/ready` 返回：

```json
{"status":"ready","database":"ok"}
```

- 响应源：`nas-wireguard`。

## 回滚

- 上一版应用镜像：`lawlink-app:20261204-importfix`
- 首次上线前镜像：`lawlink-app:20261204-crm`
- 回滚优先恢复修正版部署前快照；如仅应用代码异常，可先将 runtime compose 的两个应用镜像标签切回 `20261204-importfix`。

## 浏览器说明

公网健康检查和镜像内容已通过。GEO 浏览器验收空间仍被通知权限弹窗标记为用户控制，未绕过该提示；用户刷新公网企业档案页后可直接确认入口。
