import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import CrmForbidden from "@/app/(app)/crm/forbidden";

afterEach(cleanup);

describe("CRM 403 边界", () => {
  it("显示中文无权限说明和可访问返回入口", () => {
    render(<CrmForbidden />);

    expect(
      screen.getByRole("heading", {
        name: "403 · 无权访问客户经营",
      }),
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: "返回销售机会" }),
    ).toHaveAttribute("href", "/crm/leads");
    expect(
      screen.getByRole("link", { name: "返回首页" }),
    ).toHaveAttribute("href", "/");
  });
});
