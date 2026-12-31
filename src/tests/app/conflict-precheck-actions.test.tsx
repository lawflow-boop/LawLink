import { expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Topbar } from "@/components/layout/topbar";
import { TopbarActionProvider } from "@/components/layout/topbar-action";
import { ConflictsViewV4 } from "@/app/(app)/conflicts/_components/conflicts-view-v4";

const route = vi.hoisted(() => ({ path: "/conflicts", search: "" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => route.path,
  useSearchParams: () => new URLSearchParams(route.search)
}));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { role: "LAWYER" } } }) }));
vi.mock("@/components/layout/notification-popover", () => ({ NotificationPopover: () => null }));
vi.mock("@/components/layout/sms-popover", () => ({ SmsPopover: () => null }));
vi.mock("@/components/layout/search-dialog", () => ({ SearchDialog: () => null }));
vi.mock("@/server/conflicts/actions", () => ({ runCheckAndSave: async () => ({ hits: [] }) }));

it("预检页只保留表单操作，清空重填恢复两个空白主体，其他页面保留顶栏入口", async () => {
  route.search = "name=蓝海";
  const view = render(<TopbarActionProvider><Topbar /><ConflictsViewV4 prefillName="蓝海" /></TopbarActionProvider>);
  expect(screen.queryByRole("button", { name: "新建预检" })).toBeNull();
  expect(screen.queryByRole("button", { name: "新建收案" })).toBeNull();
  expect(screen.queryByRole("link", { name: "冲突预检" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "开始预检" }));
  await screen.findByRole("button", { name: "重新预检" });
  fireEvent.click(screen.getByRole("button", { name: "清空重填" }));
  expect(screen.getAllByLabelText("主体名称").map(el => (el as HTMLInputElement).value)).toEqual(["", ""]);
  expect(screen.getByRole("button", { name: "开始预检" })).toBeInTheDocument();
  route.search = "matterId=test";
  view.rerender(<Topbar />);
  expect(screen.getByRole("link", { name: "冲突预检" })).toBeInTheDocument();
  route.path = "/";
  route.search = "";
  view.rerender(<Topbar />);
  expect(screen.getByRole("button", { name: "新建收案" })).toBeInTheDocument();
});
