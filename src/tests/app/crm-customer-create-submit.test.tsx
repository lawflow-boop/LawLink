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
  createCustomer: vi.fn(),
  previewEnterprise: vi.fn(),
  queueCrmActivity: vi.fn(),
  refresh: vi.fn(),
  push: vi.fn(),
  searchEnterprise: vi.fn(),
  searchIndividual: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: mocks.push,
    refresh: mocks.refresh,
  }),
}));

vi.mock("sonner", () => ({
  toast: {
    error: mocks.toastError,
    success: mocks.toastSuccess,
  },
}));

vi.mock("@/lib/crm/outbox", () => ({
  queueCrmActivity: mocks.queueCrmActivity,
}));

vi.mock("@/server/crm/customer-entry/actions", () => ({
  createSalesCustomerWithLeadAction: mocks.createCustomer,
  previewSalesEnterpriseCandidateAction: mocks.previewEnterprise,
  searchSalesEnterpriseCandidatesAction: mocks.searchEnterprise,
  searchSalesIndividualDuplicatesAction: mocks.searchIndividual,
}));

import {
  SalesCustomerCreatePage,
} from "@/app/(app)/crm/customers/new/_components/sales-customer-create-page";
import {
  createEmptyIndividualCustomerSelection,
  toIndividualCustomerSubmitFields,
} from "@/app/(app)/crm/customers/new/_components/individual-customer-form";

const OPERATION_ID = "11111111-1111-4111-8111-111111111111";
const SECOND_OPERATION_ID =
  "22222222-2222-4222-8222-222222222222";
const CLIENT_ID = "cmcrmclient0000000000000001";
const LEAD_ID = "cmcrmlead0000000000000001";

const RELATIONS: Record<CustomerRelation["status"], CustomerRelation> = {
  NEW: { status: "NEW" },
  REUSE: {
    status: "REUSE",
    clientId: CLIENT_ID,
  },
  OWN_OPEN: {
    status: "OWN_OPEN",
    clientId: CLIENT_ID,
    leadId: LEAD_ID,
  },
  OTHER_OPEN: { status: "OTHER_OPEN" },
  INACTIVE: { status: "INACTIVE" },
  MULTIPLE_CLIENTS: { status: "MULTIPLE_CLIENTS" },
};

function flightError(message: string) {
  return Object.assign(new Error("Minified React error #441"), {
    digest: `ACTION_ERROR:${message}`,
  });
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

function successResult(leadId = LEAD_ID) {
  return {
    ok: true as const,
    createdClient: true,
    createdLead: true,
    clientId: CLIENT_ID,
    leadId,
  };
}

function submitButton() {
  return screen.getByRole("button", {
    name: /创建客户与销售机会/,
  });
}

function individualFormState() {
  const form = document.querySelector<HTMLElement>(
    "[data-submission-state]",
  );
  if (!form) throw new Error("缺少个人客户表单状态");
  return form;
}

function leadTitleInput() {
  return screen.getByRole("textbox", { name: /咨询事项/ });
}

async function fillIndividualIdentity(
  name = "张三",
  phone = "13800000000",
) {
  fireEvent.change(
    screen.getByRole("textbox", { name: /姓名/ }),
    { target: { value: name } },
  );
  fireEvent.change(
    screen.getByRole("textbox", { name: /手机号/ }),
    { target: { value: phone } },
  );
}

async function advanceTimers(ms = 350) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function waitForCleanIndividualDuplicateSearch() {
  await advanceTimers();
  await flushMicrotasks();
  expect(individualFormState()).toHaveAttribute(
    "data-submission-state",
    "READY_NEW",
  );
}

async function fillReadyIndividual(
  name = "张三",
  phone = "13800000000",
) {
  await fillIndividualIdentity(name, phone);
  await waitForCleanIndividualDuplicateSearch();
}

function enterpriseCandidate() {
  return {
    id: "cmcrm_enterprise_submit",
    name: "可信 submitted 企业有限公司",
    unifiedSocialCreditCode: "91440300MA5SUBMIT001",
    legalRepresentative: "企业法人",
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
}

function enterprisePreview(
  relation: CustomerRelation = RELATIONS.NEW,
) {
  const candidate = enterpriseCandidate();
  return {
    id: candidate.id,
    name: candidate.name,
    unifiedSocialCreditCode: candidate.unifiedSocialCreditCode,
    legalRepresentative: candidate.legalRepresentative,
    registrationStatus: candidate.registrationStatus,
    province: candidate.province,
    city: candidate.city,
    district: candidate.district,
    registeredAddress: "深圳市南山区可信地址",
    industry: candidate.industry,
    maskedPrimaryPhone: candidate.maskedPrimaryPhone,
    relation,
  };
}

async function selectEnterprise(
  previewRelation: CustomerRelation = RELATIONS.NEW,
) {
  mocks.searchEnterprise.mockResolvedValue({
    items: [enterpriseCandidate()],
    total: 1,
    page: 1,
    pageSize: 30,
    atLimit: false,
  });
  mocks.previewEnterprise.mockResolvedValue(
    enterprisePreview(previewRelation),
  );

  fireEvent.change(
    screen.getByRole("searchbox", { name: "搜索企业" }),
    { target: { value: "可信 submitted" } },
  );

  await advanceTimers();
  await flushMicrotasks();
  const candidate = screen.getByRole("button", {
    name: /可信 submitted 企业有限公司/,
  });
  fireEvent.click(candidate);
  await flushMicrotasks();
  expect(
    screen.getByRole("heading", { name: "已选择企业" }),
  ).toBeVisible();
}

function installNavigatorOnline(initialOnline: boolean) {
  let online = initialOnline;
  const original = Object.getOwnPropertyDescriptor(
    window.navigator,
    "onLine",
  );
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    get: () => online,
  });
  return {
    setOnline(nextOnline: boolean) {
      online = nextOnline;
    },
    restore() {
      if (original) {
        Object.defineProperty(window.navigator, "onLine", original);
      } else {
        delete (window.navigator as Navigator & { onLine?: boolean })
          .onLine;
      }
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.searchIndividual.mockResolvedValue({ items: [] });
  mocks.searchEnterprise.mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    pageSize: 30,
    atLimit: false,
  });
  mocks.previewEnterprise.mockResolvedValue(null);
  mocks.createCustomer.mockResolvedValue(successResult());
  vi.spyOn(crypto, "randomUUID")
    .mockReturnValueOnce(OPERATION_ID)
    .mockReturnValue(SECOND_OPERATION_ID);
});

afterEach(() => {
  cleanup();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Task13 新增客户与销售机会提交", () => {
  it("咨询事项默认法律咨询并展示所有可见标签与内联必填错误", async () => {
    render(<SalesCustomerCreatePage canSearchEnterprise={false} />);

    expect(leadTitleInput()).toHaveValue("法律咨询");
    for (const label of [
      "简要说明",
      "来源",
      "意向等级",
      "下次跟进时间",
    ]) {
      expect(screen.getByText(label)).toBeVisible();
    }

    fireEvent.change(leadTitleInput(), { target: { value: "   " } });
    fireEvent.blur(leadTitleInput());

    expect(screen.getByText("请填写咨询事项")).toBeVisible();
    expect(submitButton()).toBeEnabled();
    fireEvent.click(submitButton());

    expect(mocks.createCustomer).not.toHaveBeenCalled();
    expect(crypto.randomUUID).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveFocus();
  });

  it("个人输入经投影后只附带 kind、operationId 与 lead", async () => {
    render(<SalesCustomerCreatePage canSearchEnterprise={false} />);
    await fillIndividualIdentity("李四", "13900000000");
    await waitForCleanIndividualDuplicateSearch();

    fireEvent.change(
      screen.getByRole("textbox", { name: /地址/ }),
      { target: { value: "深圳市南山区" } },
    );
    fireEvent.change(
      screen.getByRole("combobox", { name: /性别/ }),
      { target: { value: "FEMALE" } },
    );
    fireEvent.change(
      screen.getByRole("textbox", { name: /备注/ }),
      { target: { value: "偏好下午联系" } },
    );
    fireEvent.change(leadTitleInput(), {
      target: { value: "劳动争议咨询" },
    });
    fireEvent.change(
      screen.getByRole("textbox", { name: "简要说明" }),
      { target: { value: "客户询问仲裁流程" } },
    );
    fireEvent.change(
      screen.getByRole("textbox", { name: "来源" }),
      { target: { value: "老客户介绍" } },
    );
    fireEvent.change(
      screen.getByRole("combobox", { name: "意向等级" }),
      { target: { value: "A" } },
    );
    fireEvent.change(
      screen.getByLabelText("下次跟进时间"),
      { target: { value: "2026-12-10T09:30" } },
    );

    fireEvent.click(submitButton());

    await flushMicrotasks();
    expect(mocks.createCustomer).toHaveBeenCalledTimes(1);
    const payload = mocks.createCustomer.mock.calls[0][0];

    expect(payload).toEqual({
      kind: "INDIVIDUAL",
      name: "李四",
      phone: "13900000000",
      address: "深圳市南山区",
      gender: "FEMALE",
      notes: "偏好下午联系",
      existingClientId: undefined,
      confirmPossibleDuplicate: false,
      operationId: OPERATION_ID,
      lead: {
        title: "劳动争议咨询",
        summary: "客户询问仲裁流程",
        sourceName: "老客户介绍",
        intentLevel: "A",
        nextFollowUpAt: new Date(
          "2026-12-10T01:30:00.000Z",
        ),
      },
    });
    expect(Object.keys(payload).sort()).toEqual(
      [
        "kind",
        "name",
        "phone",
        "address",
        "gender",
        "notes",
        "existingClientId",
        "confirmPossibleDuplicate",
        "operationId",
        "lead",
      ].sort(),
    );
    expect(payload).not.toHaveProperty("selectedRelation");
    expect(payload).not.toHaveProperty("submissionState");
    expect(payload).not.toHaveProperty("leadId");
  });

  it("企业输入只提交可信档案 ID、联系人、销售机会与操作编号", async () => {
    render(<SalesCustomerCreatePage canSearchEnterprise />);
    await selectEnterprise();

    fireEvent.change(
      screen.getByRole("textbox", { name: /联系人姓名/ }),
      { target: { value: "王经理" } },
    );
    fireEvent.change(
      screen.getByRole("textbox", { name: /联系人电话/ }),
      {
        target: {
          value: " +86 136 0000 0000 ext 123 ",
        },
      },
    );
    fireEvent.click(submitButton());

    await flushMicrotasks();
    expect(mocks.createCustomer).toHaveBeenCalledTimes(1);
    const payload = mocks.createCustomer.mock.calls[0][0];

    expect(payload).toEqual({
      kind: "ENTERPRISE",
      enterpriseArchiveId: enterpriseCandidate().id,
      contactName: "王经理",
      contactPhone: "+8613600000000;ext=123",
      operationId: OPERATION_ID,
      lead: {
        title: "法律咨询",
        summary: "",
        sourceName: "",
        intentLevel: null,
        nextFollowUpAt: null,
      },
    });
    expect(Object.keys(payload).sort()).toEqual(
      [
        "kind",
        "enterpriseArchiveId",
        "contactName",
        "contactPhone",
        "operationId",
        "lead",
      ].sort(),
    );
    for (const excluded of [
      "name",
      "unifiedSocialCreditCode",
      "legalRepresentative",
      "registeredAddress",
      "industry",
      "relation",
    ]) {
      expect(payload).not.toHaveProperty(excluded);
    }
  });

  it("未选企业或可信关系不可用时可点击提交并显示校验摘要", async () => {
    render(<SalesCustomerCreatePage canSearchEnterprise />);

    expect(submitButton()).toBeEnabled();
    fireEvent.click(submitButton());
    expect(mocks.createCustomer).not.toHaveBeenCalled();
    expect(crypto.randomUUID).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveFocus();

    cleanup();
    render(<SalesCustomerCreatePage canSearchEnterprise />);
    await selectEnterprise(RELATIONS.OTHER_OPEN);

    expect(submitButton()).toBeEnabled();
    expect(
      screen.getByText(
        "该企业当前不可继续提交，请按上方关系提示处理。",
      ),
    ).toBeVisible();
    fireEvent.click(submitButton());
    expect(mocks.createCustomer).not.toHaveBeenCalled();
    expect(crypto.randomUUID).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveFocus();
  });

  it("企业联系人电话非法时显示内联错误并阻断提交", async () => {
    render(<SalesCustomerCreatePage canSearchEnterprise />);
    await selectEnterprise();

    const phone = screen.getByRole("textbox", {
      name: /联系人电话/,
    });
    fireEvent.change(phone, {
      target: { value: "待确认" },
    });

    expect(
      screen.getByText("联系人电话格式不正确"),
    ).toBeVisible();
    expect(phone).toHaveAttribute("aria-invalid", "true");
    expect(submitButton()).toBeEnabled();
    fireEvent.click(submitButton());
    expect(mocks.createCustomer).not.toHaveBeenCalled();
    expect(crypto.randomUUID).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveFocus();
  });

  it.each([
    "13800000000 ext123",
    "13800000000 转123",
    "13800000000 (123)",
    "13800000000-123",
    "138 0000 0000 123",
  ])("个人手机号扩展形式阻断提交并显示 aria 错误：%s", async (phone) => {
    render(<SalesCustomerCreatePage canSearchEnterprise={false} />);
    fireEvent.change(
      screen.getByRole("textbox", { name: /姓名/ }),
      { target: { value: "扩展号客户" } },
    );
    const phoneInput = screen.getByRole("textbox", {
      name: /手机号/,
    });
    fireEvent.change(phoneInput, { target: { value: phone } });
    fireEvent.blur(phoneInput);

    expect(screen.getByText("请填写有效手机号")).toBeVisible();
    expect(phoneInput).toHaveAttribute("aria-invalid", "true");
    expect(submitButton()).toBeEnabled();
    await advanceTimers();
    expect(mocks.searchIndividual).not.toHaveBeenCalled();
    fireEvent.click(submitButton());

    expect(mocks.createCustomer).not.toHaveBeenCalled();
    expect(crypto.randomUUID).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveFocus();
  });

  it.each([
    "1380000000",
    "138 000 0000",
    "138-000-0000",
    "+86 138 000 0000",
    "138000000000",
    "141555526710",
  ])("非真实手机号结构阻断提交并显示 aria 错误：%s", async (phone) => {
    render(<SalesCustomerCreatePage canSearchEnterprise={false} />);
    fireEvent.change(
      screen.getByRole("textbox", { name: /姓名/ }),
      { target: { value: "无效号码客户" } },
    );
    const phoneInput = screen.getByRole("textbox", {
      name: /手机号/,
    });
    fireEvent.change(phoneInput, { target: { value: phone } });
    fireEvent.blur(phoneInput);

    expect(screen.getByText("请填写有效手机号")).toBeVisible();
    expect(phoneInput).toHaveAttribute("aria-invalid", "true");
    expect(submitButton()).toBeEnabled();
    await advanceTimers();
    expect(mocks.searchIndividual).not.toHaveBeenCalled();
    fireEvent.click(submitButton());

    expect(mocks.createCustomer).not.toHaveBeenCalled();
    expect(crypto.randomUUID).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveFocus();
  });

  it("强重复客户在明确选择前阻断，选择 OWN_OPEN 后提交并跳转返回的已有机会", async () => {
    mocks.searchIndividual.mockResolvedValue({
      items: [
        {
          id: CLIENT_ID,
          displayName: "孙*",
          matchStrength: "STRONG",
          relation: RELATIONS.OWN_OPEN,
        },
      ],
    });
    mocks.createCustomer.mockResolvedValue({
      ok: true,
      createdClient: false,
      createdLead: false,
      clientId: CLIENT_ID,
      leadId: LEAD_ID,
    });
    render(<SalesCustomerCreatePage canSearchEnterprise={false} />);

    await fillIndividualIdentity("孙八", "13800000000");
    await advanceTimers();
    await flushMicrotasks();
    const existing = screen.getByRole("radio", {
      name: /孙\*.*继续跟进/,
    });
    expect(submitButton()).toBeEnabled();
    fireEvent.click(submitButton());
    expect(mocks.createCustomer).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveFocus();

    fireEvent.click(existing);
    expect(submitButton()).toBeEnabled();
    fireEvent.click(submitButton());

    await flushMicrotasks();
    expect(mocks.createCustomer).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "INDIVIDUAL",
        existingClientId: CLIENT_ID,
      }),
    );
    expect(mocks.push).toHaveBeenCalledWith(
      `/crm/leads/${LEAD_ID}`,
    );
  });

  it("弱重复客户未确认时阻断，确认新建后才允许提交", async () => {
    mocks.searchIndividual.mockResolvedValue({
      items: [
        {
          id: CLIENT_ID,
          displayName: "周*",
          matchStrength: "WEAK",
          relation: RELATIONS.REUSE,
        },
      ],
    });
    render(<SalesCustomerCreatePage canSearchEnterprise={false} />);

    await fillIndividualIdentity("周九", "13800000000");
    await advanceTimers();
    await flushMicrotasks();
    const confirmation = screen.getByRole("checkbox", {
      name: "仍按新客户创建",
    });
    expect(submitButton()).toBeEnabled();
    fireEvent.click(submitButton());
    expect(mocks.createCustomer).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveFocus();

    fireEvent.click(confirmation);
    expect(submitButton()).toBeEnabled();
    fireEvent.click(submitButton());

    await flushMicrotasks();
    expect(mocks.createCustomer).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "INDIVIDUAL",
        existingClientId: undefined,
        confirmPossibleDuplicate: true,
      }),
    );
  });

  it("投影只在现有客户 ID 与安全关系完全匹配时保留选择", () => {
    const fields = toIndividualCustomerSubmitFields({
      ...createEmptyIndividualCustomerSelection(),
      name: "错配客户",
      phone: "13800000000",
      existingClientId: "cmcrmclient0000000000000009",
      selectedRelation: {
        status: "REUSE",
        clientId: CLIENT_ID,
      },
      submissionState: "READY_EXISTING",
    });

    expect(fields.existingClientId).toBeNull();
    expect(fields).not.toHaveProperty("selectedRelation");
    expect(fields).not.toHaveProperty("submissionState");
    expect(fields).not.toHaveProperty("leadId");
  });

  it("双击只提交一次，处理中禁用类型切换和表单，成功后保持 pending", async () => {
    const pending = deferred<ReturnType<typeof successResult>>();
    mocks.createCustomer.mockReturnValue(pending.promise);
    render(<SalesCustomerCreatePage canSearchEnterprise={false} />);
    await fillReadyIndividual();

    const submit = submitButton();
    fireEvent.click(submit);
    fireEvent.click(submit);

    expect(mocks.createCustomer).toHaveBeenCalledTimes(1);
    expect(crypto.randomUUID).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("button", { name: "正在提交…" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("radio", { name: "企业客户" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("radio", { name: "个人客户" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("textbox", { name: /姓名/ }),
    ).toBeDisabled();
    expect(leadTitleInput()).toBeDisabled();

    await act(async () => {
      pending.resolve(successResult());
      await pending.promise;
    });
    await flushMicrotasks();

    expect(mocks.push).toHaveBeenCalledWith(
      `/crm/leads/${LEAD_ID}`,
    );
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "正在提交…" }),
    ).toBeDisabled();
  });

  it("组件卸载后晚到成功不导航且不产生卸载警告", async () => {
    const pending = deferred<ReturnType<typeof successResult>>();
    mocks.createCustomer.mockReturnValue(pending.promise);
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const view = render(
      <SalesCustomerCreatePage canSearchEnterprise={false} />,
    );
    await fillReadyIndividual();

    fireEvent.click(submitButton());
    expect(mocks.createCustomer).toHaveBeenCalledTimes(1);
    view.unmount();

    await act(async () => {
      pending.resolve(successResult());
      await pending.promise;
    });
    await flushMicrotasks();

    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("组件卸载后晚到失败不更新状态、不导航且不产生警告", async () => {
    const pending = deferred<ReturnType<typeof successResult>>();
    mocks.createCustomer.mockReturnValue(pending.promise);
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const view = render(
      <SalesCustomerCreatePage canSearchEnterprise={false} />,
    );
    await fillReadyIndividual();

    fireEvent.click(submitButton());
    view.unmount();

    await act(async () => {
      pending.reject(new Error("Failed to fetch"));
      await pending.promise.catch(() => undefined);
    });
    await flushMicrotasks();

    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("相同失败载荷重试复用操作编号，修改销售机会后生成新编号", async () => {
    mocks.createCustomer
      .mockRejectedValueOnce(flightError("提交暂时失败"))
      .mockRejectedValueOnce(flightError("提交暂时失败"))
      .mockResolvedValueOnce(successResult());
    render(<SalesCustomerCreatePage canSearchEnterprise={false} />);
    await fillReadyIndividual();

    fireEvent.click(submitButton());
    await flushMicrotasks();
    expect(mocks.createCustomer).toHaveBeenCalledTimes(1);
    expect(submitButton()).toBeEnabled();
    expect(
      screen.getByRole("radio", { name: "个人客户" }),
    ).toBeEnabled();

    fireEvent.click(submitButton());
    await flushMicrotasks();
    expect(mocks.createCustomer).toHaveBeenCalledTimes(2);
    expect(
      mocks.createCustomer.mock.calls[0][0].operationId,
    ).toBe(OPERATION_ID);
    expect(
      mocks.createCustomer.mock.calls[1][0].operationId,
    ).toBe(OPERATION_ID);

    fireEvent.change(leadTitleInput(), {
      target: { value: "变更后的劳动争议" },
    });
    expect(submitButton()).toBeEnabled();
    fireEvent.click(submitButton());
    await flushMicrotasks();
    expect(mocks.createCustomer).toHaveBeenCalledTimes(3);
    expect(
      mocks.createCustomer.mock.calls[2][0].operationId,
    ).toBe(SECOND_OPERATION_ID);
    expect(crypto.randomUUID).toHaveBeenCalledTimes(2);
  });

  it("生产 Flight digest 错误显示中文且无虚假成功", async () => {
    mocks.createCustomer.mockRejectedValueOnce(
      flightError("客户资料校验失败，请检查后重试"),
    );
    render(<SalesCustomerCreatePage canSearchEnterprise={false} />);
    await fillReadyIndividual();

    fireEvent.click(submitButton());

    await flushMicrotasks();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(
      "保存失败：客户资料校验失败，请检查后重试",
    );
    expect(alert).toHaveTextContent(
      "客户资料校验失败，请检查后重试",
    );
    expect(alert).not.toHaveTextContent("Minified React error #441");
    expect(alert).toHaveFocus();
    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it.each([
    ["无 digest Minified Error", new Error("Minified React error #441")],
    [
      "通用英文错误",
      new Error(
        "An unexpected response was received from the server.",
      ),
    ],
    ["网络英文错误", new TypeError("Failed to fetch")],
  ])("%s 显示固定中文且不跳转或 Toast", async (_label, error) => {
    mocks.createCustomer.mockRejectedValueOnce(error);
    render(<SalesCustomerCreatePage canSearchEnterprise={false} />);
    await fillReadyIndividual();

    fireEvent.click(submitButton());
    await flushMicrotasks();

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(
      "保存失败：新增客户失败，请稍后重试",
    );
    expect(alert).not.toHaveTextContent(
      /Minified React error|Failed to fetch|unexpected response/i,
    );
    expect(alert).toHaveFocus();
    expect(submitButton()).toBeEnabled();
    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("离线时不调用 Server Action、不生成编号也不写跟进补交队列", async () => {
    const connectivity = installNavigatorOnline(false);
    try {
      render(<SalesCustomerCreatePage canSearchEnterprise={false} />);
      await fillReadyIndividual();

      expect(
        screen.getByText("新增客户需要联网完成"),
      ).toBeVisible();
      expect(submitButton()).toBeDisabled();
      const offlineDescription = submitButton().getAttribute(
        "aria-describedby",
      );
      expect(offlineDescription).toBeTruthy();
      expect(
        document.getElementById(offlineDescription!),
      ).toHaveTextContent("新增客户需要联网完成");
      fireEvent.click(submitButton());

      expect(mocks.createCustomer).not.toHaveBeenCalled();
      expect(crypto.randomUUID).not.toHaveBeenCalled();
      expect(mocks.queueCrmActivity).not.toHaveBeenCalled();

      connectivity.setOnline(true);
      act(() => {
        window.dispatchEvent(new Event("online"));
      });
      await flushMicrotasks();
      expect(
        screen.queryByText("新增客户需要联网完成"),
      ).not.toBeInTheDocument();
      expect(submitButton()).toBeEnabled();
      expect(submitButton()).not.toHaveAttribute(
        "aria-describedby",
      );
    } finally {
      connectivity.restore();
    }
  });

  it("成功后只跳转返回的 leadId，不刷新旧路由也不显示虚假成功 Toast", async () => {
    render(<SalesCustomerCreatePage canSearchEnterprise={false} />);
    await fillReadyIndividual();

    fireEvent.click(submitButton());

    await flushMicrotasks();
    expect(mocks.push).toHaveBeenCalledWith(
      `/crm/leads/${LEAD_ID}`,
    );
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    expect(mocks.push.mock.calls[0][0]).not.toContain("operationId");
    expect(
      screen.getByRole("button", { name: "正在提交…" }),
    ).toBeDisabled();
  });

  it("移动端提交栏固定在导航上方，桌面端回到右侧表单面板", () => {
    render(<SalesCustomerCreatePage canSearchEnterprise={false} />);

    const bar = screen.getByTestId("customer-submit-bar");
    expect(bar).toHaveClass(
      "fixed",
      "inset-x-0",
      "bottom-[calc(4.5rem+env(safe-area-inset-bottom))]",
      "z-30",
      "border-t",
      "bg-card",
      "p-3",
      "md:static",
      "md:border-0",
      "md:bg-transparent",
      "md:p-0",
    );
    expect(submitButton()).toHaveAttribute("type", "submit");
  });

  it("企业/个人切换保留共享销售机会草稿并清空另一类型选择", async () => {
    render(<SalesCustomerCreatePage canSearchEnterprise />);
    fireEvent.change(leadTitleInput(), {
      target: { value: "共享咨询事项" },
    });

    fireEvent.click(screen.getByRole("radio", { name: "个人客户" }));
    expect(leadTitleInput()).toHaveValue("共享咨询事项");
    fireEvent.click(screen.getByRole("radio", { name: "企业客户" }));

    expect(leadTitleInput()).toHaveValue("共享咨询事项");
    expect(
      screen.queryByRole("textbox", { name: /姓名/ }),
    ).not.toBeInTheDocument();
    expect(submitButton()).toBeEnabled();
  });
});
