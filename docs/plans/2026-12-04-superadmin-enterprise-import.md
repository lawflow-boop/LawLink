# 超级管理员企业档案导入入口实施计划

> **For implementer:** Use TDD throughout. Write failing test first. Watch it fail. Then implement.

**Goal:** 仅允许 `SUPER_ADMIN` 看见并调用爱企查企业档案导入能力。

**Architecture:** 删除可配置的 `enterprise.import`，在页面和服务端统一使用系统角色守卫；企业档案检索继续使用 `enterprise.read`。

**Tech Stack:** Next.js 16 App Router、React 19、TypeScript、Vitest、Testing Library、现有 NextAuth 会话。

---

## Task 1: 企业档案页入口

**Files:**
- Modify: `src/tests/app/enterprise-search.test.tsx`
- Modify: `src/tests/app/enterprise-pages.test.tsx`
- Modify: `src/app/(app)/enterprise/_components/enterprise-search.tsx`
- Modify: `src/app/(app)/enterprise/page.tsx`

**Step 1: 写失败测试**

在组件测试中覆盖：

```tsx
it("仅超级管理员显示爱企查导入入口", () => {
  const { rerender } = render(<EnterpriseSearch canImportEnterprise />);
  expect(
    screen.getByRole("link", { name: "导入爱企查数据" }),
  ).toHaveAttribute("href", "/admin/enterprise-import");

  rerender(<EnterpriseSearch canImportEnterprise={false} />);
  expect(
    screen.queryByRole("link", { name: "导入爱企查数据" }),
  ).not.toBeInTheDocument();
});
```

页面测试确认 `EnterprisePage` 将 `isSystemAdmin(session.user)` 传给客户端组件。

**Step 2: 确认 RED**

```powershell
npx vitest run src/tests/app/enterprise-search.test.tsx src/tests/app/enterprise-pages.test.tsx
```

预期：失败，因为组件没有 `canImportEnterprise` 参数和入口。

**Step 3: 最小实现**

- `EnterpriseSearch` 增加 `canImportEnterprise?: boolean`。
- 为真时在 `PageHeader.actions` 渲染链接。
- `EnterprisePage` 保留 `enterprise.read` 判权，并用返回值中的 `systemRole` 判断是否能导入。

**Step 4: 确认 GREEN**

重跑 Step 2 命令。

**Step 5: 提交**

```powershell
git add "src/app/(app)/enterprise/page.tsx" "src/app/(app)/enterprise/_components/enterprise-search.tsx" src/tests/app/enterprise-search.test.tsx src/tests/app/enterprise-pages.test.tsx
git commit -m "feat: add superadmin enterprise import entry"
```

---

## Task 2: 管理后台导航与导入页

**Files:**
- Modify: `src/tests/app/enterprise-import-ui.test.tsx`
- Modify: `src/app/(admin)/admin/enterprise-import/page.tsx`
- Modify: `src/app/(admin)/admin/layout.tsx`
- Modify: `src/app/(admin)/admin/page.tsx`
- Modify: `src/components/layout/admin-shell.tsx`

**Step 1: 写失败测试**

覆盖：

```tsx
it("企业档案导入导航仅系统超级管理员可见", () => {
  expect(
    canSeeAdminNavItem(item, {
      isSystemAdmin: true,
      canUseAdminWorkspace: true,
    }),
  ).toBe(true);
  expect(
    canSeeAdminNavItem(item, {
      isSystemAdmin: false,
      canUseAdminWorkspace: true,
    }),
  ).toBe(false);
});
```

页面测试覆盖：

- `PRINCIPAL_LAWYER` 被重定向。
- 持有旧 `enterprise.import` 的 `CUSTOM` 用户被重定向。
- `SUPER_ADMIN` 能读取最近 20 批历史。

**Step 2: 确认 RED**

```powershell
npx vitest run src/tests/app/enterprise-import-ui.test.tsx
```

**Step 3: 最小实现**

- 导入页改用 `isSystemAdmin(session.user)`。
- 导入导航项设为 `adminOnly: true`。
- 移除 `enterpriseImportOnly` 和 `canImportEnterprise` 管理壳层参数。
- 管理首页“系统接入”增加仅管理员页面可达的导入卡片。

**Step 4: 确认 GREEN**

重跑 Step 2 命令。

**Step 5: 提交**

```powershell
git add "src/app/(admin)/admin" src/components/layout/admin-shell.tsx src/tests/app/enterprise-import-ui.test.tsx
git commit -m "feat: restrict enterprise import admin ui"
```

---

## Task 3: 服务端统一守卫

**Files:**
- Modify: `src/tests/server/enterprise-import-actions.test.ts`
- Modify: `src/tests/server/enterprise-import-status-service.test.ts`
- Modify: `src/tests/server/enterprise-actions.test.ts`
- Modify: `src/tests/server/enterprise-import-public-dto.test.ts`
- Modify: `src/tests/server/enterprise-access.test.ts`
- Modify: `src/server/enterprise/access.ts`
- Modify: `src/server/enterprise/import-actions.ts`
- Modify: `src/server/enterprise/actions.ts`

**Step 1: 写失败测试**

覆盖所有非管理员：

```ts
const denied = vi.fn(async () => {
  throw new ActionError("仅系统超级管理员可导入企业档案");
});

await expect(
  applyEnterpriseImportAction({ batchId: "batch-1" }),
).rejects.toThrow("仅系统超级管理员可导入企业档案");
expect(mocks.applyEnterpriseImport).not.toHaveBeenCalled();
```

分别覆盖预检、执行、轮询、历史列表和状态查询。

**Step 2: 确认 RED**

```powershell
npx vitest run src/tests/server/enterprise-import-actions.test.ts src/tests/server/enterprise-import-status-service.test.ts src/tests/server/enterprise-actions.test.ts src/tests/server/enterprise-import-public-dto.test.ts src/tests/server/enterprise-access.test.ts
```

**Step 3: 最小实现**

新增：

```ts
export async function requireEnterpriseImportAdmin(
  deps: { requireSystemAdmin?: typeof requireSystemAdmin } = {},
): Promise<EnterpriseSession> {
  const session = await (deps.requireSystemAdmin ?? requireSystemAdmin)();
  if (!isSystemAdmin(session.user)) {
    throw new ActionError("仅系统超级管理员可导入企业档案");
  }
  return { user: session.user };
}
```

所有导入 Server Action 和批次服务改用该守卫，并删除对
`requireEnterpriseSession("enterprise.import")` 的依赖。

**Step 4: 确认 GREEN**

重跑 Step 2 命令。

**Step 5: 提交**

```powershell
git add src/server/enterprise src/tests/server/enterprise-import-actions.test.ts src/tests/server/enterprise-import-status-service.test.ts src/tests/server/enterprise-actions.test.ts src/tests/server/enterprise-import-public-dto.test.ts src/tests/server/enterprise-access.test.ts
git commit -m "fix: require superadmin for enterprise imports"
```

---

## Task 4: 删除可配置导入权限

**Files:**
- Modify: `src/tests/lib/enterprise-permissions.test.ts`
- Modify: `src/tests/server/enterprise-import.test.ts`
- Modify: `src/tests/app/enterprise-navigation.test.tsx`
- Modify: `src/lib/roles/catalog.ts`

**Step 1: 写失败测试**

```ts
expect(
  PERMISSIONS.some((permission) => permission.key === "enterprise.import"),
).toBe(false);
expect(
  PRINCIPAL_ENTERPRISE_GRANTS.some(
    (grant) => grant.permissionKey === "enterprise.import",
  ),
).toBe(false);
```

旧自定义角色测试继续传入遗留断言字符串，确认其不能获得企业导航。

**Step 2: 确认 RED**

```powershell
npx vitest run src/tests/lib/enterprise-permissions.test.ts src/tests/server/enterprise-import.test.ts src/tests/app/enterprise-navigation.test.tsx
```

**Step 3: 最小实现**

- 从 `PERMISSIONS` 删除 `enterprise.import`。
- 从 `PRINCIPAL_ENTERPRISE_GRANTS` 删除对应授权。
- 不写数据迁移；`validGrants()` 会自动忽略数据库遗留字符串。

**Step 4: 确认 GREEN**

重跑 Step 2 命令。

**Step 5: 提交**

```powershell
git add src/lib/roles/catalog.ts src/tests/lib/enterprise-permissions.test.ts src/tests/server/enterprise-import.test.ts src/tests/app/enterprise-navigation.test.tsx
git commit -m "refactor: retire configurable enterprise import permission"
```

---

## Task 5: 回归与验收

**Step 1: 企业模块测试**

```powershell
npx vitest run src/tests/app/enterprise-search.test.tsx src/tests/app/enterprise-import-ui.test.tsx src/tests/server/enterprise-import-actions.test.ts src/tests/server/enterprise-import-status-service.test.ts src/tests/server/enterprise-actions.test.ts src/tests/server/enterprise-access.test.ts src/tests/lib/enterprise-permissions.test.ts
```

**Step 2: 静态检查**

```powershell
npm run lint
$env:NEXT_DIST_DIR='.next-build'
npx next typegen
npx tsc --noEmit
```

**Step 3: UI 金线**

使用 GEO 浏览器：

- 超级管理员打开 `/enterprise`，确认“导入爱企查数据”可见并可进入。
- 非超级管理员打开 `/enterprise`，确认无入口。
- 非超级管理员直达 `/admin/enterprise-import`，确认不可进入。

**Step 4: 部署边界**

本地验证完成后先提交。生产发布需单独确认，不在本计划内自动执行。
