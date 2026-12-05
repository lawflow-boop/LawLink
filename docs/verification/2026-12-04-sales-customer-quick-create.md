# 销售快捷建档桌面与手机验收

- 验收时间：2026-12-05（Asia/Shanghai）
- 分支：`feature/client-crm-mobile-pool`
- 验收基线：`7c137cfe47afe337a4cafaa853bf3d60fe1d3c0f`
- 浏览器：GEO browser / ego lite 2.2.1
- 视口：桌面 `1440 × 900`；手机 `390 × 844`（设备像素比 2）
- 每个桌面/手机截图均在该 GEO 进程内重新设置视口；桌面内容宽为
  `1432px`（页面有纵向滚动条）或 `1441px`（无纵向滚动条），手机内容宽
  `391px`。
- 应用：本地生产构建 `http://127.0.0.1:3102`
- 数据库：隔离 PostgreSQL schema `crm_ui_test_944f8aef424796cfa8a5`
- 数据：仅使用带「Task16 合成」标识的企业、客户、销售机会和测试账号

## 权限与 HTTP 结果

| 账号/权限 | 路径 | 结果 |
|---|---|---:|
| 未登录 | `/` | 307 → `/login?callbackUrl=%2F` |
| 未登录 | `/crm/customers/new` | 307 → `/login?callbackUrl=%2Fcrm%2Fcustomers%2Fnew` |
| 内置客户顾问 | `/crm/customers/new` | 200，显示“新增客户” |
| 内置谈案助理 | `/crm/customers/new` | 200，显示“新增客户” |
| CUSTOM `crm.read + crm.write + enterprise.read` | `/crm/customers/new` | 200，企业/个人均可选 |
| CUSTOM `crm.read + crm.write` | `/crm/customers/new` | 200，个人可用，企业明确禁用 |
| CUSTOM `crm.write` only | `/crm/customers/new` | 403，`data-forbidden-boundary="route-group"` |
| CUSTOM `crm.read` only | `/crm/customers/new` | 403，`data-forbidden-boundary="crm-segment"` |

write-only 的父级 403 页面只提供“返回工作台”。实际点击后返回 `/`，未再次进入 CRM 403，也没有“返回销售机会”回路。read-only 的深层 403 同时提供“返回销售机会”和“返回首页”，不渲染新增客户表单。

最终响应状态、Location、边界标记、创建页 Shell 和 JSON SHA-256 已持久化为
[HTTP 矩阵原始证据](./assets/task16-http-matrix.json)。

## 桌面端

1. 销售机会页显示“新增客户”入口；已领取机会的联系人显示销售机会联系人快照 `13600000033`，而不是客户主电话 `13900000003`。
2. 企业搜索已验证企业名称、完整电话、统一社会信用代码和法定代表人四种检索方式。法人搜索在 PostgreSQL `C` locale 下不再依赖中文 trigram 相似度，而由精确/前缀/包含回退分支命中。
3. 服务端可信预览显示企业名称、USCC、法人、登记状态、完整长注册地址、行业和掩码企业电话；联系人姓名、电话保持可编辑。
4. 新建企业客户成功，跳转到新销售机会详情；联系人快照保存为 `+8613800000000;ext=123`，拨号链接包含相同分机号。
5. 已有客户企业显示“已有客户档案，可复用”。
6. 本人跟进企业显示“继续跟进”；提交后返回原销售机会，联系人快照被更新，没有新建第二条机会。
7. 他人跟进企业不可选择，不显示其他销售负责人。
8. 停用客户和多客户档案的候选不可选择；页面提交按钮保留用于触发校验，点击后会显示错误摘要并聚焦，不会调用 Server Action 或写入数据。
9. 公海机会领取前不显示联系人姓名、联系人电话或客户电话，也不生成 `tel:` 链接；页面显示“领取后查看”。

截图：

- [销售机会页](./assets/task16-desktop-leads.png)
- [企业名称搜索](./assets/task16-enterprise-search-name.png)
- [法定代表人搜索](./assets/task16-enterprise-search-legal-rep.png)
- [企业可信预览](./assets/task16-enterprise-preview-desktop.png)
- [新客户与销售机会创建成功](./assets/task16-created-lead-desktop.png)
- [本人已有机会跳转](./assets/task16-own-open-redirect.png)
- [多客户阻断](./assets/task16-multiple-clients-blocked.png)
- [公海联系方式隐藏](./assets/task16-pool-privacy.png)

## 手机端

1. 390px 下单列布局生效，底部固定提交栏位于移动导航上方，内容区为提交栏和安全区预留空间。
2. 焦点进入手机号输入框并将可用视口缩至 560px 后，固定提交栏仍完整可见。
3. 强重复“姓名 + 手机号均匹配”要求选择已有客户，不提供“仍按新客户创建”的绕过路径。
4. 弱重复显示“可能重复”和“仍按新客户创建”；确认后成功创建新客户和销售机会。
5. 长注册地址在手机端可正常折行和纵向滚动，没有水平溢出。
6. 原生日期时间控件可聚焦；自动化环境无法可靠驱动 Chromium 日期分段控件，因此时区换算使用 Task13 的自动化测试验证：`2026-12-10T09:30` 按 Asia/Shanghai 解析为 `2026-12-10T01:30:00.000Z`。

截图：

- [手机个人客户表单](./assets/task16-mobile-personal.png)
- [手机强/弱重复确认](./assets/task16-mobile-strong-duplicate.png)
- [手机弱重复确认后创建成功](./assets/task16-mobile-created-lead.png)
- [手机企业长地址预览](./assets/task16-mobile-enterprise-preview.png)

## 离线

在已加载的个人客户页面将通过 CDP 切为离线后：

- `navigator.onLine === false`
- 页面显示“新增客户需要联网完成”
- 提交按钮为原生禁用状态
- 未生成 `operationId`
- 未调用新增客户 Server Action
- `indexedDB.databases()` 为空，没有客户草稿或待同步记录

截图：

- [手机离线状态](./assets/task16-mobile-offline.png)

## 权限页面截图

- [内置谈案助理 200](./assets/task16-case-consultant-200.png)
- [自定义读写+企业 200](./assets/task16-custom-rw-enterprise-200.png)
- [自定义读写无企业个人可用](./assets/task16-custom-rw-no-enterprise-200.png)
- [write-only route-group 403](./assets/task16-write-only-403-route-group.png)
- [read-only crm-segment 403](./assets/task16-read-only-403-crm-segment.png)
- [未登录目标路由跳转登录](./assets/task16-unauthenticated-login.png)

## 环境隔离与残留

- 使用随机测试 schema，完整应用 11 个迁移，共 99 张表。
- 运行时角色仅拥有测试 schema 写权限，对 `public` 表 DML 权限为 0。
- 为复用 `public` 中的 `pg_trgm` 扩展，测试运行时角色的 `search_path` 固定为 `测试 schema, public`。
- 验收前后 `public` 保持 25 张表，指纹 `bb177720350eb511a7059f8ecc872258` 未变化。
- 浏览器不保存企业检索结果、客户草稿或操作编号到 localStorage/IndexedDB。
- 本次未部署腾讯云，也未修改现有 public 业务数据。

## 剩余风险

- 手机键盘采用视口收缩模拟，而非真实 iOS/Android 软键盘；Task17 仍应在目标安卓设备做一次真机点击与键盘收展检查。
- GEO 自动化不能可靠操作 Chromium 原生 `datetime-local` 日期分段和浏览器密码/通知提示；交付规范已要求此类提示统一选择“否/不允许”。
- 隔离 schema 是本地 PostgreSQL 18，CI 使用 PostgreSQL 16；真实并发和事务矩阵另由 Task15 的 PostgreSQL 测试门禁覆盖。
- 企业法人中文检索新增了精确、前缀和包含回退，PostgreSQL `C` locale
  下可正常工作；大面积数据时 `%keyword%` 回退可能顺序扫描。生产规模上线前
  应按真实企业量压测，并评估表达式索引、规范化检索键或扫描超时。
