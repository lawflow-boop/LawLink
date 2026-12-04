import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActionError } from "@/lib/action-error";

const mocks = vi.hoisted(() => ({
  getEnterpriseArchive: vi.fn(),
  requireEnterpriseSession: vi.fn(),
  revealEmail: vi.fn(),
  revealPhone: vi.fn(),
  search: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  forbidden: () => {
    throw new Error("FORBIDDEN");
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));
vi.mock("@/server/enterprise/access", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/server/enterprise/access")>();
  return {
    ...actual,
    requireEnterpriseSession: mocks.requireEnterpriseSession,
  };
});
vi.mock("@/server/enterprise/detail", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/server/enterprise/detail")>();
  return {
    ...actual,
    getEnterpriseArchive: mocks.getEnterpriseArchive,
  };
});
vi.mock("@/server/enterprise/client-actions", () => ({
  revealEnterpriseEmailAction: mocks.revealEmail,
  revealEnterprisePhoneAction: mocks.revealPhone,
  searchEnterpriseArchiveAction: mocks.search,
}));

import EnterprisePage from "@/app/(app)/enterprise/page";
import EnterpriseDetailPage from "@/app/(app)/enterprise/[id]/page";
import EnterpriseForbidden from "@/app/(app)/enterprise/forbidden";

const ACCESS_DENIED = "当前角色无权访问企业档案功能";

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(cleanup);

describe("企业档案直达页面权限", () => {
  it("按系统角色决定是否向企业档案页传入导入入口", async () => {
    mocks.requireEnterpriseSession.mockResolvedValueOnce({
      user: {
        id: "admin-1",
        role: "CUSTOM",
        systemRole: "SUPER_ADMIN",
      },
    });
    const adminPage = await EnterprisePage();
    expect(adminPage).toMatchObject({
      props: { canImportEnterprise: true },
    });

    mocks.requireEnterpriseSession.mockResolvedValueOnce({
      user: {
        id: "principal-1",
        role: "PRINCIPAL_LAWYER",
        systemRole: null,
      },
    });
    const principalPage = await EnterprisePage();
    expect(principalPage).toMatchObject({
      props: { canImportEnterprise: false },
    });
  });

  it("已登录无 enterprise.read 时搜索页进入真实 forbidden 边界", async () => {
    mocks.requireEnterpriseSession.mockRejectedValueOnce(
      new ActionError(ACCESS_DENIED),
    );

    await expect(EnterprisePage()).rejects.toThrow("FORBIDDEN");
  });

  it("已登录无 enterprise.read 时详情页显示明确 403 状态", async () => {
    mocks.getEnterpriseArchive.mockRejectedValueOnce(
      new ActionError(ACCESS_DENIED),
    );

    await expect(
      EnterpriseDetailPage({
        params: Promise.resolve({ id: "enterprise-1" }),
      }),
    ).rejects.toThrow("FORBIDDEN");
  });

  it("未登录 redirect 继续向上抛出，不渲染 403", async () => {
    const redirect = new Error("NEXT_REDIRECT");
    mocks.requireEnterpriseSession.mockRejectedValueOnce(redirect);

    await expect(EnterprisePage()).rejects.toBe(redirect);
  });

  it.each(["企业档案不存在", "企业档案编号无效"])(
    "%s 仍走 404",
    async (message) => {
      mocks.getEnterpriseArchive.mockRejectedValueOnce(
        new ActionError(message),
      );

      await expect(
        EnterpriseDetailPage({
          params: Promise.resolve({ id: "missing" }),
        }),
      ).rejects.toThrow("NOT_FOUND");
    },
  );

  it("可复用 forbidden 状态呈现明确 403 页面与返回入口", () => {
    render(<EnterpriseForbidden />);

    expect(
      screen.getByRole("heading", { name: "403 · 无权访问企业档案" }),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "返回工作台" })).toHaveAttribute(
      "href",
      "/",
    );
  });
});
