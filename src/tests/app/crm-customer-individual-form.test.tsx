import { useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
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
  createCustomer: vi.fn(),
  previewEnterprise: vi.fn(),
  refresh: vi.fn(),
  push: vi.fn(),
  searchEnterprise: vi.fn(),
  searchIndividual: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: mocks.push,
    refresh: mocks.refresh,
  }),
}));

vi.mock("@/server/crm/customer-entry/actions", () => ({
  createSalesCustomerWithLeadAction: mocks.createCustomer,
  previewSalesEnterpriseCandidateAction: mocks.previewEnterprise,
  searchSalesEnterpriseCandidatesAction: mocks.searchEnterprise,
  searchSalesIndividualDuplicatesAction: mocks.searchIndividual,
}));

import {
  IndividualCustomerForm,
  createEmptyIndividualCustomerSelection,
  toIndividualCustomerSubmitFields,
  type IndividualCustomerFormValue,
  type IndividualCustomerSubmitFields,
} from "@/app/(app)/crm/customers/new/_components/individual-customer-form";
import { SalesCustomerCreatePage } from "@/app/(app)/crm/customers/new/_components/sales-customer-create-page";

type IndividualDuplicate = {
  id: string;
  displayName: string;
  matchStrength: "STRONG" | "WEAK";
  relation: CustomerRelation;
};

type IndividualSearchResult = {
  items: IndividualDuplicate[];
};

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

function duplicate(
  id: string,
  displayName: string,
  matchStrength: "STRONG" | "WEAK",
  relation: CustomerRelation,
  overrides: Record<string, unknown> = {},
): IndividualDuplicate & Record<string, unknown> {
  return {
    id,
    displayName,
    matchStrength,
    relation,
    ...overrides,
  };
}

function result(items: IndividualDuplicate[]): IndividualSearchResult {
  return { items };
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

function FormHarness({
  initialValue = createEmptyIndividualCustomerSelection(),
  onValueChange,
  submitError,
}: {
  initialValue?: IndividualCustomerFormValue;
  onValueChange?: (value: IndividualCustomerFormValue) => void;
  submitError?: string | null;
}) {
  const [value, setValue] = useState(initialValue);
  return (
    <>
      <IndividualCustomerForm
        value={value}
        submitError={submitError}
        onValueChange={(nextValue) => {
          setValue(nextValue);
          onValueChange?.(nextValue);
        }}
      />
      <pre data-testid="individual-selection-value">
        {JSON.stringify(value)}
      </pre>
    </>
  );
}

function selectionValue() {
  return JSON.parse(
    screen.getByTestId("individual-selection-value").textContent ?? "{}",
  ) as IndividualCustomerFormValue;
}

function nameInput() {
  return screen.getByRole("textbox", { name: /姓名/ });
}

function phoneInput() {
  return screen.getByRole("textbox", { name: /手机号/ });
}

function liveStatus() {
  return screen.getByRole("status");
}

async function enterIdentity(name: string, phone = "13800000000") {
  fireEvent.change(nameInput(), { target: { value: name } });
  fireEvent.change(phoneInput(), { target: { value: phone } });
  await advance(300);
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  mocks.searchIndividual.mockResolvedValue(result([]));
  mocks.searchEnterprise.mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    pageSize: 30,
    atLimit: false,
  });
  mocks.previewEnterprise.mockResolvedValue(null);
});

afterEach(() => {
  cleanup();
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("个人客户录入与重复客户确认", () => {
  it("使用可见标签和可访问的姓名、手机号输入属性", () => {
    render(<FormHarness />);

    expect(
      screen.getByRole("group", { name: "个人客户信息" }),
    ).toBeVisible();
    for (const label of [
      "姓名",
      "手机号",
      "性别",
      "地址",
      "备注",
    ]) {
      expect(screen.getByText(label)).toBeVisible();
    }

    expect(nameInput()).toHaveAttribute("autocomplete", "name");
    expect(nameInput()).toBeRequired();
    expect(phoneInput()).toHaveAttribute("type", "tel");
    expect(phoneInput()).toHaveAttribute("inputmode", "tel");
    expect(phoneInput()).toHaveAttribute("autocomplete", "tel");
    expect(phoneInput()).toBeRequired();
    expect(
      screen.getByRole("combobox", { name: /性别/ }),
    ).toBeVisible();
    expect(
      screen.getByRole("textbox", { name: /地址/ }),
    ).toBeVisible();
    expect(
      screen.getByRole("textbox", { name: /备注/ }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /提交|创建客户/ }),
    ).not.toBeInTheDocument();
  });

  it.each([
    "13800000000 ext123",
    "13800000000 转123",
    "13800000000 (123)",
    "13800000000-123",
    "13800000000 123",
    "138 0000 0000 123",
  ])("个人手机号扩展形式显示内联错误且不发起查重：%s", async (phone) => {
    render(<FormHarness />);

    fireEvent.change(nameInput(), {
      target: { value: "扩展号客户" },
    });
    fireEvent.change(phoneInput(), { target: { value: phone } });
    fireEvent.blur(phoneInput());

    expect(screen.getByText("请填写有效手机号")).toBeVisible();
    expect(phoneInput()).toHaveAttribute("aria-invalid", "true");
    expect(selectionValue().submissionState).toBe("INCOMPLETE");
    await advance(300);
    expect(mocks.searchIndividual).not.toHaveBeenCalled();
  });

  it("个人分组手机号以共享主号码规范值发起查重", async () => {
    render(<FormHarness />);

    fireEvent.change(nameInput(), {
      target: { value: "分组手机号" },
    });
    fireEvent.change(phoneInput(), {
      target: { value: "138 0000 0000" },
    });
    await advance(300);

    expect(phoneInput()).toHaveAttribute("aria-invalid", "false");
    expect(mocks.searchIndividual).toHaveBeenCalledWith({
      name: "分组手机号",
      phone: "13800000000",
    });
  });

  it.each([
    "1380000000",
    "138 000 0000",
    "138-000-0000",
    "+86 138 000 0000",
    "138000000000",
    "141555526710",
  ])("非真实手机号结构显示内联错误且不发起查重：%s", async (phone) => {
    render(<FormHarness />);

    fireEvent.change(nameInput(), {
      target: { value: "无效号码客户" },
    });
    fireEvent.change(phoneInput(), {
      target: { value: phone },
    });
    fireEvent.blur(phoneInput());

    expect(screen.getByText("请填写有效手机号")).toBeVisible();
    expect(phoneInput()).toHaveAttribute("aria-invalid", "true");
    expect(selectionValue().submissionState).toBe("INCOMPLETE");
    await advance(300);
    expect(mocks.searchIndividual).not.toHaveBeenCalled();
  });

  it("性别、地址与备注写入统一的 Task13 值契约", () => {
    render(<FormHarness />);

    fireEvent.change(nameInput(), { target: { value: "张三" } });
    fireEvent.change(phoneInput(), {
      target: { value: "13800000000" },
    });
    fireEvent.change(
      screen.getByRole("combobox", { name: /性别/ }),
      { target: { value: "FEMALE" } },
    );
    fireEvent.change(screen.getByRole("textbox", { name: /地址/ }), {
      target: { value: "深圳市南山区" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: /备注/ }), {
      target: { value: "希望工作日联系" },
    });

    expect(selectionValue()).toMatchObject({
      name: "张三",
      phone: "13800000000",
      gender: "FEMALE",
      address: "深圳市南山区",
      notes: "希望工作日联系",
      existingClientId: null,
      confirmPossibleDuplicate: false,
      selectedRelation: null,
    });
  });

  it("Task13 提交投影只返回 schema 字段，不携带 UI 状态或 leadId", () => {
    const fields: IndividualCustomerSubmitFields =
      toIndividualCustomerSubmitFields({
        ...createEmptyIndividualCustomerSelection(),
        name: "张三",
        phone: "13800000000",
        address: "深圳市南山区",
        gender: "FEMALE",
        notes: "希望工作日联系",
        confirmPossibleDuplicate: true,
      });

    expect(Object.keys(fields).sort()).toEqual(
      [
        "name",
        "phone",
        "address",
        "gender",
        "notes",
        "existingClientId",
        "confirmPossibleDuplicate",
      ].sort(),
    );
    expect(fields).not.toHaveProperty("selectedRelation");
    expect(fields).not.toHaveProperty("submissionState");
    expect(fields).not.toHaveProperty("leadId");
    expect(JSON.stringify(fields)).not.toContain(
      "cmcrmlead000000000001",
    );
  });

  it("Task13 投影保留 ID 一致的已有客户且不携带关系对象", () => {
    const fields = toIndividualCustomerSubmitFields({
      ...createEmptyIndividualCustomerSelection(),
      name: "王五",
      phone: "13800000000",
      existingClientId: "cmcrmclient000000000002",
      selectedRelation: {
        status: "OWN_OPEN",
        clientId: "cmcrmclient000000000002",
        leadId: "cmcrmlead000000000001",
      },
      submissionState: "READY_EXISTING",
    });

    expect(fields).toMatchObject({
      existingClientId: "cmcrmclient000000000002",
      confirmPossibleDuplicate: false,
    });
    expect(Object.keys(fields)).not.toContain("selectedRelation");
    expect(Object.keys(fields)).not.toContain("leadId");
  });

  it("Task13 投影遇到 ID 不一致时不提交已有客户或陈旧确认", () => {
    const fields = toIndividualCustomerSubmitFields({
      ...createEmptyIndividualCustomerSelection(),
      name: "李雷",
      phone: "13800000000",
      existingClientId: "cmcrmclient000000000001",
      confirmPossibleDuplicate: true,
      selectedRelation: {
        status: "REUSE",
        clientId: "cmcrmclient000000000099",
      },
      submissionState: "BLOCKED",
    });

    expect(fields.existingClientId).toBeNull();
    expect(fields.confirmPossibleDuplicate).toBe(false);
    expect(JSON.stringify(fields)).not.toContain(
      "cmcrmclient000000000099",
    );
  });

  it("Task13 投影拒绝运行时漂移出的不安全关系状态", () => {
    const fields = toIndividualCustomerSubmitFields({
      ...createEmptyIndividualCustomerSelection(),
      name: "赵六",
      phone: "13800000000",
      existingClientId: "cmcrmclient000000000003",
      confirmPossibleDuplicate: true,
      selectedRelation: {
        status: "OTHER_OPEN",
        clientId: "cmcrmclient000000000003",
      } as unknown as IndividualCustomerFormValue["selectedRelation"],
      submissionState: "BLOCKED",
    });

    expect(fields.existingClientId).toBeNull();
    expect(fields.confirmPossibleDuplicate).toBe(false);
  });

  it("Task13 投影遇到已有 ID 但缺少关系时清空 ID 并禁止降级确认", () => {
    const fields = toIndividualCustomerSubmitFields({
      ...createEmptyIndividualCustomerSelection(),
      name: "周七",
      phone: "13800000000",
      existingClientId: "cmcrmclient000000000004",
      confirmPossibleDuplicate: true,
      selectedRelation: null,
      submissionState: "BLOCKED",
    });

    expect(fields.existingClientId).toBeNull();
    expect(fields.confirmPossibleDuplicate).toBe(false);
  });

  it("必填错误显示在字段下方并建立 aria-invalid 与描述关联", () => {
    render(<FormHarness />);

    fireEvent.blur(nameInput());
    fireEvent.blur(phoneInput());

    expect(screen.getByText("请填写姓名")).toBeVisible();
    expect(screen.getByText("请填写手机号")).toBeVisible();
    expect(nameInput()).toHaveAttribute("aria-invalid", "true");
    expect(phoneInput()).toHaveAttribute("aria-invalid", "true");

    const nameDescription = nameInput().getAttribute("aria-describedby");
    const phoneDescription = phoneInput().getAttribute("aria-describedby");
    expect(nameDescription).toBeTruthy();
    expect(phoneDescription).toBeTruthy();
    expect(document.getElementById(nameDescription!)).toHaveTextContent(
      "请填写姓名",
    );
    expect(document.getElementById(phoneDescription!)).toHaveTextContent(
      "请填写手机号",
    );

    fireEvent.change(nameInput(), { target: { value: "张三" } });
    fireEvent.change(phoneInput(), {
      target: { value: "13800000000" },
    });
    expect(screen.queryByText("请填写姓名")).not.toBeInTheDocument();
    expect(screen.queryByText("请填写手机号")).not.toBeInTheDocument();
  });

  it("姓名或手机号输入停顿 300ms 后才查重，并显示加载与空结果状态", async () => {
    const pending = deferred<IndividualSearchResult>();
    mocks.searchIndividual.mockReturnValueOnce(pending.promise);
    render(<FormHarness />);

    fireEvent.change(nameInput(), { target: { value: "张三" } });
    expect(liveStatus()).toHaveTextContent("等待输入停顿后检查重复客户");
    expect(liveStatus()).toHaveAttribute("aria-live", "polite");
    expect(
      within(screen.getByRole("form", { name: /个人客户/ })).getAllByRole(
        "status",
      ),
    ).toHaveLength(1);

    await advance(299);
    expect(mocks.searchIndividual).not.toHaveBeenCalled();
    await advance(1);
    await flushMicrotasks();

    expect(mocks.searchIndividual).toHaveBeenCalledOnce();
    expect(mocks.searchIndividual).toHaveBeenCalledWith({ name: "张三" });
    expect(liveStatus()).toHaveTextContent("正在检查重复客户");

    await act(async () => {
      pending.resolve(result([]));
    });
    expect(liveStatus()).toHaveTextContent(
      "未发现匹配客户，可继续填写客户信息",
    );
  });

  it("空姓名或无效手机号不调用查重 action", async () => {
    render(<FormHarness />);

    await advance(1000);
    expect(mocks.searchIndividual).not.toHaveBeenCalled();

    fireEvent.change(phoneInput(), { target: { value: "abc" } });
    await advance(1000);
    expect(mocks.searchIndividual).not.toHaveBeenCalled();
  });

  it("后发请求先返回时，旧请求不能覆盖最新重复结果", async () => {
    const first = deferred<IndividualSearchResult>();
    const second = deferred<IndividualSearchResult>();
    mocks.searchIndividual
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    render(<FormHarness />);

    fireEvent.change(nameInput(), { target: { value: "旧查询" } });
    await advance(300);
    fireEvent.change(nameInput(), { target: { value: "新查询" } });
    await advance(300);
    expect(mocks.searchIndividual).toHaveBeenCalledTimes(2);

    await act(async () => {
      second.resolve(
        result([
          duplicate("new", "新*", "WEAK", RELATIONS.REUSE),
        ]),
      );
    });
    expect(screen.getByText("新*")).toBeVisible();

    await act(async () => {
      first.resolve(
        result([
          duplicate("old", "旧*", "WEAK", RELATIONS.REUSE),
        ]),
      );
    });
    expect(screen.queryByText("旧*")).not.toBeInTheDocument();
    expect(screen.getByText("新*")).toBeVisible();
  });

  it.each([
    {
      label: "可信 ACTION_ERROR digest",
      error: flightError("查重服务暂不可用"),
      expected: "查重失败：查重服务暂不可用",
      raw: "Minified React error #441",
    },
    {
      label: "无 digest 的 minified runtime error",
      error: new Error("Minified React error #441"),
      expected: "个人客户查重失败，请稍后重试",
      raw: "Minified React error #441",
    },
    {
      label: "网络错误",
      error: new TypeError("Failed to fetch"),
      expected: "个人客户查重失败，请稍后重试",
      raw: "Failed to fetch",
    },
    {
      label: "普通英文运行时错误",
      error: new Error("Unexpected server failure"),
      expected: "个人客户查重失败，请稍后重试",
      raw: "Unexpected server failure",
    },
  ])(
    "查重错误：$label 仅显示可信中文",
    async ({ error, expected, raw }) => {
      mocks.searchIndividual.mockRejectedValueOnce(error);
      render(<FormHarness />);

      await enterIdentity("张三");
      await flushMicrotasks();

      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(
        within(screen.getByRole("form", { name: /个人客户/ })).getAllByRole(
          "status",
        ),
      ).toHaveLength(1);
      expect(liveStatus()).toHaveTextContent(expected);
      expect(screen.queryByText(raw)).not.toBeInTheDocument();
      expect(selectionValue().submissionState).toBe("BLOCKED");
    },
  );

  it("搜索失败提供重试查重并复用有效条件", async () => {
    const retry = deferred<IndividualSearchResult>();
    mocks.searchIndividual
      .mockRejectedValueOnce(flightError("查重服务暂不可用"))
      .mockReturnValueOnce(retry.promise);
    render(<FormHarness />);

    await enterIdentity("张三");
    await flushMicrotasks();

    const retryButton = screen.getByRole("button", {
      name: "重试查重",
    });
    expect(retryButton).toHaveAttribute("type", "button");
    expect(retryButton.className).toContain("min-h-11");

    fireEvent.click(retryButton);
    await flushMicrotasks();

    expect(mocks.searchIndividual).toHaveBeenCalledTimes(2);
    expect(mocks.searchIndividual).toHaveBeenLastCalledWith({
      name: "张三",
      phone: "13800000000",
    });
    expect(nameInput()).toHaveFocus();
    expect(liveStatus()).toHaveTextContent("正在重试重复客户查重");

    await act(async () => {
      retry.resolve(result([]));
    });
    expect(liveStatus()).toHaveTextContent(
      "未发现匹配客户，可继续填写客户信息",
    );
    expect(
      screen.queryByRole("button", { name: "重试查重" }),
    ).not.toBeInTheDocument();
  });

  it("仅手机号有效时重试查重聚焦手机号", async () => {
    mocks.searchIndividual.mockRejectedValueOnce(
      flightError("查重服务暂不可用"),
    );
    render(<FormHarness />);

    fireEvent.change(phoneInput(), {
      target: { value: "13800000000" },
    });
    await advance(300);
    await flushMicrotasks();

    fireEvent.click(
      screen.getByRole("button", { name: "重试查重" }),
    );
    await flushMicrotasks();

    expect(mocks.searchIndividual).toHaveBeenLastCalledWith({
      phone: "13800000000",
    });
    expect(phoneInput()).toHaveFocus();
  });

  it("强重复必须选择已有客户，不能通过仍按新客户创建绕过", async () => {
    mocks.searchIndividual.mockResolvedValueOnce(
      result([
        duplicate(
          "cmcrmclient000000000001",
          "陈*",
          "STRONG",
          RELATIONS.REUSE,
        ),
      ]),
    );
    render(<FormHarness />);

    await enterIdentity("陈晨");

    expect(
      screen.getByText(/姓名和手机号均匹配已有客户/),
    ).toBeVisible();
    expect(
      screen.queryByRole("checkbox", {
        name: "仍按新客户创建",
      }),
    ).not.toBeInTheDocument();
    expect(selectionValue()).toMatchObject({
      existingClientId: null,
      confirmPossibleDuplicate: false,
      selectedRelation: null,
      submissionState: "STRONG_DUPLICATE",
    });

    const candidate = screen.getByRole("radio", { name: /陈\*/ });
    expect(candidate.closest("label")?.className).toContain("min-h-11");
    fireEvent.click(candidate);

    expect(selectionValue()).toMatchObject({
      existingClientId: "cmcrmclient000000000001",
      confirmPossibleDuplicate: false,
      selectedRelation: RELATIONS.REUSE,
      submissionState: "READY_EXISTING",
    });
  });

  it("弱 REUSE 只显示可能重复提示，不能选择已有客户", async () => {
    mocks.searchIndividual.mockResolvedValueOnce(
      result([
        duplicate("weak-reuse", "张*", "WEAK", RELATIONS.REUSE),
      ]),
    );
    render(<FormHarness />);

    await enterIdentity("张三");

    expect(screen.getByText("可能重复")).toBeVisible();
    expect(
      screen.queryByRole("radio", { name: /张\*/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("已有客户档案"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText("仅供查重提示，不会复用或继续跟进此客户"),
    ).toBeVisible();
    const confirmation = screen.getByRole("checkbox", {
      name: "仍按新客户创建",
    });
    expect(confirmation).not.toBeChecked();
    expect(confirmation.closest("label")?.className).toContain("min-h-11");
    expect(selectionValue()).toMatchObject({
      existingClientId: null,
      confirmPossibleDuplicate: false,
      submissionState: "WEAK_DUPLICATE",
    });

    fireEvent.click(confirmation);
    expect(selectionValue()).toMatchObject({
      existingClientId: null,
      confirmPossibleDuplicate: true,
      selectedRelation: null,
      submissionState: "READY_NEW",
    });
  });

  it("弱 REUSE 点击确认仍不产生 existingClientId 或关系选择", async () => {
    mocks.searchIndividual.mockResolvedValueOnce(
      result([
        duplicate(
          "cmcrmclient000000000001",
          "李*",
          "WEAK",
          RELATIONS.REUSE,
        ),
      ]),
    );
    render(<FormHarness />);

    await enterIdentity("李雷");
    fireEvent.click(
      screen.getByRole("checkbox", { name: "仍按新客户创建" }),
    );
    expect(selectionValue()).toMatchObject({
      existingClientId: null,
      confirmPossibleDuplicate: true,
      selectedRelation: null,
      submissionState: "READY_NEW",
    });
  });

  it("候选 ID 与关系 clientId 不一致时阻断提交状态", async () => {
    mocks.searchIndividual.mockResolvedValueOnce(
      result([
        duplicate(
          "candidate-dto-id",
          "吴*",
          "STRONG",
          RELATIONS.REUSE,
        ),
      ]),
    );
    render(<FormHarness />);

    await enterIdentity("吴强");
    fireEvent.click(
      screen.getByRole("radio", { name: /吴\*/ }),
    );

    expect(selectionValue()).toMatchObject({
      existingClientId: "candidate-dto-id",
      confirmPossibleDuplicate: false,
      selectedRelation: RELATIONS.REUSE,
      submissionState: "BLOCKED",
    });
  });

  it("强本人开放机会显示继续跟进并保存 clientId 与 leadId", async () => {
    mocks.searchIndividual.mockResolvedValueOnce(
      result([
        duplicate(
          "cmcrmclient000000000002",
          "王*",
          "STRONG",
          RELATIONS.OWN_OPEN,
        ),
      ]),
    );
    render(<FormHarness />);

    await enterIdentity("王五");
    expect(screen.getByText("继续跟进")).toBeVisible();
    fireEvent.click(
      screen.getByRole("radio", { name: /王\*.*继续跟进/ }),
    );

    expect(selectionValue()).toMatchObject({
      existingClientId: "cmcrmclient000000000002",
      selectedRelation: {
        status: "OWN_OPEN",
        clientId: "cmcrmclient000000000002",
        leadId: "cmcrmlead000000000001",
      },
      submissionState: "READY_EXISTING",
    });
  });

  it("弱本人开放机会不显示继续跟进，也不写入 leadId 或父级选择", async () => {
    mocks.searchIndividual.mockResolvedValueOnce(
      result([
        duplicate(
          "cmcrmclient000000000002",
          "王*",
          "WEAK",
          RELATIONS.OWN_OPEN,
        ),
      ]),
    );
    render(<FormHarness />);

    await enterIdentity("王五");

    expect(screen.getByText("可能重复")).toBeVisible();
    expect(screen.queryByText("继续跟进")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("radio", { name: /王\*/ }),
    ).not.toBeInTheDocument();
    expect(selectionValue()).toMatchObject({
      existingClientId: null,
      selectedRelation: null,
      submissionState: "WEAK_DUPLICATE",
    });
    expect(JSON.stringify(selectionValue())).not.toContain(
      "cmcrmlead000000000001",
    );

    fireEvent.click(
      screen.getByRole("checkbox", { name: "仍按新客户创建" }),
    );
    expect(selectionValue()).toMatchObject({
      existingClientId: null,
      confirmPossibleDuplicate: true,
      selectedRelation: null,
      submissionState: "READY_NEW",
    });
    expect(JSON.stringify(selectionValue())).not.toContain(
      "cmcrmlead000000000001",
    );
  });

  it("混合 STRONG 与 WEAK 时仅强候选可选，确认不能绕过强重复", async () => {
    mocks.searchIndividual.mockResolvedValueOnce(
      result([
        duplicate(
          "cmcrmclient000000000001",
          "陈*",
          "STRONG",
          RELATIONS.REUSE,
        ),
        duplicate(
          "cmcrmclient000000000009",
          "张*",
          "WEAK",
          RELATIONS.REUSE,
        ),
      ]),
    );
    render(<FormHarness />);

    await enterIdentity("陈晨");

    expect(
      screen.getByRole("radio", { name: /陈\*/ }),
    ).toBeEnabled();
    expect(
      screen.queryByRole("radio", { name: /张\*/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("checkbox", { name: "仍按新客户创建" }),
    ).not.toBeInTheDocument();
    expect(selectionValue().submissionState).toBe("STRONG_DUPLICATE");

    fireEvent.click(
      screen.getByRole("radio", { name: /陈\*/ }),
    );
    expect(selectionValue()).toMatchObject({
      existingClientId: "cmcrmclient000000000001",
      confirmPossibleDuplicate: false,
      selectedRelation: RELATIONS.REUSE,
      submissionState: "READY_EXISTING",
    });
  });

  it("已存在的弱重复确认状态遇到强结果也不能绕过", async () => {
    mocks.searchIndividual.mockResolvedValueOnce(
      result([
        duplicate(
          "cmcrmclient000000000001",
          "陈*",
          "STRONG",
          RELATIONS.REUSE,
        ),
        duplicate(
          "cmcrmclient000000000009",
          "张*",
          "WEAK",
          RELATIONS.REUSE,
        ),
      ]),
    );
    render(
      <FormHarness
        initialValue={{
          ...createEmptyIndividualCustomerSelection(),
          name: "陈晨",
          phone: "13800000000",
          confirmPossibleDuplicate: true,
          submissionState: "READY_NEW",
        }}
      />,
    );

    await advance(300);
    await flushMicrotasks();

    expect(
      screen.queryByRole("checkbox", { name: "仍按新客户创建" }),
    ).not.toBeInTheDocument();
    expect(selectionValue().submissionState).toBe(
      "STRONG_DUPLICATE",
    );
    expect(selectionValue().existingClientId).toBeNull();
    expect(selectionValue().confirmPossibleDuplicate).toBe(false);
  });

  it("强 OPEN_OTHER 候选不可选择时进入 BLOCKED", async () => {
    mocks.searchIndividual.mockResolvedValueOnce(
      result([
        duplicate(
          "strong-other",
          "赵*",
          "STRONG",
          RELATIONS.OTHER_OPEN,
        ),
      ]),
    );
    render(<FormHarness />);

    await enterIdentity("赵六", "13900000000");

    expect(
      screen.queryByRole("radio", { name: /赵\*/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("checkbox", { name: "仍按新客户创建" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(
        "匹配到已有客户，但当前状态无法继续，请联系管理员/销售负责人",
        { selector: "p:not(.sr-only)" },
      ),
    ).toBeVisible();
    expect(selectionValue().submissionState).toBe("BLOCKED");
  });

  it.each(["INACTIVE", "MULTIPLE_CLIENTS"] as const)(
    "强 %s 候选不可选择时进入 BLOCKED",
    async (status) => {
      mocks.searchIndividual.mockResolvedValueOnce(
        result([
          duplicate(
            `strong-${status.toLowerCase()}`,
            "孙*",
            "STRONG",
            RELATIONS[status],
          ),
        ]),
      );
      render(<FormHarness />);

      await enterIdentity("孙十");

      expect(
        screen.getByText(
          "匹配到已有客户，但当前状态无法继续，请联系管理员/销售负责人",
          { selector: "p:not(.sr-only)" },
        ),
      ).toBeVisible();
      expect(
        screen.queryByRole("radio", { name: /孙\*/ }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("checkbox", { name: "仍按新客户创建" }),
      ).not.toBeInTheDocument();
      expect(selectionValue().submissionState).toBe("BLOCKED");
    },
  );

  it("混合可选与不可选强候选时仍要求选择可用的强候选", async () => {
    mocks.searchIndividual.mockResolvedValueOnce(
      result([
        duplicate(
          "cmcrmclient000000000001",
          "陈*",
          "STRONG",
          RELATIONS.REUSE,
        ),
        duplicate(
          "strong-other-mixed",
          "赵*",
          "STRONG",
          RELATIONS.OTHER_OPEN,
        ),
      ]),
    );
    render(<FormHarness />);

    await enterIdentity("陈晨");

    expect(
      screen.getByRole("radio", { name: /陈\*/ }),
    ).toBeEnabled();
    expect(
      screen.queryByRole("radio", { name: /赵\*/ }),
    ).not.toBeInTheDocument();
    expect(selectionValue().submissionState).toBe("STRONG_DUPLICATE");
  });

  it("弱候选与不可用强候选混合时不显示弱确认路径", async () => {
    mocks.searchIndividual.mockResolvedValueOnce(
      result([
        duplicate(
          "strong-other-with-weak",
          "赵*",
          "STRONG",
          RELATIONS.OTHER_OPEN,
        ),
        duplicate("weak-with-strong", "张*", "WEAK", RELATIONS.REUSE),
      ]),
    );
    render(<FormHarness />);

    await enterIdentity("赵六");

    expect(
      screen.getByText(
        "匹配到已有客户，但当前状态无法继续，请联系管理员/销售负责人",
        { selector: "p:not(.sr-only)" },
      ),
    ).toBeVisible();
    expect(
      screen.queryByRole("checkbox", { name: "仍按新客户创建" }),
    ).not.toBeInTheDocument();
    expect(selectionValue().submissionState).toBe("BLOCKED");
  });

  it("他人开放机会不可选、不可新建且不显示负责人或额外 PII", async () => {
    mocks.searchIndividual.mockResolvedValueOnce(
      result([
        duplicate(
          "other-open",
          "赵*",
          "WEAK",
          RELATIONS.OTHER_OPEN,
          {
            ownerName: "不应显示的销售甲",
            fullName: "赵敏感全名",
            phone: "13812345678",
          },
        ),
      ]),
    );
    render(<FormHarness />);

    await enterIdentity("赵六", "13900000000");

    expect(
      screen.queryByRole("radio", { name: /赵\*/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("继续跟进")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("checkbox", { name: "仍按新客户创建" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("不应显示的销售甲")).not.toBeInTheDocument();
    expect(screen.queryByText("赵敏感全名")).not.toBeInTheDocument();
    expect(screen.queryByText("13812345678")).not.toBeInTheDocument();
    expect(selectionValue().submissionState).toBe("BLOCKED");
  });

  it.each(["INACTIVE", "MULTIPLE_CLIENTS"] as const)(
    "%s 重复结果安全阻断新建",
    async (status) => {
      mocks.searchIndividual.mockResolvedValueOnce(
        result([
          duplicate(
            status.toLowerCase(),
            "钱*",
            "WEAK",
            RELATIONS[status],
          ),
        ]),
      );
      render(<FormHarness />);

      await enterIdentity("钱七");

      expect(
        screen.getByText(
          "当前结果包含不可用客户档案，不能通过新建客户绕过。",
        ),
      ).toBeVisible();
      expect(
        screen.queryByRole("radio", { name: /钱\*/ }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("checkbox", { name: "仍按新客户创建" }),
      ).not.toBeInTheDocument();
      expect(selectionValue().submissionState).toBe("BLOCKED");
    },
  );

  it("选中已有客户后修改身份字段会清除陈旧选择，但保留基础字段", async () => {
    mocks.searchIndividual.mockResolvedValueOnce(
      result([
        duplicate(
          "cmcrmclient000000000001",
          "周*",
          "STRONG",
          RELATIONS.REUSE,
        ),
      ]),
    );
    render(<FormHarness />);

    await enterIdentity("周杰");
    fireEvent.click(
      screen.getByRole("radio", { name: /周\*/ }),
    );
    fireEvent.change(screen.getByRole("textbox", { name: /地址/ }), {
      target: { value: "深圳市南山区" },
    });
    expect(selectionValue()).toMatchObject({
      existingClientId: "cmcrmclient000000000001",
      address: "深圳市南山区",
    });

    fireEvent.change(phoneInput(), {
      target: { value: "13700000000" },
    });

    expect(selectionValue()).toMatchObject({
      name: "周杰",
      phone: "13700000000",
      address: "深圳市南山区",
      existingClientId: null,
      confirmPossibleDuplicate: false,
      selectedRelation: null,
    });
  });

  it("提交错误摘要使用 alert 并接收焦点", () => {
    const { rerender } = render(
      <FormHarness submitError={null} />,
    );

    rerender(<FormHarness submitError="网络暂时不可用，请稍后重试" />);

    const summary = screen.getByRole("alert");
    expect(summary).toHaveTextContent(
      "保存失败：网络暂时不可用，请稍后重试",
    );
    expect(summary).toHaveAttribute("tabindex", "-1");
    expect(summary).toHaveFocus();
  });

  it("卸载时清除防抖定时器，不再发起已取消的查重请求", async () => {
    const { unmount } = render(<FormHarness />);

    fireEvent.change(nameInput(), { target: { value: "卸载前输入" } });
    await advance(100);
    unmount();
    await advance(1000);

    expect(mocks.searchIndividual).not.toHaveBeenCalled();
  });

  it("查重请求晚于卸载返回时不更新已卸载组件", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const pending = deferred<IndividualSearchResult>();
    mocks.searchIndividual.mockReturnValueOnce(pending.promise);
    const { unmount } = render(<FormHarness />);

    fireEvent.change(nameInput(), { target: { value: "卸载搜索" } });
    await advance(300);
    expect(mocks.searchIndividual).toHaveBeenCalledOnce();
    unmount();

    await act(async () => {
      pending.resolve(
        result([
          duplicate("unmounted", "卸*", "WEAK", RELATIONS.REUSE),
        ]),
      );
    });

    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });
});

describe("企业/个人客户类型切换", () => {
  async function switchToIndividual() {
    fireEvent.click(screen.getByRole("radio", { name: "个人客户" }));
  }

  async function switchToEnterprise() {
    fireEvent.click(screen.getByRole("radio", { name: "企业客户" }));
  }

  it("切换类型会清除强重复的已有客户选择，但保留字段草稿", async () => {
    mocks.searchIndividual.mockResolvedValue(
      result([
        duplicate("switch-existing", "孙*", "STRONG", RELATIONS.REUSE),
      ]),
    );
    render(<SalesCustomerCreatePage canSearchEnterprise />);

    await switchToIndividual();
    await enterIdentity("孙八");
    fireEvent.click(
      screen.getByRole("radio", { name: /孙\*.*已有客户档案/ }),
    );
    expect(
      screen.getByRole("radio", { name: /孙\*.*已有客户档案/ }),
    ).toBeChecked();

    await switchToEnterprise();
    await switchToIndividual();

    expect(nameInput()).toHaveValue("孙八");
    expect(phoneInput()).toHaveValue("13800000000");
    await advance(300);
    expect(
      screen.getByRole("radio", { name: /孙\*.*已有客户档案/ }),
    ).not.toBeChecked();
  });

  it("切换类型会清除弱重复的新客户确认，但保留字段草稿", async () => {
    mocks.searchIndividual.mockResolvedValue(
      result([
        duplicate("switch-weak", "周*", "WEAK", RELATIONS.REUSE),
      ]),
    );
    render(<SalesCustomerCreatePage canSearchEnterprise />);

    await switchToIndividual();
    await enterIdentity("周九");
    expect(
      screen.getByRole("checkbox", { name: "仍按新客户创建" }),
    ).not.toBeChecked();

    fireEvent.click(
      screen.getByRole("checkbox", { name: "仍按新客户创建" }),
    );
    expect(
      screen.getByRole("checkbox", { name: "仍按新客户创建" }),
    ).toBeChecked();

    await switchToEnterprise();
    await switchToIndividual();
    expect(nameInput()).toHaveValue("周九");
    await advance(300);
    expect(
      screen.getByRole("checkbox", { name: "仍按新客户创建" }),
    ).not.toBeChecked();
  });

  it("切回企业类型时保留企业草稿区但不恢复旧企业选择与联系人", async () => {
    const enterpriseCandidate = {
      id: "cmcrm_enterprise_switch",
      name: "切换企业有限公司",
      unifiedSocialCreditCode: "91440300MA5TSWITCH01",
      legalRepresentative: "切换法人",
      registrationStatus: "存续",
      province: "广东省",
      city: "深圳市",
      district: "南山区",
      industry: "软件和信息技术服务业",
      maskedPrimaryPhone: "***0000",
      rank: 1000,
      updatedAt: new Date("2026-12-05T08:00:00.000Z"),
      relation: RELATIONS.NEW,
    };
    mocks.searchEnterprise.mockResolvedValueOnce({
      items: [enterpriseCandidate],
      total: 1,
      page: 1,
      pageSize: 30,
      atLimit: false,
    });
    mocks.previewEnterprise.mockResolvedValueOnce({
      id: enterpriseCandidate.id,
      name: "可信切换企业有限公司",
      unifiedSocialCreditCode: enterpriseCandidate.unifiedSocialCreditCode,
      legalRepresentative: enterpriseCandidate.legalRepresentative,
      registrationStatus: enterpriseCandidate.registrationStatus,
      province: enterpriseCandidate.province,
      city: enterpriseCandidate.city,
      district: enterpriseCandidate.district,
      registeredAddress: "深圳市南山区",
      industry: enterpriseCandidate.industry,
      maskedPrimaryPhone: enterpriseCandidate.maskedPrimaryPhone,
      relation: RELATIONS.NEW,
    });
    render(<SalesCustomerCreatePage canSearchEnterprise />);

    const enterpriseSearch = screen.getByRole("searchbox", {
      name: "搜索企业",
    });
    fireEvent.change(enterpriseSearch, {
      target: { value: "切换企业" },
    });
    await advance(300);
    fireEvent.click(
      screen.getByRole("button", { name: /切换企业有限公司/ }),
    );
    await flushMicrotasks();
    expect(screen.getByText("可信切换企业有限公司")).toBeVisible();
    fireEvent.change(
      screen.getByRole("textbox", { name: /联系人姓名/ }),
      { target: { value: "旧联系人" } },
    );

    await switchToIndividual();
    await switchToEnterprise();

    expect(
      screen.queryByText("可信切换企业有限公司"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: /联系人姓名/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("searchbox", { name: "搜索企业" }),
    ).toHaveValue("");
  });
});
