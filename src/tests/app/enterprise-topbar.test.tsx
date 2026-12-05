import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RoleUser } from "@/lib/roles/catalog";

const mocks = vi.hoisted(() => ({
  user: null as (RoleUser & { id: string; name?: string }) | null,
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: mocks.user ? { user: mocks.user } : null,
  }),
  signOut: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/components/layout/notification-popover", () => ({
  NotificationPopover: () => null,
}));
vi.mock("@/components/layout/sms-popover", () => ({
  SmsPopover: () => null,
}));
vi.mock("@/components/layout/search-dialog", () => ({
  SearchDialog: () => null,
}));
vi.mock("@/components/layout/topbar-action", () => ({
  useTopbarActionValue: () => null,
}));

import { Topbar } from "@/components/layout/topbar";

beforeEach(() => {
  mocks.user = null;
});

afterEach(cleanup);

describe("顶栏企业档案入口", () => {
  it.each([
    [{ id: "u1", role: "PRINCIPAL_LAWYER" }, true],
    [{ id: "u1", role: "CLIENT_ADVISOR" }, true],
    [{ id: "u1", role: "LAWYER", managerAuthorized: true }, false],
    [{ id: "u1", role: "LAWYER" }, false],
  ] satisfies Array<[RoleUser & { id: string }, boolean]>)(
    "权限矩阵 %#",
    (user, visible) => {
      mocks.user = user;
      render(<Topbar />);

      const link = screen.queryByRole("link", { name: "企业档案" });
      if (!visible) {
        expect(link).not.toBeInTheDocument();
        return;
      }

      expect(link).toHaveAttribute("href", "/enterprise");
      expect(link).toHaveAttribute("aria-label", "企业档案");
      expect(link?.className).toContain("h-11");
      expect(link?.className).toContain("w-11");
      expect(link?.className).toContain("sm:w-auto");
      expect(link?.className).not.toContain("sm:h-[34px]");
      expect(screen.getByText("企业档案", { selector: "span" })).toHaveClass(
        "hidden",
        "sm:inline",
      );
    },
  );
});
