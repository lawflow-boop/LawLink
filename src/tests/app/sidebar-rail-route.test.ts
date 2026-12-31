// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render } from "@testing-library/react";

let mockPathname = "/";

vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() })
}));
vi.mock("@/components/layout/topbar", () => ({ Topbar: () => React.createElement("div", { "data-testid": "topbar" }) }));
vi.mock("@/components/layout/mobile-nav", () => ({ MobileNav: () => null }));
vi.mock("@/components/layout/tools-dialog", () => ({ ToolsDialog: () => null }));
vi.mock("@/components/layout/sidebar", () => ({
  Sidebar: () => React.createElement("aside", { className: "sidebar fixed left-0 top-0 z-30 hidden w-[228px] md:flex", "data-testid": "sidebar" })
}));

import { AppShell } from "@/components/layout/app-shell";

describe("AppShell 墨案 v4 恒定布局壳", () => {
  const firm = { name: "LawLink", subtitle: "律师工作台", logoDataUrl: null };

  it("案件详情页与普通列表页均保持 228px 恒定侧栏与 1440px 标准容器，不切 v5 皮肤、不坍缩侧栏", () => {
    for (const p of ["/", "/matters", "/matters/DEMO-WORKFLOW-4", "/approvals"]) {
      mockPathname = p;
      const { container, unmount } = render(
        React.createElement(
          AppShell,
          { firm } as React.ComponentProps<typeof AppShell>,
          React.createElement("div", null, "正文")
        )
      );
      expect(container.querySelector("[data-skin]")).toBeNull();
      expect(container.querySelector(".is-rail")).toBeNull();
      expect(container.querySelector(".md\\:pl-\\[228px\\]")).not.toBeNull();
      expect(container.querySelector("main")?.className).toContain("max-w-[1440px]");
      unmount();
    }
  });
});
