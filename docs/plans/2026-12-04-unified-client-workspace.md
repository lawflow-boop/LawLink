# 统一客户工作区实施计划

> **For implementer:** Use TDD throughout. Write failing test first. Watch it fail. Then implement.

**Goal:** 将桌面导航中的“客户”和“客户经营”合并为一个“客户”入口，在不合并底层数据的前提下统一访问客户档案、今日行动、销售机会、公海和经营分析。

**Architecture:** 保留 `Client` 客户主档与 `SalesLead` 销售机会两层模型。使用权限感知的共享客户工作区导航连接 `/clients` 与 `/crm/*`；销售机会页面统一改称“销售机会”；客户详情增加权限隔离的“销售机会与跟进”标签。

**Tech Stack:** Next.js 16、React 19、TypeScript、Prisma、Vitest、Tailwind CSS、Lucide

---

## Task 1: 合并桌面主导航入口

**Files:**
- Modify: `src/components/layout/nav-config.ts`
- Modify: `src/components/layout/sidebar.tsx`
- Test: `src/tests/app/client-workspace-navigation.test.tsx`

**Step 1: Write the failing test**

- 断言 `primaryNav` 只有一个“客户”入口，不再包含独立的“客户经营”导航。
- 断言同时具备客户和 CRM 权限的用户进入 `/clients`。
- 断言只有 CRM 权限的客户顾问也看到“客户”入口，但地址为 `/crm`。
- 断言 `/clients/*` 与 `/crm/*` 都把主入口标记为当前工作区。

**Step 2: Run test — confirm it fails**

Command:

```powershell
npx vitest run src/tests/app/client-workspace-navigation.test.tsx
```

Expected: FAIL because the CRM navigation item still exists and no customer
workspace resolver exists.

**Step 3: Write minimal implementation**

- 从 `primaryNav` 删除独立“客户经营”项。
- 在 `nav-config.ts` 增加纯函数：
  - `canSeeCustomerWorkspace(user)`
  - `customerWorkspaceHome(user)`
- 在 `sidebar.tsx` 解析“客户”入口地址：优先 `/clients`，否则 `/crm`。
- 在 `/clients/*` 与 `/crm/*` 上保持“客户”主导航 active。

**Step 4: Run test — confirm it passes**

Command:

```powershell
npx vitest run src/tests/app/client-workspace-navigation.test.tsx
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add src/components/layout/nav-config.ts src/components/layout/sidebar.tsx src/tests/app/client-workspace-navigation.test.tsx
git commit -m "feat: unify customer workspace navigation"
```

---

## Task 2: 增加共享客户工作区标签

**Files:**
- Create: `src/components/layout/customer-workspace-nav.tsx`
- Create: `src/app/(app)/clients/layout.tsx`
- Modify: `src/app/(app)/crm/layout.tsx`
- Test: `src/tests/app/customer-workspace-nav.test.tsx`

**Step 1: Write the failing test**

- 有 `clients.read` 时显示“客户档案”。
- 有 `crm.read` 时显示“今日行动”“销售机会”“公海”。
- 有 `crm.analytics` 时显示“经营分析”。
- 当前路径高亮正确，标签链接使用 `scroll={false}` 语义。
- 每个入口最小触控高度为 44px，并提供 `aria-current="page"`。

**Step 2: Run test — confirm it fails**

Command:

```powershell
npx vitest run src/tests/app/customer-workspace-nav.test.tsx
```

Expected: FAIL because the shared navigation component does not exist.

**Step 3: Write minimal implementation**

- 新建客户端组件 `CustomerWorkspaceNav`。
- 使用 `useSession()`、`hasCustomPermission()`、`hasCrmPermission()` 过滤入口。
- 导航项：
  - 客户档案 `/clients`
  - 今日行动 `/crm`
  - 销售机会 `/crm/leads`
  - 公海 `/crm/pool`
  - 经营分析 `/crm/analytics`
- 使用横向可滚动、键盘可访问、最小 44px 的标签样式。
- 在客户与 CRM 布局顶部渲染相同导航。

**Step 4: Run test — confirm it passes**

Command:

```powershell
npx vitest run src/tests/app/customer-workspace-nav.test.tsx
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add src/components/layout/customer-workspace-nav.tsx src/app/(app)/clients/layout.tsx src/app/(app)/crm/layout.tsx src/tests/app/customer-workspace-nav.test.tsx
git commit -m "feat: add shared customer workspace tabs"
```

---

## Task 3: 修正销售机会命名

**Files:**
- Modify: `src/app/(app)/crm/leads/page.tsx`
- Modify: `src/app/(app)/crm/page.tsx`
- Modify: `src/components/layout/mobile-bottom-nav.tsx`
- Test: `src/tests/app/crm-mobile-nav.test.tsx`
- Test: `src/tests/app/crm-leads-page.test.tsx`

**Step 1: Write the failing tests**

- CRM 底栏使用“经营 / 机会 / 公海 / 跟进 / 我的”，不再出现第二个“客户”。
- 销售机会列表标题为“销售机会”，空状态也使用“销售机会”。
- CRM 首页预警区使用“预警销售机会”。

**Step 2: Run tests — confirm they fail**

Command:

```powershell
npx vitest run src/tests/app/crm-mobile-nav.test.tsx src/tests/app/crm-leads-page.test.tsx
```

Expected: FAIL because the current labels still use multiple “客户” entries.

**Step 3: Write minimal implementation**

- 更新移动底栏和第二项标签。
- 更新 `/crm/leads` 标题、空状态和链接文案。
- 更新 CRM 首页预警区文案。

**Step 4: Run tests — confirm they pass**

Command:

```powershell
npx vitest run src/tests/app/crm-mobile-nav.test.tsx src/tests/app/crm-leads-page.test.tsx
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add src/app/(app)/crm/leads/page.tsx src/app/(app)/crm/page.tsx src/components/layout/mobile-bottom-nav.tsx src/tests/app/crm-mobile-nav.test.tsx src/tests/app/crm-leads-page.test.tsx
git commit -m "fix: label CRM records as sales opportunities"
```

---

## Task 4: 客户详情增加销售机会与跟进标签

**Files:**
- Create: `src/server/crm/client-summary.ts`
- Create: `src/app/(app)/clients/[id]/_components/client-detail-tabs.tsx`
- Modify: `src/app/(app)/clients/[id]/page.tsx`
- Test: `src/tests/server/crm-client-summary.test.ts`
- Test: `src/tests/app/client-detail-tabs.test.tsx`

**Step 1: Write the failing tests**

- 有 `crm.read` 时显示“销售机会与跟进”标签，无权限时不显示。
- 标签链接保持客户详情路径并使用 `scroll={false}`。
- CRM 摘要查询同时应用 `crm.read` 与销售机会可见范围，不能绕过负责人权限。
- 摘要返回当前销售机会、负责人、阶段、意向、下次跟进和待办跟进。
- 没有可见销售机会时返回安全的空状态，不泄漏其他销售机会。

**Step 2: Run tests — confirm they fail**

Command:

```powershell
npx vitest run src/tests/server/crm-client-summary.test.ts src/tests/app/client-detail-tabs.test.tsx
```

Expected: FAIL because the CRM summary service and customer detail tabs do not exist.

**Step 3: Write minimal implementation**

- `getClientCrmSummary(clientId)` 调用 `requireCrmSession("crm.read")`，
  使用 `salesLeadVisibilityFilter` 限制可见机会。
- 查询当前未关闭销售机会、负责人、阶段、意向、下次跟进和 PENDING 跟进。
- `ClientDetailTabs` 只在 `hasCrmPermission()` 时显示第二个标签。
- 客户详情读取 `tab=sales`，在该标签中展示销售机会摘要和跟进；
  默认 `tab=archive` 保持现有客户档案内容。

**Step 4: Run tests — confirm they pass**

Command:

```powershell
npx vitest run src/tests/server/crm-client-summary.test.ts src/tests/app/client-detail-tabs.test.tsx
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add src/server/crm/client-summary.ts src/app/(app)/clients/[id]/_components/client-detail-tabs.tsx src/app/(app)/clients/[id]/page.tsx src/tests/server/crm-client-summary.test.ts src/tests/app/client-detail-tabs.test.tsx
git commit -m "feat: show CRM follow-ups on client detail"
```

---

## Final Verification

```powershell
$env:STORAGE_ENCRYPTION_KEY=[Convert]::ToBase64String([byte[]]::new(32))
npx vitest run
npx tsc --noEmit
npx eslint .
```

Expected:

- 全部测试通过，环境型跳过项保持不变。
- TypeScript、ESLint 无错误。
- 不在本次任务中部署生产；公网发布需要用户再次明确回复“部署”。

## 实施结果

- 提交 `798e19b`：主导航合并为客户工作区，CRM-only 账号仍可进入 CRM。
- 提交 `8d10254`：增加共享客户工作区标签，按权限显示客户档案、今日行动、
  销售机会、公海和经营分析。
- 提交 `75c1196`：移动底栏和销售机会页统一命名，消除第二个“客户”入口。
- 提交 `5d14599`：客户详情增加“销售机会与跟进”标签和权限隔离摘要。
- 提交 `5810193`：移动 CRM 隐藏重复的桌面工作区标签，保留原五项底部导航。
- 全量 Vitest：179 个测试文件通过、8 个跳过；1659 项测试通过、
  64 项按环境跳过。
- TypeScript、ESLint 通过。
- Next.js 生产构建成功，57 个路由生成完成。
- 本次没有数据库迁移，也没有部署生产；公网仍使用上一版服务。
