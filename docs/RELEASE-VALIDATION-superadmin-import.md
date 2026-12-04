# 超级管理员企业导入入口发布验证

日期：2026-12-04
分支：`feature/client-crm-mobile-pool`
代码提交：`6a16618`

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
- NAS ARM64 镜像：`lawlink-app:20261204-importfix`
- 镜像 ID：`sha256:d11514fb69999f5a16805b72f2d0468deab67149692b31642e566e83e7523433`
- 镜像内检查：`linux/arm64`、Node `v22.23.5`，编译产物包含“导入爱企查数据”。

## 备份

- 部署前快照：`/volume1/docker/lawlink/backups/pre-importfix-20261204-20261204T034641Z`
- 部署后快照：`/volume1/docker/lawlink/backups/post-importfix-20261204-20261204T035547Z`
- 两份快照均通过 SHA256、`pg_restore --list`、runtime/storage/imports 压缩包完整性校验。

## 隔离演练

- 从部署前快照恢复独立 PostgreSQL。
- 9 个迁移均已存在，无待应用迁移。
- Prisma Schema 校验通过。
- 新镜像 `/api/ready` 和登录页检查通过。
- 演练完成后已删除临时生产数据副本和临时容器。

## 正式部署

- `lawlink-app` 与 `lawlink-init` 已切换为 `lawlink-app:20261204-importfix`。
- 初始化迁移与 seed 成功。
- `lawlink-db`、`lawlink-app`、`lawlink-caddy` 均为运行状态。
- 公网 `https://lawlink.hlhlawyer.cn/api/ready` 返回：

```json
{"status":"ready","database":"ok"}
```

- 响应源：`nas-wireguard`。

## 回滚

- 上一版镜像：`lawlink-app:20261204-crm`
- 回滚优先恢复部署前快照；如仅应用代码异常，可先将 runtime compose 的两个应用镜像标签切回上一版。

## 浏览器说明

公网健康检查和镜像内容已通过。GEO 浏览器验收空间仍被通知权限弹窗标记为用户控制，未绕过该提示；用户刷新公网企业档案页后可直接确认入口。
