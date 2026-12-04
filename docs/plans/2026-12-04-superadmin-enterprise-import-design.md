# 超级管理员企业档案导入入口设计

## 目标

在企业档案页为企业档案管理员提供明确的“导入爱企查数据”入口，同时把企业档案导入能力从普通业务权限中剥离，确保只有系统角色为 `SUPER_ADMIN` 的账号可以：

- 在企业档案页看见导入入口。
- 打开 `/admin/enterprise-import`。
- 调用企业导入预检、执行、批次历史和批次状态查询。

普通企业档案检索权限保持不变。

## 现有问题

企业导入目前使用 `enterprise.import`：

- 合伙人的企业权限模板包含该权限。
- 自定义角色可以从权限目录配置该权限。
- 导入页、导航、预检、执行、轮询和历史查询共用该权限。

因此只隐藏入口不能实现“仅超级管理员”，必须同时在页面和服务端收口。

## 方案比较

### 方案一：系统角色独占，推荐

删除可配置的 `enterprise.import`，统一通过 `requireSystemAdmin()` 和
`systemRole === "SUPER_ADMIN"` 判断。旧数据库里遗留的权限字符串不会被
`PERMISSIONS` 认作有效授权，因此无需破坏性数据迁移。

优点：

- 权限语义清晰：导入是系统级管理能力，不是普通岗位权限。
- UI 和服务端使用同一身份来源。
- 旧授权自动失效，避免逐条清理角色记录。

### 方案二：保留权限，仅隐藏导航

实现较省事，但拥有旧权限或伪造 Server Action 调用的账号仍可能导入，不满足安全目标。

### 方案三：新增数据库级功能开关

适合多租户 SaaS，但本项目是单律所自部署实例，没有多租户需求，属于过度设计。

## 选定架构

### 身份边界

- 唯一准入条件：`session.user.systemRole === "SUPER_ADMIN"`。
- `enterprise.read` 继续控制企业档案检索。
- 合伙人、业务管理权、自定义角色均不能获得企业导入能力。
- `enterprise.import` 从 `PERMISSIONS` 和合伙人模板中删除。

### 统一守卫

在 `src/server/enterprise/access.ts` 新增
`requireEnterpriseImportAdmin()`，内部调用现有 `requireSystemAdmin()`，并再次
校验 `isSystemAdmin()`，实现 fail-closed。

以下服务统一使用该守卫：

- `previewEnterpriseImportAction`
- `applyEnterpriseImportAction`
- `pollEnterpriseImportBatchAction` 所依赖的状态查询
- `listEnterpriseImportBatches`
- `getEnterpriseImportBatchStatus`

导入页读取并校验会话后，把同一会话注入批次服务，避免一次页面渲染重复查询会话。

### 旧角色兼容

数据库可能保留已下线的 `enterprise.import` 授权字符串。角色列表读取时统一通过
`validGrants()` 过滤当前权限目录之外的记录，因此：

- 旧角色不会显示“未知权限”。
- 编辑表单不会提交已下线权限。
- 下次保存该角色时，旧权限行被正常替换并清理。
- 不执行破坏性数据库迁移。

### UI 入口

- 企业档案页 Server Component 读取当前系统角色。
- 仅超级管理员在 `PageHeader.actions` 看到“导入爱企查数据”。
- 按钮链接 `/admin/enterprise-import`。
- 管理后台导航“企业档案导入”改为 `adminOnly`。
- 管理首页“系统接入”仅向超级管理员展示导入卡片。
- 非超级管理员直达导入页时重定向 `/admin`；不能进入管理后台的账号由管理壳层重定向个人设置。

## 数据流

1. 用户打开 `/enterprise`。
2. 页面按 `enterprise.read` 完成业务鉴权。
3. 页面读取 `systemRole`，仅超级管理员渲染导入按钮。
4. 点击后进入 `/admin/enterprise-import`。
5. 导入页再次校验 `SUPER_ADMIN`。
6. 任意导入 Server Action 独立调用统一守卫，不依赖按钮是否隐藏。

## 错误处理

- 服务端非超级管理员：抛出 `ActionError("仅系统超级管理员可导入企业档案")`。
- 导入页非超级管理员：重定向 `/admin`。
- 未登录：由现有会话逻辑重定向 `/login`。
- 企业检索无权限：保持现有 `forbidden()` 和 403 页面。

## 测试策略

- 企业档案组件：超级管理员显示入口；其他角色不显示。
- 企业档案页面：将 `SUPER_ADMIN` 判断传入客户端组件。
- 导入页：仅 `SUPER_ADMIN` 加载批次历史。
- 导航：导入项仅超级管理员可见。
- Server Actions：非管理员和持有旧 `enterprise.import` 的自定义角色均被拒绝。
- 批次服务：统一守卫在任何数据库读取前执行。
- 权限目录：`enterprise.import` 不再是可配置权限。

## GitHub 调研结论

检索到 ZenStack、Open Mercato、nellavio 等 Next.js RBAC 方案。它们适合重建数据访问层或全新多租户系统；本功能只需要在现有 NextAuth 会话上收口一个系统级入口，引入新授权框架会扩大改动面和迁移风险，因此不新增依赖。

## 非目标

- 不改变普通企业档案检索权限。
- 不修改爱企查 XLSX 解析、导入事务和存储格式。
- 不删除数据库中的历史角色授权记录。
- 不执行生产部署或数据库迁移。
