# LawLink 3.0.0-rc.1 安装与升级指南

本指南对应 3.0.0-rc.1 候选源码。安装包应当包含 package-lock.json 和 prisma/migrations，且 package.json 中的应用版本为 3.0.0-rc.1。建议使用 Node.js 22 的最新补丁版和 PostgreSQL 16。在隔离环境跑通之前，不要把命令指向现有业务库。

## 一、从 2.0.1 升级前，先处理三件事

1. **保留旧环节资料。** 第 20261226000001 号迁移删除 MatterStage、StageTemplate、MatterStageStatus 和 Task、Document 上的 stageId。请先按案件和程序导出环节名称、顺序、状态、起止时间及对应的任务和文件清单。旧版在线起草、审查、证据要点和类案检索等入口也已移除，所需历史成果应先另存。原有任务、文件记录与环节关联是不同的数据。
2. **做好能恢复的备份。** 暂停所有实例和后台写入，按旧版指南备份数据库与附件。对象存储另做快照。妥善保管原加密密钥、配置和备份口令。在空库和空目录恢复一次，抽查加密附件能否打开。保留原程序版本，演练失败不要切换。
3. **确定谁负责核对。** 留存旧权限组、管理员、团队负责人、特殊用章用途、在途审批和自定义期限规则清单。选一件多程序案件、一张在途申请和一份已归档卷宗作对照。升级期间保持停写，确认无误再恢复办理。

## 二、在副本上验证旧库升级

以下操作从已解压的 3.0 源码根目录执行。请为新代码安装独立依赖，使用旧库及附件的隔离副本。核实连接地址、数据库名称和附件目录，试验时关闭定时任务和外部通知。不要在旧库执行全新安装用的 db seed，也不要重置旧库。

```bash
npm ci
npm run prisma:generate
npx prisma migrate status
```

应核对到旧版三份已成功迁移的记录，分别为 0_init、20260921000004_archive_borrow 和 20260921000005_restore_db_guards。存在待执行迁移时 status 可能返回非零；如发现失败、缺失或分叉，应先查清原因。1.3.x 及更早版本请先在对应版本完成[历史升级步骤](RELEASE-GUIDE-v1.3.md)，不要在 3.0 源码中直接套用旧指令。

完成备份和环节资料留存后，方可继续。在标准 2.0.1 库上新增 11 份迁移，完成后共 14 份。

```bash
npx prisma migrate deploy
npx prisma migrate status
npx tsx scripts/migrate-approval-routes.ts --dry-run
npx tsx scripts/upgrade-deadline-rules.ts
```

后两条命令只预览。核对全部默认审批人、事项、章种、兜底人员与期限规则。旧版“非案件”不能直接等同“非团队”。特殊用章用途等无法等价转换时，按提示在后台人工配置，不能把部分人员权限直接扩大。已经有审批路由时，脚本不追加、不覆盖，停用的记录也保留。历史在途单核对完成前不要停用原权限组。

仅在预览结果正确且决定采用相应方案时，分别执行对应命令。升级脚本与应用必须使用同一个目标库。

```bash
npx tsx scripts/migrate-approval-routes.ts --apply
npx tsx scripts/upgrade-deadline-rules.ts --apply
```

期限脚本匹配内置代码、期限单位、期间、类别及起算标签，仅在起算键与顺延字段均为空时补齐映射。新增的缺失规则默认停用，须在后台逐条核验。未匹配项请人工复核，已有期限不会重算。管理人员应检查新年度节假日及调休数据。没有可用审批人或提醒通道时，不要把“配置完成”等同于实际可用。

## 三、全新安装

在新目录准备 .env，配置专用空库、访问地址、认证密钥、32 字节存储加密密钥、独立附件目录，以及初始管理员邮箱和独立强密码。不得复用示例凭据。源代码安装使用以下命令。

```bash
npm ci
npm run prisma:generate
npx prisma migrate deploy
npx prisma db seed
npm run build
npm run start
```

全新安装只创建基础配置及管理员，不写入演示案件。初始七类审批默认路由可能回落至律所主任或超级管理员。请先配置实际审批人。禁止报销自审，单人部署要在启用报销前安排可处理他人报销的独立人员。

### 使用仓库 Compose 文件时

默认编排面向本机试用。请使用支持从环境变量读取 secret 的 Docker Compose。生产环境请先限制数据库和应用端口，配置 HTTPS、反向代理和独立备份。核实容器名、端口、数据库卷与附件卷归属，避免与其他实例重名。不要在另一份正在运行的 LawLink 旁直接启动默认编排。

**全新安装。** 复制 .env.example 为 .env，修改数据库密码、认证密钥、存储加密密钥和访问地址。设置 SEED_ADMIN_EMAIL 和 SEED_ADMIN_PASSWORD，按需修改 SEED_ADMIN_NAME。初始密码至少 8 位，最多 72 字节。包含 $ 或 # 时，用单引号包裹。核对当前终端没有同名环境变量覆盖文件设置。在解压后的源码根目录依次执行。

```bash
docker compose up -d db
docker compose --profile full build app
docker compose run --rm app npx prisma migrate deploy
docker compose run --rm init
docker compose --profile full up -d app
```

每一步成功后再继续。init 只在显式调用时运行，与应用共用镜像和附件卷，无需挂载源码。初始密码只交给一次性容器。首次登录确认后，请从 .env 移除 SEED_ADMIN_PASSWORD，妥善保存其他密钥。重复初始化不能重置密码或增设管理员。遇到中途失败，应先核对日志和库内记录，避免把部分写入当作安装成功。

**从旧库升级。** 先按前两节做备份、保留旧环节资料并核对隔离副本。保持原存储加密密钥，重建 app 镜像。不要执行 init 或 db seed。第二节的迁移与转换命令可加上 `docker compose run --rm app` 前缀在镜像中执行。以下两个命令仅供迁移完成后预览。

```bash
docker compose run --rm app npx tsx scripts/migrate-approval-routes.ts --dry-run
docker compose run --rm app npx tsx scripts/upgrade-deadline-rules.ts
```

## 四、切换与回退

- 管理员核对用户状态、团队成员、可见范围、七类审批、冲突复核人、财务岗位、归档制度和制度原文。律师核对旧案件、客户曾用名、未办节点及当事人。财务核对余额、实收、发票、分配、报销和冲销。
- 用普通律师、团队负责人、独立律师和财务账号实际登录。复核一份在途旧单，提交一份新单，验证受限案件、加密附件、归档 ZIP、借阅归还及外部提醒。完成后再按同样步骤安排正式切换。
- 任一关键数据、权限或附件不一致，立即保持停写。恢复升级前同一时间点的数据库、附件、配置和密钥，启动原版本复验。若新系统已有新增业务，先保存增量并制定核对方案，不得直接覆盖。
