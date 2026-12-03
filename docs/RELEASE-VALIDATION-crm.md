# LawLink CRM 发布验证记录

日期：2026-12-03
分支：`feature/client-crm-mobile-pool`

## 已通过

- 全量 Vitest：181 个测试文件，173 通过、8 跳过；1694 项测试，1630 通过、64 跳过。Windows 满载下既有企业 Excel 解析用例偶发超过默认 5 秒，最终以 10 秒上限复跑全部通过。
- `npm run lint`：0 error、0 warning。
- `npx tsc --noEmit`：通过。执行前使用 `NEXT_DIST_DIR=.next-build npx next typegen` 生成路由类型。
- `prisma validate`：Schema 通过。由于本机没有 `DATABASE_URL`，校验时使用了仅用于解析的占位 PostgreSQL URL。
- `npx tsx scripts/verify-crm-mobile-flow.ts`：公海 7 天预警、10 天入池、领取状态和 PWA 公共入口全部通过。
- 生产构建：`NEXT_DIST_DIR=.next-build NEXT_TELEMETRY_DISABLED=1 npx next build --webpack` 通过，57/57 静态页生成完成，Serwist 生成 `/sw.js`。
- GEO 浏览器：
  - `/manifest.webmanifest` 返回 `application/manifest+json`，包含 `start_url=/crm` 与 `display=standalone`。
  - `/offline` 无需登录即可打开，明确提示不缓存客户资料，并提供重试入口。
- 本地隔离 PostgreSQL：
  - 双事务同时领取同一公海客户时恰好一个成功。
  - 并发脚本退出后合成 User、Client、SalesLead 与 OwnershipEvent 均清理为基线。
  - 历史回填 `--dry-run` 计划 1 条；首次 `--apply` 创建 1 条；再次 `--apply` 创建 0 条，原 `Client.source` 保留。

## 自动化覆盖

- 客户顾问 CRM 权限、本人客户与公海可见性。
- 销售机会创建、来源归一、有效沟通、跟进任务和操作幂等。
- 公海规则、预警、自动回收、安全领取、分配、保护和主动退回。
- 移动底栏、通话结果校验、离线队列和补交 API。
- 公海页不向客户端下发完整手机号，主管可批量分配，断网补交保留关联跟进任务编号。
- 收案关联、转正式案件后关闭销售机会并更新客户合作状态。
- 经营分析指标、历史客户回填计划与默认公海规则 seed。

## 待 NAS 环境完成

本地隔离 PostgreSQL 已覆盖自动化并发和回填；以下项目仍需在 NAS 实机执行：

- 正式数据库备份、恢复到全新隔离库后执行全部 Prisma 迁移。
- 已登录状态下的真实移动端领取、通话补交和跨账号隔离浏览器回放。

本地浏览器中的两组管理员凭据均返回“邮箱或密码错误”。为避免触发 15 分钟锁定的余下次数，没有继续尝试。完成 NAS 环境验证前，不应切换线上正式流量。

## NAS 验收顺序

1. 备份当前数据库、附件和 Compose 配置。
2. 恢复一份隔离数据库并应用 CRM 迁移。
3. 在隔离库执行 `npm run backfill:crm -- --dry-run`，确认计划数。
4. 提供真实 `--actor-id` 后执行 `--apply`，再执行一次确认重复创建为 0。
5. 运行真实 PostgreSQL 领取并发脚本，确认仅一个成功。
6. 使用真实管理员登录，在 390px 视口验证五栏导航、通话结果校验、离线补交和公海领取。
7. 构建 ARM64 镜像并切换公网流量；保留上一版镜像与数据库快照用于回滚。
