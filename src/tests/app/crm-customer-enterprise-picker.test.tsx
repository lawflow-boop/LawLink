import { useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { CustomerRelation } from "@/server/crm/customer-entry/status";

const mocks = vi.hoisted(() => ({
  preview: vi.fn(),
  search: vi.fn(),
}));

vi.mock("@/server/crm/customer-entry/actions", () => ({
  previewSalesEnterpriseCandidateAction: mocks.preview,
  searchSalesEnterpriseCandidatesAction: mocks.search,
}));

import {
  EnterpriseCustomerPicker,
  createEmptyEnterpriseCustomerSelection,
  type EnterpriseCustomerPickerValue,
} from "@/app/(app)/crm/customers/new/_components/enterprise-customer-picker";

type Candidate = ReturnType<typeof candidate>;
type SearchResult = ReturnType<typeof searchResult>;
type Preview = ReturnType<typeof preview>;

const RELATIONS: Record<CustomerRelation["status"], CustomerRelation> = {
  NEW: { status: "NEW" },
  REUSE: {
    status: "REUSE",
    clientId: "cmcrmclient000000000001",
  },
  OWN_OPEN: {
    status: "OWN_OPEN",
    clientId: "cmcrmclient000000000002",
    leadId: "cmcrmlead000000000001",
  },
  OTHER_OPEN: { status: "OTHER_OPEN" },
  INACTIVE: { status: "INACTIVE" },
  MULTIPLE_CLIENTS: { status: "MULTIPLE_CLIENTS" },
};

function candidate(
  id: string,
  name: string,
  relation: CustomerRelation,
  overrides: Record<string, unknown> = {},
): Candidate {
  return {
    id,
    name,
    unifiedSocialCreditCode: `91440300MA5T${id.toUpperCase()}`,
    legalRepresentative: "候选法人",
    registrationStatus: "存续",
    province: "广东省",
    city: "深圳市",
    district: "南山区",
    industry: "软件和信息技术服务业",
    maskedPrimaryPhone: "***0000",
    rank: 1000,
    updatedAt: new Date("2026-12-05T08:00:00.000Z"),
    relation,
    ...overrides,
  };
}

function searchResult(
  items: Candidate[],
  overrides: Record<string, unknown> = {},
): SearchResult {
  return {
    items,
    total: items.length,
    page: 1,
    pageSize: 30,
    atLimit: false,
    ...overrides,
  };
}

function preview(
  id: string,
  overrides: Record<string, unknown> = {},
): Preview {
  return {
    id,
    name: "可信企业有限公司",
    unifiedSocialCreditCode: "91440300MA5TTRUST01",
    legalRepresentative: "李可信",
    registrationStatus: "存续",
    province: "广东省",
    city: "深圳市",
    district: "南山区",
    registeredAddress: "深圳市南山区可信路 88 号",
    industry: "专业技术服务业",
    maskedPrimaryPhone: "***9876",
    relation: RELATIONS.NEW,
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, reject, resolve };
}

function flightError(message: string) {
  return Object.assign(new Error("Minified React error #441"), {
    digest: `ACTION_ERROR:${message}`,
  });
}

function searchbox() {
  return screen.getByRole("searchbox", { name: "搜索企业" });
}

function liveStatus() {
  return screen.getByRole("status");
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
  });
}

async function enterQuery(query: string) {
  fireEvent.change(searchbox(), { target: { value: query } });
  await advance(300);
}

function PickerHarness({
  canSearchEnterprise = true,
  initialValue = createEmptyEnterpriseCustomerSelection(),
  onValueChange,
}: {
  canSearchEnterprise?: boolean;
  initialValue?: EnterpriseCustomerPickerValue;
  onValueChange?: (value: EnterpriseCustomerPickerValue) => void;
}) {
  const [value, setValue] = useState(initialValue);

  return (
    <>
      <EnterpriseCustomerPicker
        canSearchEnterprise={canSearchEnterprise}
        value={value}
        onValueChange={(nextValue) => {
          setValue(nextValue);
          onValueChange?.(nextValue);
        }}
      />
      <pre data-testid="selection-value">{JSON.stringify(value)}</pre>
    </>
  );
}

function selectedValue() {
  return JSON.parse(
    screen.getByTestId("selection-value").textContent ?? "{}",
  ) as EnterpriseCustomerPickerValue;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  mocks.search.mockResolvedValue(searchResult([]));
  mocks.preview.mockResolvedValue(preview("enterprise-default"));
});

afterEach(() => {
  cleanup();
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("企业客户搜索与可信预览", () => {
  it("使用单个智能搜索框并说明 action 支持的真实检索范围", () => {
    render(<PickerHarness />);

    expect(screen.getAllByRole("searchbox")).toHaveLength(1);
    expect(searchbox()).toHaveAttribute(
      "placeholder",
      "输入企业名称、统一社会信用代码或完整电话",
    );
    expect(searchbox()).toHaveAttribute("maxlength", "100");
    const describedBy = searchbox().getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    const instructions = document.getElementById(describedBy!);
    expect(instructions).toHaveTextContent("统一社会信用代码");
    expect(instructions).toHaveTextContent(/请至少输入\s*2\s*个字符/);
    expect(
      screen.getByText(
        /企业名称、简称、曾用名、统一社会信用代码、完整电话或法定代表人/,
      ),
    ).toBeVisible();
  });

  it("输入后恰好等待 300ms 才发起企业检索", async () => {
    render(<PickerHarness />);

    fireEvent.change(searchbox(), {
      target: { value: "测试企业" },
    });
    expect(mocks.search).not.toHaveBeenCalled();
    expect(liveStatus()).toHaveTextContent("等待输入停顿后搜索企业");
    expect(liveStatus()).toHaveAttribute("aria-live", "polite");

    await advance(299);
    expect(mocks.search).not.toHaveBeenCalled();

    await advance(1);
    expect(mocks.search).toHaveBeenCalledOnce();
    expect(mocks.search).toHaveBeenCalledWith({ query: "测试企业" });
  });

  it("快速连续输入只搜索最终 query", async () => {
    render(<PickerHarness />);

    fireEvent.change(searchbox(), { target: { value: "最终" } });
    await advance(100);
    fireEvent.change(searchbox(), { target: { value: "最终企" } });
    await advance(100);
    fireEvent.change(searchbox(), {
      target: { value: "最终企业" },
    });

    await advance(299);
    expect(mocks.search).not.toHaveBeenCalled();
    await advance(1);

    expect(mocks.search).toHaveBeenCalledOnce();
    expect(mocks.search).toHaveBeenCalledWith({ query: "最终企业" });
  });

  it("旧查询 A 晚于新查询 B 返回时不会覆盖 B", async () => {
    const first = deferred<SearchResult>();
    const second = deferred<SearchResult>();
    mocks.search
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    render(<PickerHarness />);

    await enterQuery("旧查询");
    await enterQuery("新查询");
    expect(mocks.search).toHaveBeenCalledTimes(2);

    await act(async () => {
      second.resolve(
        searchResult([
          candidate("new", "新查询企业有限公司", RELATIONS.NEW),
        ]),
      );
    });
    expect(
      screen.getByRole("button", { name: /新查询企业有限公司/ }),
    ).toBeVisible();

    await act(async () => {
      first.resolve(
        searchResult([
          candidate("old", "旧查询企业有限公司", RELATIONS.NEW),
        ]),
      );
    });
    expect(
      screen.queryByText("旧查询企业有限公司"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /新查询企业有限公司/ }),
    ).toBeVisible();
  });

  it("清空查询后忽略仍在途的旧检索结果", async () => {
    const pending = deferred<SearchResult>();
    mocks.search.mockReturnValueOnce(pending.promise);
    render(<PickerHarness />);

    await enterQuery("清空前查询");
    expect(liveStatus()).toHaveTextContent("正在搜索企业");

    fireEvent.click(
      screen.getByRole("button", { name: "清空搜索与选择" }),
    );
    expect(searchbox()).toHaveValue("");

    await act(async () => {
      pending.resolve(
        searchResult([
          candidate("stale", "清空前旧企业有限公司", RELATIONS.NEW),
        ]),
      );
    });

    expect(
      screen.queryByText("清空前旧企业有限公司"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("正在搜索企业")).not.toBeInTheDocument();
  });

  it("NEW、REUSE 与 OWN_OPEN 可操作，候选使用原生触控按钮", async () => {
    mocks.search.mockResolvedValueOnce(
      searchResult([
        candidate("new", "新建企业有限公司", RELATIONS.NEW),
        candidate("reuse", "复用企业有限公司", RELATIONS.REUSE),
        candidate("own", "本人跟进企业有限公司", RELATIONS.OWN_OPEN),
      ]),
    );
    render(<PickerHarness />);

    await enterQuery("可操作企业");

    const newButton = screen.getByRole("button", {
      name: /新建企业有限公司/,
    });
    const reuseButton = screen.getByRole("button", {
      name: /复用企业有限公司/,
    });
    const ownButton = screen.getByRole("button", {
      name: /本人跟进企业有限公司/,
    });

    for (const button of [newButton, reuseButton, ownButton]) {
      expect(button).toBeEnabled();
      expect(button).toHaveAttribute("type", "button");
      expect(button.className).toContain("min-h-11");
      button.focus();
      expect(button).toHaveFocus();
    }
    expect(screen.getByText("新客户，可创建")).toBeVisible();
    expect(screen.getByText("已有客户档案，可复用")).toBeVisible();
    expect(screen.getByText("继续跟进")).toBeVisible();
  });

  it("同名企业候选的可访问名称包含足以区分的公开字段", async () => {
    mocks.search.mockResolvedValueOnce(
      searchResult([
        candidate("same-a", "同名企业有限公司", RELATIONS.NEW, {
          unifiedSocialCreditCode: "91440300MA5TSAMEA001",
          legalRepresentative: "张法人",
          province: "广东省",
          city: "深圳市",
          district: "南山区",
          registrationStatus: "存续",
        }),
        candidate("same-b", "同名企业有限公司", RELATIONS.NEW, {
          unifiedSocialCreditCode: "91440300MA5TSAMEB002",
          legalRepresentative: "李法人",
          province: "上海市",
          city: "上海市",
          district: "浦东新区",
          registrationStatus: "迁出",
        }),
      ]),
    );
    render(<PickerHarness />);

    await enterQuery("同名企业");

    const sameNameButtons = screen.getAllByRole("button", {
      name: /同名企业有限公司/,
    });
    expect(sameNameButtons).toHaveLength(2);
    const accessibleNames = sameNameButtons.map(
      (button) => button.getAttribute("aria-label") ?? "",
    );
    expect(new Set(accessibleNames).size).toBe(2);
    expect(accessibleNames[0]).toContain(
      "91440300MA5TSAMEA001",
    );
    expect(accessibleNames[0]).toContain("张法人");
    expect(accessibleNames[0]).toContain("深圳市");
    expect(accessibleNames[0]).toContain("存续");
    expect(accessibleNames[1]).toContain(
      "91440300MA5TSAMEB002",
    );
    expect(accessibleNames[1]).toContain("李法人");
    expect(accessibleNames[1]).toContain("浦东新区");
    expect(accessibleNames[1]).toContain("迁出");
  });

  it("受阻候选仍可聚焦并由 aria-describedby 说明不可提交原因", async () => {
    mocks.search.mockResolvedValueOnce(
      searchResult([
        candidate("other", "他人跟进企业有限公司", RELATIONS.OTHER_OPEN, {
          ownerName: "不应显示的销售甲",
        }),
        candidate("inactive", "停用企业有限公司", RELATIONS.INACTIVE),
        candidate("multiple", "多档企业有限公司", RELATIONS.MULTIPLE_CLIENTS),
      ]),
    );
    render(<PickerHarness />);

    await enterQuery("受限企业");

    const otherButton = screen.getByRole("button", {
      name: /他人跟进企业有限公司/,
    });
    const inactiveButton = screen.getByRole("button", {
      name: /停用企业有限公司/,
    });
    const multipleButton = screen.getByRole("button", {
      name: /多档企业有限公司/,
    });

    for (const button of [
      otherButton,
      inactiveButton,
      multipleButton,
    ]) {
      expect(button).toBeEnabled();
      expect(button).toHaveAttribute("aria-disabled", "true");
      button.focus();
      expect(button).toHaveFocus();
      const describedBy = button.getAttribute("aria-describedby");
      expect(describedBy).toBeTruthy();
      expect(document.getElementById(describedBy!)).toHaveTextContent(
        button === otherButton
          ? "已有其他销售正在跟进"
          : button === inactiveButton
            ? "企业档案已停用，暂不可选择"
            : "存在多个客户档案，请联系管理员合并",
      );
    }
    expect(
      screen.getByText("已有其他销售正在跟进"),
    ).toBeVisible();
    expect(
      screen.getByText("企业档案已停用，暂不可选择"),
    ).toBeVisible();
    expect(
      screen.getByText("存在多个客户档案，请联系管理员合并"),
    ).toBeVisible();
    expect(screen.queryByText("不应显示的销售甲")).not.toBeInTheDocument();

    fireEvent.click(otherButton);
    fireEvent.keyDown(otherButton, {
      key: "Enter",
      code: "Enter",
    });
    await flushMicrotasks();
    expect(mocks.preview).not.toHaveBeenCalled();
  });

  it("选择候选后只展示服务端 preview 返回的可信字段", async () => {
    mocks.search.mockResolvedValueOnce(
      searchResult([
        candidate("trusted", "候选中的错误名称", RELATIONS.NEW, {
          unifiedSocialCreditCode: "CANDIDATE-WRONG-CODE",
          legalRepresentative: "候选错误法人",
          registrationStatus: "候选错误状态",
          registeredAddress: "候选错误地址",
          industry: "候选错误行业",
          maskedPrimaryPhone: "***1111",
        }),
      ]),
    );
    mocks.preview.mockResolvedValueOnce(
      preview("trusted", {
        name: "可信企业有限公司",
        unifiedSocialCreditCode: "91440300MA5TTRUST01",
        legalRepresentative: "李可信",
        registrationStatus: "存续",
        registeredAddress: "深圳市南山区可信路 88 号",
        industry: "专业技术服务业",
        maskedPrimaryPhone: "***9876",
        relation: RELATIONS.REUSE,
      }),
    );
    render(<PickerHarness />);

    await enterQuery("可信企业");
    fireEvent.click(
      screen.getByRole("button", { name: /候选中的错误名称/ }),
    );
    await flushMicrotasks();

    expect(mocks.preview).toHaveBeenCalledWith("trusted");
    expect(screen.queryByText("候选中的错误名称")).not.toBeInTheDocument();
    expect(screen.getByText("可信企业有限公司")).toBeVisible();
    expect(screen.getByText("91440300MA5TTRUST01")).toBeVisible();
    expect(screen.getByText("李可信")).toBeVisible();
    expect(screen.getByText("深圳市南山区可信路 88 号")).toBeVisible();
    expect(screen.getByText("专业技术服务业")).toBeVisible();
    expect(screen.getByText("存续")).toBeVisible();
    expect(screen.getByText("***9876")).toBeVisible();
    for (const label of [
      "企业名称",
      "统一社会信用代码",
      "法定代表人",
      "注册地址",
      "行业",
      "登记状态",
      "企业主电话",
    ]) {
      expect(screen.getByText(label)).toBeVisible();
    }
    const previewHeading = screen.getByRole("heading", {
      name: "已选择企业",
    });
    expect(previewHeading).toHaveAttribute("tabindex", "-1");
    expect(previewHeading).toHaveFocus();
    expect(liveStatus()).toHaveTextContent(
      "已选择 可信企业有限公司",
    );
    expect(liveStatus()).not.toHaveTextContent(
      "等待输入停顿后搜索企业",
    );
    expect(selectedValue()).toMatchObject({
      enterpriseId: "trusted",
      relation: RELATIONS.REUSE,
    });
    expect(
      screen.queryByRole("button", { name: /提交|创建客户/ }),
    ).not.toBeInTheDocument();
  });

  it("搜索加载与预览加载都有可读状态文本", async () => {
    const searchPending = deferred<SearchResult>();
    mocks.search.mockReturnValueOnce(searchPending.promise);
    render(<PickerHarness />);

    fireEvent.change(searchbox(), {
      target: { value: "加载企业" },
    });
    await advance(300);

    expect(liveStatus()).toHaveTextContent("正在搜索企业");
    expect(liveStatus()).toHaveAttribute("aria-live", "polite");

    await act(async () => {
      searchPending.resolve(
        searchResult([
          candidate("loading-preview", "预览加载企业", RELATIONS.NEW),
        ]),
      );
    });

    const previewPending = deferred<Preview>();
    mocks.preview.mockReturnValueOnce(previewPending.promise);
    fireEvent.click(
      screen.getByRole("button", { name: /预览加载企业/ }),
    );
    await flushMicrotasks();

    expect(liveStatus()).toHaveTextContent(
      "正在读取企业可信预览",
    );
    expect(liveStatus()).toHaveAttribute("aria-live", "polite");
  });

  it("空结果显示未找到匹配企业并保留个人客户退路", async () => {
    render(<PickerHarness />);

    await enterQuery("不存在企业");

    expect(
      screen
        .getAllByText("未找到匹配企业")
        .some((element) => element.matches(":not(.sr-only)")),
    ).toBe(true);
    expect(liveStatus()).toHaveTextContent("未找到匹配企业");
    expect(liveStatus()).toHaveAttribute("aria-live", "polite");
    expect(
      screen.getByText("也可以切换为个人客户继续建档"),
    ).toBeVisible();
  });

  it("搜索失败通过生产 Flight digest 显示中文并可重试恢复", async () => {
    const retry = deferred<SearchResult>();
    mocks.search
      .mockRejectedValueOnce(flightError("企业检索条件过于宽泛"))
      .mockReturnValueOnce(retry.promise);
    render(<PickerHarness />);

    await enterQuery("首次失败");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(liveStatus()).toHaveTextContent("企业检索条件过于宽泛");
    expect(screen.queryByText("Minified React error #441")).not.toBeInTheDocument();
    expect(screen.queryByText("检索成功")).not.toBeInTheDocument();

    const retryButton = screen.getByRole("button", {
      name: "重试搜索",
    });
    const errorDescriptionId = retryButton.getAttribute(
      "aria-describedby",
    );
    expect(errorDescriptionId).toBeTruthy();
    expect(document.getElementById(errorDescriptionId!)).toHaveTextContent(
      "企业检索条件过于宽泛",
    );
    fireEvent.click(retryButton);
    expect(liveStatus()).toHaveTextContent("正在重试企业检索");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(searchbox()).toHaveFocus();

    await act(async () => {
      retry.resolve(
        searchResult([
          candidate("retry", "重试成功企业有限公司", RELATIONS.NEW),
        ]),
      );
    });

    expect(mocks.search).toHaveBeenCalledTimes(2);
    expect(
      screen.getByRole("button", { name: /重试成功企业有限公司/ }),
    ).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("无 digest 英文搜索错误显示固定中文回退", async () => {
    mocks.search.mockRejectedValueOnce(
      new TypeError("Failed to fetch"),
    );
    render(<PickerHarness />);

    await enterQuery("网络失败");

    expect(liveStatus()).toHaveTextContent(
      "企业档案检索失败，请稍后重试",
    );
    expect(
      screen.queryByText("Failed to fetch"),
    ).not.toBeInTheDocument();
  });

  it("可信预览失败通过生产 Flight digest 显示中文并可重试恢复", async () => {
    mocks.search.mockResolvedValueOnce(
      searchResult([
        candidate("preview-retry", "预览重试企业有限公司", RELATIONS.NEW),
      ]),
    );
    const retry = deferred<Preview>();
    mocks.preview
      .mockRejectedValueOnce(flightError("企业可信预览暂不可用"))
      .mockReturnValueOnce(retry.promise);
    render(<PickerHarness />);

    await enterQuery("预览重试");
    fireEvent.click(
      screen.getByRole("button", { name: /预览重试企业有限公司/ }),
    );
    await flushMicrotasks();

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(liveStatus()).toHaveTextContent("企业可信预览暂不可用");
    expect(screen.queryByText("Minified React error #441")).not.toBeInTheDocument();
    expect(selectedValue().enterpriseId).toBeNull();

    const retryButton = screen.getByRole("button", {
      name: "重试预览",
    });
    const errorDescriptionId = retryButton.getAttribute(
      "aria-describedby",
    );
    expect(errorDescriptionId).toBeTruthy();
    expect(document.getElementById(errorDescriptionId!)).toHaveTextContent(
      "企业可信预览暂不可用",
    );
    fireEvent.click(retryButton);
    expect(liveStatus()).toHaveTextContent("正在重试企业可信预览");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(searchbox()).toHaveFocus();

    await act(async () => {
      retry.resolve(preview("preview-retry"));
    });

    expect(mocks.preview).toHaveBeenCalledTimes(2);
    expect(screen.getByText("可信企业有限公司")).toBeVisible();
    expect(selectedValue().enterpriseId).toBe("preview-retry");
  });

  it("无 digest 英文预览错误显示固定中文回退", async () => {
    mocks.search.mockResolvedValueOnce(
      searchResult([
        candidate(
          "preview-network",
          "预览网络企业有限公司",
          RELATIONS.NEW,
        ),
      ]),
    );
    mocks.preview.mockRejectedValueOnce(
      new Error("unexpected response from server"),
    );
    render(<PickerHarness />);

    await enterQuery("预览网络");
    fireEvent.click(
      screen.getByRole("button", {
        name: /预览网络企业有限公司/,
      }),
    );
    await flushMicrotasks();

    expect(liveStatus()).toHaveTextContent(
      "企业可信预览读取失败，请稍后重试",
    );
    expect(
      screen.queryByText("unexpected response from server"),
    ).not.toBeInTheDocument();
  });

  it("清空按钮重置查询、候选、预览、联系人与父级选择", async () => {
    mocks.search.mockResolvedValueOnce(
      searchResult([
        candidate("clear", "待清空企业有限公司", RELATIONS.NEW),
      ]),
    );
    mocks.preview.mockResolvedValueOnce(preview("clear"));
    const onValueChange = vi.fn();
    render(<PickerHarness onValueChange={onValueChange} />);

    await enterQuery("待清空企业");
    fireEvent.click(
      screen.getByRole("button", { name: /待清空企业有限公司/ }),
    );
    await flushMicrotasks();

    fireEvent.change(
      screen.getByRole("textbox", { name: /联系人姓名/ }),
      { target: { value: "王经理" } },
    );
    fireEvent.change(
      screen.getByRole("textbox", { name: /联系人电话/ }),
      { target: { value: "13800000000" } },
    );
    expect(selectedValue()).toMatchObject({
      enterpriseId: "clear",
      contactName: "王经理",
      contactPhone: "13800000000",
    });

    fireEvent.click(
      screen.getByRole("button", { name: "清空搜索与选择" }),
    );

    expect(searchbox()).toHaveValue("");
    expect(searchbox()).toHaveFocus();
    expect(
      screen.queryByText("待清空企业有限公司"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("可信企业有限公司"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: /联系人姓名/ }),
    ).not.toBeInTheDocument();
    expect(selectedValue()).toEqual(
      createEmptyEnterpriseCustomerSelection(),
    );
    expect(onValueChange).toHaveBeenLastCalledWith(
      createEmptyEnterpriseCustomerSelection(),
    );
  });

  it("清空后晚到的旧企业预览不能恢复选择", async () => {
    mocks.search.mockResolvedValueOnce(
      searchResult([
        candidate("late-preview", "晚到预览企业有限公司", RELATIONS.NEW),
      ]),
    );
    const pendingPreview = deferred<Preview>();
    mocks.preview.mockReturnValueOnce(pendingPreview.promise);
    render(<PickerHarness />);

    await enterQuery("晚到预览企业");
    fireEvent.click(
      screen.getByRole("button", { name: /晚到预览企业有限公司/ }),
    );
    await flushMicrotasks();

    fireEvent.click(
      screen.getByRole("button", { name: "清空搜索与选择" }),
    );
    await act(async () => {
      pendingPreview.resolve(preview("late-preview"));
    });

    expect(
      screen.queryByText("可信企业有限公司"),
    ).not.toBeInTheDocument();
    expect(selectedValue()).toEqual(
      createEmptyEnterpriseCustomerSelection(),
    );
  });

  it("联系人姓名和电话可编辑，并同步 Task13 所需的选择契约", async () => {
    mocks.search.mockResolvedValueOnce(
      searchResult([
        candidate("contact", "联系人企业有限公司", RELATIONS.OWN_OPEN),
      ]),
    );
    mocks.preview.mockResolvedValueOnce(
      preview("contact", {
        relation: RELATIONS.OWN_OPEN,
      }),
    );
    const onValueChange = vi.fn();
    render(<PickerHarness onValueChange={onValueChange} />);

    await enterQuery("联系人企业");
    fireEvent.click(
      screen.getByRole("button", {
        name: /联系人企业有限公司.*继续跟进/,
      }),
    );
    await flushMicrotasks();

    const nameInput = screen.getByRole("textbox", {
      name: /联系人姓名/,
    });
    const phoneInput = screen.getByRole("textbox", {
      name: /联系人电话/,
    });
    expect(nameInput).toHaveAttribute("autocomplete", "name");
    expect(phoneInput).toHaveAttribute("inputmode", "tel");
    expect(phoneInput).toHaveAttribute("autocomplete", "tel");

    fireEvent.change(nameInput, { target: { value: "王经理" } });
    fireEvent.change(phoneInput, {
      target: { value: "13800000000" },
    });

    expect(selectedValue()).toEqual({
      enterpriseId: "contact",
      contactName: "王经理",
      contactPhone: "13800000000",
      relation: RELATIONS.OWN_OPEN,
    });
    expect(onValueChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        enterpriseId: "contact",
        contactName: "王经理",
        contactPhone: "13800000000",
        relation: RELATIONS.OWN_OPEN,
      }),
    );
  });

  it("从企业 A 切换到企业 B 时清空 A 的联系人信息", async () => {
    mocks.search
      .mockResolvedValueOnce(
        searchResult([
          candidate("enterprise-a", "企业A有限公司", RELATIONS.NEW),
        ]),
      )
      .mockResolvedValueOnce(
        searchResult([
          candidate("enterprise-b", "企业B有限公司", RELATIONS.NEW),
        ]),
      );
    mocks.preview
      .mockResolvedValueOnce(
        preview("enterprise-a", {
          name: "企业A可信有限公司",
        }),
      )
      .mockResolvedValueOnce(
        preview("enterprise-b", {
          name: "企业B可信有限公司",
        }),
      );
    render(<PickerHarness />);

    await enterQuery("企业A");
    fireEvent.click(
      screen.getByRole("button", { name: /企业A有限公司/ }),
    );
    await flushMicrotasks();

    fireEvent.change(
      screen.getByRole("textbox", { name: /联系人姓名/ }),
      { target: { value: "A 的联系人" } },
    );
    fireEvent.change(
      screen.getByRole("textbox", { name: /联系人电话/ }),
      { target: { value: "13800000001" } },
    );
    expect(selectedValue()).toMatchObject({
      enterpriseId: "enterprise-a",
      contactName: "A 的联系人",
      contactPhone: "13800000001",
    });

    await enterQuery("企业B");
    expect(selectedValue()).toMatchObject({
      enterpriseId: null,
      contactName: "",
      contactPhone: "",
      relation: null,
    });

    fireEvent.click(
      screen.getByRole("button", { name: /企业B有限公司/ }),
    );
    await flushMicrotasks();

    expect(
      screen.getByRole("textbox", { name: /联系人姓名/ }),
    ).toHaveValue("");
    expect(
      screen.getByRole("textbox", { name: /联系人电话/ }),
    ).toHaveValue("");
    expect(selectedValue()).toMatchObject({
      enterpriseId: "enterprise-b",
      contactName: "",
      contactPhone: "",
    });
  });

  it("候选少于总数或 atLimit 时提示可能还有更多", async () => {
    mocks.search.mockResolvedValueOnce(
      searchResult(
        [
          candidate("partial", "部分结果企业有限公司", RELATIONS.NEW),
        ],
        { total: 4, atLimit: true },
      ),
    );
    render(<PickerHarness />);

    await enterQuery("部分结果");

    expect(
      screen.getByText("可能还有更多，请补充条件"),
    ).toBeVisible();
    expect(liveStatus()).toHaveTextContent("当前显示 1 家");
    expect(liveStatus()).toHaveTextContent("共 4 家");
  });

  it("候选显示 NEW 但可信预览为 OTHER_OPEN 时清空选择并阻止提交", async () => {
    mocks.search.mockResolvedValueOnce(
      searchResult([
        candidate("status-race", "状态变化企业有限公司", RELATIONS.NEW),
      ]),
    );
    mocks.preview.mockResolvedValueOnce(
      preview("status-race", {
        name: "状态变化可信企业有限公司",
        relation: RELATIONS.OTHER_OPEN,
      }),
    );
    render(<PickerHarness />);

    await enterQuery("状态变化企业");
    fireEvent.click(
      screen.getByRole("button", { name: /状态变化企业有限公司/ }),
    );
    await flushMicrotasks();

    expect(selectedValue()).toEqual(
      createEmptyEnterpriseCustomerSelection(),
    );
    expect(
      screen.queryByRole("textbox", { name: /联系人姓名/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "已选择企业" }),
    ).toHaveFocus();
    expect(liveStatus()).toHaveTextContent("当前不可提交");
    expect(
      screen.getByText("已有其他销售正在跟进"),
    ).toBeVisible();
    expect(
      screen.getByText(
        "该企业当前不可继续提交，请按上方关系提示处理。",
      ),
    ).toBeVisible();
  });

  it("已选企业后发起新搜索会立即清除旧选择与联系人", async () => {
    const refreshed = deferred<SearchResult>();
    mocks.search
      .mockResolvedValueOnce(
        searchResult([
          candidate("reselect-a", "重新搜索企业A有限公司", RELATIONS.NEW),
        ]),
      )
      .mockReturnValueOnce(refreshed.promise);
    mocks.preview.mockResolvedValueOnce(
      preview("reselect-a", {
        name: "重新搜索可信企业A有限公司",
      }),
    );
    render(<PickerHarness />);

    await enterQuery("重新搜索企业A");
    fireEvent.click(
      screen.getByRole("button", { name: /重新搜索企业A有限公司/ }),
    );
    await flushMicrotasks();
    fireEvent.change(
      screen.getByRole("textbox", { name: /联系人姓名/ }),
      { target: { value: "旧企业联系人" } },
    );
    fireEvent.change(
      screen.getByRole("textbox", { name: /联系人电话/ }),
      { target: { value: "13800000009" } },
    );
    expect(selectedValue().enterpriseId).toBe("reselect-a");

    fireEvent.keyDown(searchbox(), {
      key: "Enter",
      code: "Enter",
    });
    await flushMicrotasks();

    expect(liveStatus()).toHaveTextContent("正在搜索企业");
    expect(
      screen.queryByRole("textbox", { name: /联系人姓名/ }),
    ).not.toBeInTheDocument();
    expect(selectedValue()).toEqual(
      createEmptyEnterpriseCustomerSelection(),
    );

    await act(async () => {
      refreshed.resolve(
        searchResult([
          candidate(
            "reselect-b",
            "重新搜索企业B有限公司",
            RELATIONS.NEW,
          ),
        ]),
      );
    });
    expect(liveStatus()).toHaveTextContent("检索完成");
    expect(
      screen.getByRole("button", { name: /重新搜索企业B有限公司/ }),
    ).toBeVisible();
    expect(selectedValue()).toEqual(
      createEmptyEnterpriseCustomerSelection(),
    );
  });

  it("受阻预览后按 Enter 重新搜索仍不恢复联系人或提交状态", async () => {
    const refreshed = deferred<SearchResult>();
    mocks.search
      .mockResolvedValueOnce(
        searchResult([
          candidate("blocked-enter", "受阻重搜企业有限公司", RELATIONS.NEW),
        ]),
      )
      .mockReturnValueOnce(refreshed.promise);
    mocks.preview.mockResolvedValueOnce(
      preview("blocked-enter", {
        name: "受阻重搜可信企业有限公司",
        relation: RELATIONS.OTHER_OPEN,
      }),
    );
    render(<PickerHarness />);

    await enterQuery("受阻重搜企业");
    fireEvent.click(
      screen.getByRole("button", { name: /受阻重搜企业有限公司/ }),
    );
    await flushMicrotasks();
    expect(liveStatus()).toHaveTextContent("当前不可提交");

    fireEvent.keyDown(searchbox(), {
      key: "Enter",
      code: "Enter",
    });
    await flushMicrotasks();

    expect(liveStatus()).toHaveTextContent("正在搜索企业");
    expect(
      screen.queryByRole("textbox", { name: /联系人姓名/ }),
    ).not.toBeInTheDocument();
    expect(selectedValue()).toEqual(
      createEmptyEnterpriseCustomerSelection(),
    );

    await act(async () => {
      refreshed.resolve(
        searchResult([
          candidate(
            "blocked-enter",
            "受阻重搜企业有限公司",
            RELATIONS.OTHER_OPEN,
          ),
        ]),
      );
    });

    const refreshedCandidate = screen.getByRole("button", {
      name: /受阻重搜企业有限公司/,
    });
    expect(refreshedCandidate).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.queryByRole("textbox", { name: /联系人姓名/ }),
    ).not.toBeInTheDocument();
    expect(selectedValue()).toEqual(
      createEmptyEnterpriseCustomerSelection(),
    );
  });

  it("预览等待中按 Enter 会在预览晚到时保持新搜索 phase", async () => {
    mocks.search.mockResolvedValueOnce(
      searchResult([
        candidate("preview-then-search", "先预览企业有限公司", RELATIONS.NEW),
      ]),
    );
    const pendingPreview = deferred<Preview>();
    mocks.preview.mockReturnValueOnce(pendingPreview.promise);
    const refreshed = deferred<SearchResult>();
    mocks.search.mockReturnValueOnce(refreshed.promise);
    render(<PickerHarness />);

    await enterQuery("先预览企业");
    fireEvent.click(
      screen.getByRole("button", { name: /先预览企业有限公司/ }),
    );
    await flushMicrotasks();
    expect(liveStatus()).toHaveTextContent(
      "正在读取企业可信预览",
    );

    fireEvent.keyDown(searchbox(), {
      key: "Enter",
      code: "Enter",
    });
    await flushMicrotasks();
    expect(liveStatus()).toHaveTextContent("正在搜索企业");

    await act(async () => {
      pendingPreview.resolve(
        preview("preview-then-search", {
          name: "晚到预览企业有限公司",
        }),
      );
    });

    expect(liveStatus()).toHaveTextContent("正在搜索企业");
    expect(
      screen.queryByText("晚到预览企业有限公司"),
    ).not.toBeInTheDocument();
    expect(selectedValue()).toEqual(
      createEmptyEnterpriseCustomerSelection(),
    );

    await act(async () => {
      refreshed.resolve(
        searchResult([
          candidate(
            "preview-then-search",
            "先预览企业有限公司",
            RELATIONS.NEW,
          ),
        ]),
      );
    });
    expect(liveStatus()).toHaveTextContent("检索完成");
  });

  it("后发搜索先返回时，晚到的旧预览不能覆盖搜索结果或父级状态", async () => {
    mocks.search.mockResolvedValueOnce(
      searchResult([
        candidate("old-preview", "旧预览企业有限公司", RELATIONS.NEW),
      ]),
    );
    const pendingPreview = deferred<Preview>();
    mocks.preview.mockReturnValueOnce(pendingPreview.promise);
    const refreshed = deferred<SearchResult>();
    mocks.search.mockReturnValueOnce(refreshed.promise);
    const onValueChange = vi.fn();
    render(<PickerHarness onValueChange={onValueChange} />);

    await enterQuery("并发旧预览企业");
    fireEvent.click(
      screen.getByRole("button", { name: /旧预览企业有限公司/ }),
    );
    await flushMicrotasks();

    fireEvent.keyDown(searchbox(), {
      key: "Enter",
      code: "Enter",
    });
    await flushMicrotasks();

    await act(async () => {
      refreshed.resolve(searchResult([]));
    });
    expect(liveStatus()).toHaveTextContent("未找到匹配企业");

    await act(async () => {
      pendingPreview.resolve(
        preview("old-preview", {
          name: "晚到旧预览企业有限公司",
          relation: RELATIONS.REUSE,
        }),
      );
    });

    expect(liveStatus()).toHaveTextContent("未找到匹配企业");
    expect(
      screen.queryByText("晚到旧预览企业有限公司"),
    ).not.toBeInTheDocument();
    expect(selectedValue()).toEqual(
      createEmptyEnterpriseCustomerSelection(),
    );
    expect(
      onValueChange.mock.calls.every(
        ([nextValue]) =>
          (nextValue as EnterpriseCustomerPickerValue).enterpriseId ===
          null,
      ),
    ).toBe(true);
  });

  it("搜索请求晚于 unmount 返回时不更新已卸载组件", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const pending = deferred<SearchResult>();
    mocks.search.mockReturnValueOnce(pending.promise);
    const { unmount } = render(<PickerHarness />);

    await enterQuery("卸载搜索");
    unmount();
    await act(async () => {
      pending.resolve(
        searchResult([
          candidate("unmounted-search", "卸载企业有限公司", RELATIONS.NEW),
        ]),
      );
    });

    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it("预览请求晚于 unmount 返回时不更新已卸载组件", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    mocks.search.mockResolvedValueOnce(
      searchResult([
        candidate("unmounted-preview", "卸载预览企业有限公司", RELATIONS.NEW),
      ]),
    );
    const pendingPreview = deferred<Preview>();
    mocks.preview.mockReturnValueOnce(pendingPreview.promise);
    const { unmount } = render(<PickerHarness />);

    await enterQuery("卸载预览企业");
    fireEvent.click(
      screen.getByRole("button", { name: /卸载预览企业有限公司/ }),
    );
    await flushMicrotasks();
    unmount();
    await act(async () => {
      pendingPreview.resolve(preview("unmounted-preview"));
    });

    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it("无企业档案权限时不渲染搜索框并显示明确限制", () => {
    render(<PickerHarness canSearchEnterprise={false} />);

    expect(
      screen.queryByRole("searchbox", { name: "搜索企业" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText("当前账号无企业档案检索权限，请选择个人客户。"),
    ).toBeVisible();
    expect(mocks.search).not.toHaveBeenCalled();
  });
});
