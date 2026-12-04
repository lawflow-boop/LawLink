# LawLink CRM 发布验证记录

日期：2026-12-04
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
- NAS 正式部署：
  - 部署前快照：`/volume1/docker/lawlink/backups/pre-crm-deploy-20261204-20261204T004226Z`。
  - 快照已通过 SHA256、`pg_restore --list`、runtime/storage/imports 压缩包完整性校验。
  - 部署后快照：`/volume1/docker/lawlink/backups/post-crm-deploy-20261204-20261204T010033Z`，同样通过完整性与数据库可恢复性校验。
  - 恢复副本完成全部 9 个迁移，回填 dry-run/apply/再次 apply 和有数据隔离库双人并发领取均通过。
  - 新镜像：`lawlink-app:20261204-crm`（linux/arm64、Node 22）。
  - 正式库执行 `prisma migrate deploy` 无待应用迁移，默认公海规则 seed 成功。
  - 公网 `https://lawlink.hlhlawyer.cn/api/ready` 返回 ready，响应源为 `nas-wireguard`。
  - 390px 移动视口已验证五栏导航，每项触达高度 44px，主内容底部留白 96px。
  - 公海页、公海规则页、Manifest、Service Worker 和离线页均通过线上检查。

## 自动化覆盖

- 客户顾问 CRM 权限、本人客户与公海可见性。
- 销售机会创建、来源归一、有效沟通、跟进任务和操作幂等。
- 公海规则、预警、自动回收、安全领取、分配、保护和主动退回。
- 移动底栏、通话结果校验、离线队列和补交 API。
- 公海页不向客户端下发完整手机号，主管可批量分配，断网补交保留关联跟进任务编号。
- 收案关联、转正式案件后关闭销售机会并更新客户合作状态。
- 经营分析指标、历史客户回填计划与默认公海规则 seed。

## 回滚

- 上一版镜像仍保留在本机：`lawlink-app:20261203-focusfix`。
- 部署前完整快照保留在 NAS 备份目录，未删除任何历史版本。
