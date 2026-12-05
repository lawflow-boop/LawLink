# LawLink 绿联 NAS 本地部署与企业档案库设计

> 状态：已与用户确认
>
> 基线：LawLink v2.0.1 / `4736aa100515bb15f47443cdb6b0ae65745e5fff`
>
> 关联设计：`docs/plans/2026-12-02-client-crm-mobile-pool-design.md`

## 1. 目标

本设计解决两件事：

1. 将 LawLink 的业务数据库、案件材料、录音、客户档案和证据文件迁入律所本地绿联 NAS。
2. 建立可批量导入、快速检索并与客户/销售机会联动的本地企业档案库。

腾讯云服务器继续保留，但只承担加密访问入口，不保存业务数据。

## 2. 已确认的部署决策

- NAS：绿联 DH4300 Plus。
- CPU：RK3588C，ARM64，8 核。
- 内存：8GB。
- 系统：UGOS Pro 1.21.1.0016。
- Docker：官方支持 Docker Container 与 Compose Project。
- 存储：单块 8TB WD 硬盘，当前为 Basic 存储池，实际可用约 7.28TB。
- 当前已用空间约 74.63GB。
- 腾讯云空间约 70GB。
- 腾讯云仅作为 HTTPS/WireGuard 加密中转，不存案件数据库、录音、证据或附件。
- LawLink 应用、PostgreSQL、附件、导入文件和录音全部放在 NAS。
- 用户明确决定当前阶段不建设备份；本项目不包含异地备份、RAID 或第二份数据副本。

## 3. 非目标

当前范围不包含：

- RAID、第二块硬盘、异地备份、云备份或外部备份盘。
- 在腾讯云保存数据库、附件、录音、企业档案或导入文件。
- 原生 App 或微信小程序。
- 自动爬取爱企查网页。
- 企业档案的公网共享或对外销售。
- 实体关系图谱、股权穿透、司法风险自动分析。
- 将爱企查数据与元典批量同步。

## 4. 网络拓扑

```text
员工手机/电脑
    │
    │ https://lawlink.hlhlawyer.cn
    ▼
腾讯云固定公网入口
├── TCP 80 → HTTP-01 证书验证 → NAS
└── TCP 443 → 原样转发的 TLS 流量 → NAS
             │
             │ WireGuard
             ▼
绿联 NAS
├── Caddy/Nginx HTTPS：NAS 端终止 TLS
├── LawLink：127.0.0.1:3000
├── PostgreSQL：Docker 内部网络
├── 案件附件与录音目录
└── 企业档案导入目录
```

关键约束：

- NAS 主动向腾讯云建立 WireGuard 连接，不向公网开放 NAS 管理端口。
- 腾讯云 443 使用 TCP stream 透传，不终止 LawLink 的 TLS。
- HTTPS 证书由 NAS 持有，腾讯云不能读取 HTTP 正文。
- PostgreSQL 仅在 Docker 内部网络可达，不发布宿主机端口。
- LawLink 应用端口只绑定 NAS 回环地址。
- 办公室内部可通过 ENS/局域网 DNS 直接把域名解析到 NAS，减少绕行腾讯云。

## 5. NAS 组件

使用 UGOS Docker Project 部署：

- LawLink 应用镜像。
- PostgreSQL 16。
- Caddy 或等价反向代理。
- WireGuard 客户端。

ARM64 构建策略：

- NAS 上不直接承担完整生产构建，避免 8GB 内存下构建失败。
- 使用 GitHub Actions、现有腾讯云构建机或本地 x86 机器通过 Docker Buildx 生成 `linux/arm64` 镜像。
- 镜像必须固定版本标签或 digest，不使用 `latest`。
- NAS 只拉取并运行已测试镜像。

## 6. NAS 目录结构

```text
/volume1/docker/lawlink/
├── compose.yaml
├── env/
│   └── lawlink.env
├── postgres/
├── storage/
│   ├── case-files/
│   ├── recordings/
│   ├── evidence/
│   ├── documents/
│   └── archive/
├── imports/
│   └── enterprise-aiqicha/
├── snapshots/
└── logs/
```

所有重要目录使用 NAS 绝对路径 bind mount，不使用无法直接看到的匿名 Docker volume。

## 7. 文件与数据库

### 7.1 PostgreSQL

- PostgreSQL 16 Alpine ARM64 镜像。
- 数据和日志目录绑定到 `/volume1/docker/lawlink/postgres/`。
- 只允许 LawLink 容器访问。
- 数据库连接密码随机生成，保存在受限制的 `.env`。

### 7.2 附件与录音

- 所有业务文件通过 LawLink StorageProvider 写入 NAS。
- 新附件继续使用 AES-256-GCM 文件加密。
- 录音作为大型附件单独存放，并按案件/客户作用域组织。
- 数据库只保存相对路径、大小、哈希和加密参数。

### 7.3 快照

在单盘条件下启用 Btrfs 快照：

- 每日快照。
- 保留 30 天。
- 快照仅用于误删或错误修改的短期恢复。
- 设计文档明确说明：快照与主数据在同一块硬盘，不防硬盘损坏。

## 8. 安全边界

- 腾讯云只运行 WireGuard、TCP stream 转发和最小化运维组件。
- 腾讯云日志不得记录请求 body。
- 腾讯云不挂载 NAS 文件目录。
- NAS 管理界面只允许局域网或管理员 WireGuard 地址访问。
- SSH 只允许管理员固定来源地址。
- `.env` 权限限制为应用运行用户和管理员。
- 外部 AI、元典和 OCR 调用继续遵守 LawLink 现有外部调用台账；敏感案件应由制度决定是否调用。
- 用户已接受“无备份”风险；系统界面和部署文档必须明确显示单盘风险，不能表述为高可用或已备份。

## 9. 企业档案库定位

企业档案库独立于正式客户：

- `EnterpriseArchive`：企业工商主体主档。
- `Client`：正式客户。
- `SalesLead`：一次销售机会。

关系：

```text
EnterpriseArchive 1 ── N SalesLead
EnterpriseArchive 1 ── N Client
Client 1 ── N SalesLead
```

企业档案可以长期存在，即使尚未成为客户。

## 10. 爱企查导出结构

样本文件：

- 工作表：`公司查询导出数据`。
- 第 1–2 行为合并标题。
- 第 3 行为表头。
- 27 列。
- 样本共 9,119 条企业。
- 企业名称与统一社会信用代码在样本中均唯一。
- USCC 全部为 18 位且格式有效。

后续导出使用同一结构。

## 11. 字段映射

| 爱企查字段 | 企业档案字段 |
|---|---|
| 企业名称 | `name` / `normalizedName` |
| 经营状态 | `registrationStatus` |
| 法定代表人 | `legalRepresentative` |
| 注册资本 | 原始文本 + 金额 + 币种 + 单位 |
| 实缴资本 | 原始文本 + 金额 + 币种 + 单位 |
| 成立日期 | `establishedAt` |
| 核准日期 | `approvedAt` |
| 营业期限 | `businessTermRaw` |
| 所属省份 | `province` |
| 所属城市 | `city` |
| 所属区县 | `district` |
| 电话 | 主电话 |
| 更多电话 | 多条企业电话 |
| 邮箱 | 主邮箱 |
| 更多邮箱 | 多条企业邮箱 |
| 统一社会信用代码 | 密文 + 域分离盲索引 + 末四位 |
| 纳税人识别号 | `EnterpriseIdentifier(TAXPAYER_ID)` |
| 工商注册号 | `EnterpriseIdentifier(REGISTRATION_NUMBER)` |
| 组织机构代码 | `EnterpriseIdentifier(ORGANIZATION_CODE)` |
| 参保人数 | `insuredCount` |
| 企业类型 | `enterpriseType` |
| 所属行业 | `industry` |
| 曾用名 | `EnterpriseFormerName` 多条记录 |
| 注册地址 | `registeredAddress` |
| 最新年报地址 | `annualReportAddress` |
| 网址 | `website` |
| 经营范围 | `businessScope` |

## 12. 数据清洗规则

- `-`、`--`、`---`、`暂无`、`无`、单独 `/` 视为空。
- 日期统一解析为 `YYYY-MM-DD`。
- 注册资本、实缴资本支持 `万(元)`、`万(美元)` 等格式。
- 电话和邮箱按英文逗号、中文逗号、分号、顿号、竖线拆分。
- 电话标准化去除空格、横线、括号和国家码。
- 邮箱统一小写。
- 企业名称统一全角半角，保留原始名称。
- 曾用名按分隔符拆成多条。
- 同一企业内重复电话、邮箱、曾用名去重。
- 全部原始字段在导入日志中保留校验结果，不因解析失败丢弃整家企业。

## 13. 唯一性与更新

- 有统一社会信用代码：以 `ENTERPRISE_USCC` 域分离 HMAC 盲索引为唯一键新增或更新。
- 数据库不保存 USCC 或企业编号明文，应用层仅在授权场景解密展示。
- 同一文件重复导入：依据文件 SHA-256 和行数据哈希保持幂等。
- 信用代码盲索引相同但名称变化：更新企业当前名称，将旧名称写入曾用名历史。
- 信用代码盲索引不同但名称相同：保留为不同企业，必须由管理员在预览中标记冲突。
- 纳税人识别号、注册号、组织机构代码建立独立精确索引。
- 所有盲索引统一为 HMAC-SHA256 的 64 位小写 hex，并由数据库 CHECK 约束验证。
- 所有 `last4` 统一从规范化值的 ASCII 字母数字序列取末 4 位；不足 4 位时拒绝写入，禁止补位。

## 14. 企业档案数据模型

### EnterpriseArchive

- 企业基本信息与工商字段。
- `normalizedName`、`legalRepresentative` 模糊检索。
- `unifiedSocialCreditCodeEncrypted` 保存 AES-256-GCM 密文。
- `unifiedSocialCreditCodeBlind` 保存 `ENTERPRISE_USCC` 域分离 HMAC-SHA256 盲索引并唯一。
- `unifiedSocialCreditCodeLast4` 仅用于授权界面的末四位识别。
- `sourceType` 必填，由导入或录入入口显式传入。
- `sourceBatchId` 命名关联来源批次，来源批次删除使用 `RESTRICT`，并建立索引。
- `sourceFileSha256`、`sourceRowNumber`。
- `firstImportedAt`、`lastImportedAt`、`updatedAt`。
- `establishedAt`、`approvedAt` 使用 PostgreSQL `DATE`。
- `notes` 保存管理员备注。
- 注册资本金额、实缴资本金额和参保人数由数据库 CHECK 约束保证非负。
- `deletedAt` 软删除字段；数据库 trigger 禁止硬删除。

### EnterprisePhone

- `encryptedValue`
- `blindIndex`
- `last4`
- `kind`：主电话/其他。
- `sourceIndex`。
- `verifiedAt`。

电话完整号码加密保存；盲索引只用于精确检索。
每家企业最多一个 `PRIMARY` 电话，迁移使用 partial unique index 约束。
人工维护的主电话优先；相同 `(enterpriseId, blindIndex)` 合并，不自动把首个导入值提升为主电话。

### EnterpriseEmail

- 加密值和盲索引。
- `last4` 用于授权界面的安全识别。
- 规范化邮箱用于同一企业去重。
- 主邮箱/其他邮箱类型。

每家企业最多一个 `PRIMARY` 邮箱，迁移使用 partial unique index 约束。
人工维护的主邮箱优先；source-managed 主邮箱变更时先删除或降级旧 primary，再写入新 primary。

### EnterpriseFormerName

- 原名称、规范化名称。
- 来源批次命名关联，使用 `RESTRICT` 并建立索引。
- 曾用名历史。

### EnterpriseIdentifier

- 类型：`TAXPAYER_ID`、`REGISTRATION_NUMBER`、`ORGANIZATION_CODE`、`OTHER`。
- `USCC` 不进入该子表，避免与主档信用代码形成第二套唯一规则。
- `OTHER` 必须有 `label` 子类型，数据库 CHECK 禁止空标签。
- `encryptedValue` 保存 AES-256-GCM 密文。
- `blindIndex` 保存域分离 HMAC-SHA256 盲索引并唯一。
- `last4` 仅用于授权界面的末四位识别。
- 盲索引域包含编号类型；`OTHER` 还包含规范化后的 `label`，避免不同自定义编号命名空间误判为同一编号。
- 不保存 `rawValue` 或 `normalizedValue` 明文。
- 来源批次命名关联，使用 `RESTRICT` 并建立索引。

### EnterpriseImportBatch

- 文件名、SHA-256、操作人。
- 总行数、新增、更新、跳过、失败。
- 开始与完成时间。
- 错误摘要。
- 原始文件相对路径。
- 被档案、曾用名或编号引用时禁止删除；操作人同样使用 `RESTRICT`。

### 删除与清理边界

- 日常业务只能设置 `EnterpriseArchive.deletedAt` 软删除。
- PostgreSQL row trigger 拒绝 `DELETE`，子表外键使用 `RESTRICT`。
- `TRUNCATE` 不触发行级 `DELETE` trigger，严禁在共享或生产数据库执行。
- DBA 强制清理不属于自动业务功能，必须先完成一致性备份、取得审批，并使用独立、可审计脚本。
- 系统不提供自动 purge；界面、部署说明和运维文档不得宣称存在自动清理能力。

### 迁移应用边界

- 当前 Task 4 实现环境未连接共享/正式数据库，无法远程确认状态，因此两份迁移均按尚未应用处理。
- 部署前必须查询 `_prisma_migrations`，确认同名迁移不存在或 checksum 与当前文件一致。
- 一旦迁移已应用，禁止原地修改该文件或 checksum；需要变更时新增后续迁移。
- 迁移使用 session 级 `lock_timeout`，不显式 `BEGIN/COMMIT`，不得假定整文件失败后必然原子回滚。
- 成功路径在迁移末尾执行 `RESET lock_timeout`，绝不泄漏到后续迁移；失败路径依赖连接关闭，设置只在当前 migration session 生效。
- 核心迁移首先安装 `pg_trgm`，其余 DDL 失败时仍保留该可信扩展。
- `CREATE EXTENSION` 需要迁移角色具备数据库 CREATE 权限；权限不足时由 DBA 审批后预安装扩展，不授予迁移角色超级用户。
- 后续 DDL 失败后的恢复顺序：
  1. 查询 `_prisma_migrations` 和 catalog，确认实际已创建对象。
  2. 按明确名称逐项检查 enum、table、index、constraint、trigger、extension。
  3. 必要时形成精确清理清单并完成备份、审批和人工执行。
  4. 确认部分对象已清理后，可使用 `prisma migrate resolve --rolled-back <migration_name>` 标记失败迁移。
  5. 严禁宽范围 `DROP`、`DROP SCHEMA` 或 `TRUNCATE`，不得实现自动清理脚本。

## 15. 搜索设计

### 精确检索

- USCC 盲索引。
- 纳税人识别号盲索引。
- 工商注册号盲索引。
- 组织机构代码盲索引。
- `OTHER` 自定义编号仅在指定 `label` 时按该命名空间盲索引检索。
- 电话盲索引。
- 邮箱盲索引。

### 模糊检索

- 企业当前名称。
- 曾用名。
- 法定代表人。

PostgreSQL 启用 `pg_trgm`，建立 GIN 索引：

- `EnterpriseArchive.normalizedName`
- `EnterpriseArchive.legalRepresentative`
- `EnterpriseFormerName.normalizedName`

### 排序

1. USCC 完全匹配。
2. 其他编号完全匹配。
3. 电话/邮箱完全匹配。
4. 当前名称完全匹配。
5. 曾用名完全匹配。
6. 名称前缀匹配。
7. 名称相似度。
8. 法人姓名匹配。

搜索词至少两个字符；纯电话、USCC 和编号输入按精确条件处理。

三字及以上名称/曾用名查询使用等值、前缀/包含 `ILIKE` 与 pg_trgm `%`
候选分支，每个分支独立限 50；曾用名在分支限流前按企业收敛，避免多曾用名
挤占候选名额。名称前缀为固定 700 分，同层排序统一
`updatedAt DESC, id ASC`。法人候选使用同一事务内 0.22 的 `%` 候选，
在 builder 内显式保留 `similarity >= 0.35` 后才计
`400 × similarity`，不再依赖第二个 GUC 或额外数据库往返。

两字查询保留 exact/prefix/contains 的业务可用性，作为明确的受限扫描
fallback：不宣称 `ILIKE '%xx%'` 有可靠的 pg_trgm 索引，事务内设置
`statement_timeout = 2000ms`（每条 SQL），并使用 Prisma interactive
transaction `timeout = 2500ms`（整个名称+法人 fallback 事务）；二者不是
单一总超时。各分支仍独立限 50。当前 9,119 条本地样本可按此口径使用；
大库必须改用 `pg_bigm` 或专用 bigram/生成列索引。
pg_trgm 对两字字符串的 similarity 为 0，因此两字 fallback 使用显式权重：
名称/曾用名 contains 为 500；法人 exact/prefix/contains 分别为
400/300/200。该权重只适用于受限 fallback，不改变三字以上 trigram 与
法人 0.35 契约。

多分支 `ORDER BY/LIMIT` SELECT 在 `UNION ALL` 前必须逐分支加括号。
PostgreSQL 自然计划验证必须使用专用测试库，执行 `VACUUM (ANALYZE)`（刷新
GIN fastupdate pending list）与
`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)`，同时断言具体 GIN 索引名及
不存在 `Seq Scan`/`Parallel Seq Scan`。2026-12-03 已在临时本地
PostgreSQL 18 ICU zh-CN 库实际跑通 Task9 PG 套件 15/15；CI 的 PostgreSQL
16 验证仍待执行，不能以本地 PG18 结果代替。未配置专用测试 URL 时只能记为
skipped，不得写成通过。当前自然计划语料实际插入 15,000 条企业主档和
5,000 条曾用名；大型语料创建/清理及 `afterAll` 超时为 120 秒，EXPLAIN
用例超时为 180 秒。

## 16. 权限

新增权限：

- `enterprise.read`
- `enterprise.write`
- `enterprise.import`
- `enterprise.export`
- `enterprise.sensitive.reveal`

客户顾问：

- 可搜索企业。
- 可查看脱敏后的经营信息。
- 可建立销售机会。
- 完整电话、邮箱和法人联系方式按需查看并审计。
- 不可批量导出。

合伙人/管理员：

- 可查看完整档案。
- 可管理导入。
- 可关联已有客户。
- 可批量导出由系统管理员或单独授权。

## 17. 界面

### `/enterprise`

- 搜索框。
- 精确/模糊结果。
- 地区、行业、状态筛选。
- 手机卡片和桌面表格。
- “关联客户”和“建立销售机会”。

### `/enterprise/[id]`

- 企业名称与登记状态。
- 核心工商信息。
- 多电话、多邮箱。
- 曾用名和备用编号。
- 注册地址、年报地址、网址。
- 经营范围。
- 关联客户和销售机会。

### `/admin/enterprise-import`

- 上传爱企查 xlsx。
- 固定模板校验。
- 预检结果。
- 错误与冲突报告。
- 确认写入。
- 历史导入批次。

## 18. 与现有客户/销售的整合

创建客户时：

- 从企业档案带入名称、USCC、法人、地址和行业。
- USCC 继续进入现有加密/盲索引客户身份逻辑。
- 不覆写已有客户证件信息，必须由用户确认。

建立销售机会时：

- 自动关联 `enterpriseArchiveId`。
- 复用企业脱敏联系方式。
- 企业尚未建档时，仍使用原客户流程。

## 19. 迁移与切换

1. 从腾讯云备份当前数据库、附件和 `.env`。
2. 在 NAS 建立运行目录和受限权限。
3. 部署 PostgreSQL，恢复数据。
4. 部署 LawLink ARM64 镜像。
5. 本地 HTTPS 直连验证。
6. 建立 WireGuard。
7. 腾讯云配置 80/443 TCP stream。
8. 切换 DNS 或反向代理。
9. 验证外网、内网、手机 PWA、文件上传下载。
10. 保留腾讯云旧容器 7–14 天作为回退，不在切换当天删除。

## 20. 测试与验收

- Docker Project 在 DH4300 Plus 启动。
- 应用和 PostgreSQL 均为 ARM64。
- PostgreSQL 不向宿主机网络暴露。
- 手机通过腾讯云域名访问。
- NAS 本地网络直连速度正常。
- 附件、录音和证据上传下载正常。
- 重启 NAS 后容器自动恢复。
- 企业导入 9,119 行样本成功。
- 重复导入不增加重复企业。
- USCC、名称、法人、电话检索正确。
- 客户顾问无法批量导出或查看完整电话。
- 企业档案、客户、销售机会关联正确。

## 21. 已知风险

- 当前只有单块 8TB 硬盘且不做备份；任何硬盘故障都会造成全部数据丢失。
- 8GB RAM 不适合在 NAS 上执行大型构建或本地 AI 模型。
- 腾讯云与 NAS 办公网络中断时，远程访问不可用。
- 国内宽带上行速度会限制外网附件上传/下载。
- ARM64 镜像需要独立构建和验证。
- 爱企查数据只能按授权范围内部使用，不得对外再分发。

**Design status:** Confirmed.
