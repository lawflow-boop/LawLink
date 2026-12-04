import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/crm/pool",
}));

import { MobileBottomNav } from "@/components/layout/mobile-bottom-nav";

describe("客户顾问底部导航", () => {
  it("包含五个不超过拇指触达范围的入口", () => {
    render(<MobileBottomNav isClientAdvisor />);

    for (const label of ["经营", "机会", "公海", "跟进", "我的"]) {
      expect(screen.getByRole("link", { name: label })).toBeVisible();
    }
    expect(screen.getByRole("link", { name: "公海" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("非客户经营账号不渲染底部导航", () => {
    const { container } = render(
      <MobileBottomNav isClientAdvisor={false} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
