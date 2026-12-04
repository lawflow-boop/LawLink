import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  revealEmail: vi.fn(),
  revealPhone: vi.fn(),
  search: vi.fn(),
}));

vi.mock("@/server/enterprise/client-actions", () => ({
  revealEnterpriseEmailAction: mocks.revealEmail,
  revealEnterprisePhoneAction: mocks.revealPhone,
  searchEnterpriseArchiveAction: mocks.search,
}));

import { EnterpriseSearch } from "@/app/(app)/enterprise/_components/enterprise-search";
import type { EnterpriseSearchResponse } from "@/server/enterprise/actions";

const EMPTY: EnterpriseSearchResponse = {
  items: [],
  total: 0,
  page: 1,
  pageSize: 30,
  atLimit: false,
};

function item(
  id: string,
  name: string,
  rank: number,
  overrides: Record<string, unknown> = {},
) {
  return {
    id,
    name,
    unifiedSocialCreditCode: `91440300MA5T${id.toUpperCase()}`,
    legalRepresentative: "测试法人",
    registrationStatus: "存续",
    province: "广东省",
    city: "深圳市",
    district: "南山区",
    industry: "软件和信息技术服务业",
    maskedPrimaryPhone: "***0000",
    rank,
    updatedAt: new Date("2026-12-03T08:00:00.000Z"),
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, reject, resolve };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.search.mockResolvedValue(EMPTY);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("企业档案搜索", () => {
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

  it("搜索框有可见标签和可访问名称，空结果显示下一步建议", async () => {
    render(<EnterpriseSearch />);

    expect(screen.getByLabelText("搜索企业")).toBeVisible();
    expect(
      screen.getByRole("searchbox", { name: "搜索企业" }),
    ).toHaveAttribute("inputmode", "search");

    fireEvent.change(screen.getByRole("searchbox", { name: "搜索企业" }), {
      target: { value: "科技有限公司" },
    });
    fireEvent.keyDown(screen.getByRole("searchbox", { name: "搜索企业" }), {
      key: "Enter",
    });

    expect(
      await screen.findByText(
        "没有找到匹配企业，请尝试企业简称、信用代码或完整电话",
      ),
    ).toBeVisible();
  });

  it("输入 300ms 后自动搜索，Enter 立即搜索且不重复", async () => {
    const { unmount } = render(<EnterpriseSearch />);
    const input = screen.getByRole("searchbox", { name: "搜索企业" });

    fireEvent.change(input, { target: { value: "测试企业" } });
    expect(mocks.search).not.toHaveBeenCalled();
    await waitFor(() => expect(mocks.search).toHaveBeenCalledOnce(), {
      timeout: 1_000,
    });
    unmount();

    mocks.search.mockClear();
    render(<EnterpriseSearch />);
    const nextInput = screen.getByRole("searchbox", { name: "搜索企业" });
    fireEvent.change(nextInput, { target: { value: "立即搜索" } });
    fireEvent.keyDown(nextInput, { key: "Enter" });
    await waitFor(() => expect(mocks.search).toHaveBeenCalledOnce());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(mocks.search).toHaveBeenCalledOnce();
  });

  it("1 个字符不发请求，显示并播报最少 2 个字符提示", async () => {
    render(<EnterpriseSearch />);
    const input = screen.getByRole("searchbox", { name: "搜索企业" });

    fireEvent.change(input, { target: { value: "企" } });

    const hint = screen.getByText("请至少输入2个字符");
    expect(hint).toBeVisible();
    expect(hint).toHaveAttribute("aria-live", "polite");
    expect(screen.getByRole("button", { name: "搜索" })).toBeDisabled();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(mocks.search).not.toHaveBeenCalled();
  });

  it("A 请求 pending 时输入 B，A 在防抖窗口返回也不显示", async () => {
    const first = deferred<typeof EMPTY>();
    mocks.search.mockReturnValueOnce(first.promise);
    render(<EnterpriseSearch />);
    const input = screen.getByRole("searchbox", { name: "搜索企业" });

    fireEvent.change(input, { target: { value: "旧查询" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(mocks.search).toHaveBeenCalledOnce());

    fireEvent.change(input, { target: { value: "新查询" } });
    await act(async () => {
      first.resolve({
        ...EMPTY,
        items: [item("old", "旧查询企业有限公司", 800)],
        total: 1,
      });
    });

    expect(screen.queryByText("旧查询企业有限公司")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /检索中/ })).not.toBeInTheDocument();
  });

  it("同一条件 loading 期间 Enter 不重复提交；B 条件可立即启动", async () => {
    const first = deferred<typeof EMPTY>();
    const second = deferred<typeof EMPTY>();
    mocks.search
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    render(<EnterpriseSearch />);
    const input = screen.getByRole("searchbox", { name: "搜索企业" });

    fireEvent.change(input, { target: { value: "条件A" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(mocks.search).toHaveBeenCalledTimes(1));
    fireEvent.keyDown(input, { key: "Enter" });
    expect(mocks.search).toHaveBeenCalledTimes(1);

    fireEvent.change(input, { target: { value: "条件B" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(mocks.search).toHaveBeenCalledTimes(2));
    expect(mocks.search).toHaveBeenLastCalledWith(
      expect.objectContaining({ query: "条件B" }),
    );

    await act(async () => {
      second.resolve({
        ...EMPTY,
        items: [item("b", "条件B企业有限公司", 800)],
        total: 1,
      });
    });
    expect((await screen.findAllByText("条件B企业有限公司"))[0]).toBeVisible();

    await act(async () => {
      first.resolve({
        ...EMPTY,
        items: [item("a", "条件A企业有限公司", 800)],
        total: 1,
      });
    });
    expect(screen.queryByText("条件A企业有限公司")).not.toBeInTheDocument();
  });

  it("旧请求后返回时不覆盖较新的结果", async () => {
    const first = deferred<typeof EMPTY>();
    const second = deferred<typeof EMPTY>();
    mocks.search
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    render(<EnterpriseSearch />);
    const input = screen.getByRole("searchbox", { name: "搜索企业" });

    fireEvent.change(input, { target: { value: "旧查询" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.change(input, { target: { value: "新查询" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await act(async () => {
      second.resolve({
        ...EMPTY,
        items: [item("new", "新查询企业有限公司", 800)],
        total: 1,
      });
    });
    expect((await screen.findAllByText("新查询企业有限公司"))[0]).toBeVisible();

    await act(async () => {
      first.resolve({
        ...EMPTY,
        items: [item("old", "旧查询企业有限公司", 800)],
        total: 1,
      });
    });
    expect(screen.queryAllByText("旧查询企业有限公司")).toHaveLength(0);
    expect(screen.getAllByText("新查询企业有限公司")[0]).toBeVisible();
  });

  it("检索中禁用按钮并显示进度，失败显示可读错误", async () => {
    const pending = deferred<typeof EMPTY>();
    mocks.search.mockReturnValueOnce(pending.promise);
    render(<EnterpriseSearch />);
    const input = screen.getByRole("searchbox", { name: "搜索企业" });

    fireEvent.change(input, { target: { value: "加载测试" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByRole("button", { name: /检索中/ })).toBeDisabled();
    await act(async () => pending.resolve(EMPTY));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /检索中/ })).not.toBeInTheDocument(),
    );

    mocks.search.mockRejectedValueOnce(new Error("检索失败"));
    fireEvent.change(input, { target: { value: "失败测试" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByRole("alert")).toHaveTextContent(/检索失败/);
  });

  it("按精确、前缀、模糊分组，atLimit 显示补充条件提示", async () => {
    mocks.search.mockResolvedValueOnce({
      items: [
        item("exact", "精确企业有限公司", 1000),
        item("prefix", "前缀企业有限公司", 700),
        item("fuzzy", "模糊企业有限公司", 420),
      ],
      total: 3,
      page: 1,
      pageSize: 30,
      atLimit: true,
    });
    render(<EnterpriseSearch />);
    const input = screen.getByRole("searchbox", { name: "搜索企业" });
    fireEvent.change(input, { target: { value: "企业" } });
    fireEvent.keyDown(input, { key: "Enter" });

    const exactHeading = await screen.findByRole("heading", { name: "高置信精确" });
    const exactSection = exactHeading.closest("section");
    expect(exactSection).not.toBeNull();
    const desktop = within(exactSection!).getByRole("region", {
      name: "高置信精确桌面搜索结果",
    });
    const mobile = within(exactSection!).getByRole("region", {
      name: "高置信精确移动搜索结果",
    });
    expect(within(desktop).getByText("精确企业有限公司")).toBeVisible();
    expect(
      screen.getAllByRole("heading", { level: 2 }).map((node) => node.textContent),
    ).toEqual(["高置信精确", "名称前缀", "模糊匹配"]);
    expect(screen.getByText("可能还有更多，请补充条件")).toBeVisible();
    expect(within(desktop).getByText("91440300MA5TEXACT")).toBeVisible();
    expect(within(mobile).getByText("精确企业有限公司")).toBeVisible();
    expect(desktop.className).toContain("hidden");
    expect(mobile.className).toContain("md:hidden");
    expect(
      screen.getByText("销售机会与客户关联将在后续 CRM 阶段开放"),
    ).toBeVisible();
  });

  it("过滤器有可见标签，移动端可折叠，检索参数和重置正确", async () => {
    render(<EnterpriseSearch />);
    expect(screen.getByLabelText("状态")).toBeVisible();
    expect(screen.getByLabelText("行业")).toBeVisible();
    expect(screen.getByLabelText("省")).toBeVisible();
    expect(screen.getByLabelText("市")).toBeVisible();
    expect(screen.getByLabelText("区")).toBeVisible();

    const toggle = screen.getByRole("button", { name: "展开筛选" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    fireEvent.change(screen.getByLabelText("状态"), { target: { value: "存续" } });
    fireEvent.change(screen.getByLabelText("行业"), {
      target: { value: "软件和信息技术服务业" },
    });
    fireEvent.change(screen.getByLabelText("省"), { target: { value: "广东省" } });
    fireEvent.change(screen.getByLabelText("市"), { target: { value: "深圳市" } });
    fireEvent.change(screen.getByLabelText("区"), { target: { value: "南山区" } });
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索企业" }), {
      target: { value: "筛选企业" },
    });

    await waitFor(() =>
      expect(mocks.search).toHaveBeenLastCalledWith({
        query: "筛选企业",
        page: 1,
        filters: {
          status: "存续",
          industry: "软件和信息技术服务业",
          province: "广东省",
          city: "深圳市",
          district: "南山区",
        },
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "重置筛选" }));
    expect(screen.getByLabelText("状态")).toHaveValue("");
    expect(screen.getByRole("searchbox", { name: "搜索企业" })).toHaveValue("筛选企业");
  });

  it("仅填写筛选条件时也能发起浏览查询，并显示筛选结果分组", async () => {
    mocks.search.mockResolvedValueOnce({
      items: [item("filtered", "筛选命中企业有限公司", 0)],
      total: 1,
      page: 1,
      pageSize: 30,
      atLimit: false,
    });
    render(<EnterpriseSearch />);

    const searchButton = screen.getByRole("button", { name: "搜索" });
    expect(searchButton).toBeDisabled();
    fireEvent.change(screen.getByLabelText("状态"), {
      target: { value: "开业" },
    });

    await waitFor(() => expect(searchButton).toBeEnabled());
    await waitFor(() =>
      expect(mocks.search).toHaveBeenLastCalledWith({
        query: "",
        page: 1,
        filters: {
          status: "开业",
          industry: "",
          province: "",
          city: "",
          district: "",
        },
      }),
    );

    expect(
      await screen.findByRole("heading", { name: "筛选结果" }),
    ).toBeVisible();
    expect(
      (await screen.findAllByText("筛选命中企业有限公司"))[0],
    ).toBeVisible();
  });
});
