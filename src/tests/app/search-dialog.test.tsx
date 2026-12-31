import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SearchDialog } from "@/components/layout/search-dialog";
import { globalSearch, type GlobalSearchResult } from "@/server/search/actions";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/server/search/actions", () => ({ globalSearch: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const result: GlobalSearchResult = {
  documents: [],
  deadlines: [],
  clients: [],
  intakes: [],
  documentsFailedCount: 0,
  matters: [{ id: "test", title: "示例案", href: "/matters/test", type: "matter" }],
};

it("更换检索词后回车不打开上一批案件，输入法确认也不导航", async () => {
  vi.mocked(globalSearch).mockResolvedValue(result);
  render(<SearchDialog open onOpenChange={vi.fn()} />);
  const input = screen.getByLabelText("搜索关键词");
  fireEvent.change(input, { target: { value: "示例" } });
  await screen.findByRole("option");
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  fireEvent.change(input, { target: { value: "下一条" } });
  expect(screen.queryByRole("option")).toBeNull();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(push).not.toHaveBeenCalled();
  await screen.findByRole("option");
  fireEvent.keyDown(input, { key: "Enter" });
  expect(push).toHaveBeenCalledWith("/matters/test");
});

it("请求失败与结果为空分别显示，重试保留原词和范围", async () => {
  vi.mocked(globalSearch)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue({ ...result, matters: [] });
  render(<SearchDialog open onOpenChange={vi.fn()} />);
  const input = screen.getByLabelText("搜索关键词");
  fireEvent.change(input, { target: { value: "示例" } });
  fireEvent.keyDown(input, { key: "Tab" });
  expect(await screen.findByRole("alert")).toHaveTextContent("搜索未完成");
  fireEvent.click(screen.getByRole("button", { name: "重新搜索" }));
  expect(await screen.findByText("未找到相关结果")).toBeVisible();
  expect(input).toHaveValue("示例");
  expect(screen.getByRole("tab", { selected: true })).toHaveTextContent("案件");
  expect(globalSearch).toHaveBeenCalledTimes(2);
});
