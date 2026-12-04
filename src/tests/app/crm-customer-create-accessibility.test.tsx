import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { useState } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { PageHeader } from "@/components/patterns/moan";
import CrmLayout from "@/app/(app)/crm/layout";
import { SalesCustomerCreatePage } from "@/app/(app)/crm/customers/new/_components/sales-customer-create-page";
import {
  EnterpriseCustomerPicker,
  createEmptyEnterpriseCustomerSelection,
} from "@/app/(app)/crm/customers/new/_components/enterprise-customer-picker";
import type {
  SalesEnterpriseCandidate,
  SalesEnterprisePreview,
} from "@/server/crm/customer-entry/search";
import type { CustomerRelation } from "@/server/crm/customer-entry/status";

const mocks = vi.hoisted(() => ({
  createCustomer: vi.fn(),
  previewEnterprise: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
  requireCrmSession: vi.fn(),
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

vi.mock("@/lib/crm/page-session", () => ({
  requireCrmPageSession: mocks.requireCrmSession,
}));

vi.mock("@/components/layout/customer-workspace-nav", () => ({
  CustomerWorkspaceNav: () => (
    <nav data-testid="customer-workspace-nav">客户工作区</nav>
  ),
}));

const CLIENT_ID = "cmcrmclient0000000000000014";
const LEAD_ID = "cmcrmlead0000000000000014";
const OPERATION_ID = "14141414-1414-4414-8414-141414141414";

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

function candidate(
  overrides: Partial<SalesEnterpriseCandidate> = {},
): SalesEnterpriseCandidate {
  return {
    id: "task14-enterprise",
    name: "Task14 测试企业有限公司",
    unifiedSocialCreditCode: "91440300MA5TASK1401",
    legalRepresentative: "测试法人",
    registrationStatus: "存续",
    province: "广东省",
    city: "深圳市",
    district: "南山区",
    industry: "软件和信息技术服务业",
    maskedPrimaryPhone: "***0014",
    rank: 1000,
    updatedAt: new Date("2026-12-05T08:00:00.000Z"),
    relation: RELATIONS.NEW,
    ...overrides,
  };
}

function enterprisePreview(
  source: SalesEnterpriseCandidate = candidate(),
): SalesEnterprisePreview {
  return {
    id: source.id,
    name: source.name,
    unifiedSocialCreditCode: source.unifiedSocialCreditCode,
    legalRepresentative: source.legalRepresentative,
    registrationStatus: source.registrationStatus,
    province: source.province,
    city: source.city,
    district: source.district,
    registeredAddress: "深圳市南山区测试地址",
    industry: source.industry,
    maskedPrimaryPhone: source.maskedPrimaryPhone,
    relation: source.relation,
  };
}

function enterpriseSearchResult(
  items: SalesEnterpriseCandidate[],
  total = items.length,
) {
  return {
    items,
    total,
    page: 1,
    pageSize: 30,
    atLimit: items.length < total,
  };
}

function deferred<T>() {
  let reject!: (reason?: unknown) => void;
  let resolve!: (value: T) => void;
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

function searchbox() {
  return screen.getByRole("searchbox", {
    name: "搜索企业",
  });
}

function submitButton() {
  return screen.getByRole("button", {
    name: /创建客户与销售机会/,
  });
}

function leadTitleInput() {
  return screen.getByRole("textbox", {
    name: /咨询事项/,
  });
}

function sourceSection() {
  const section = screen
    .getByRole("heading", { name: "查找企业客户" })
    .closest("section");
  if (!(section instanceof HTMLElement)) {
    throw new Error("缺少企业客户来源区域");
  }
  return section;
}

function expectAllControlsToHaveAccessibleNames(root: HTMLElement) {
  const controls = Array.from(
    root.querySelectorAll<HTMLElement>(
      'a[href], button, input:not([type="hidden"]), select, textarea',
    ),
  );
  expect(controls.length).toBeGreaterThan(0);
  for (const control of controls) {
    expect(control).toHaveAccessibleName();
  }
}

function expectAssociatedFieldError(
  control: HTMLElement,
  message: string,
) {
  expect(control).toHaveAttribute("aria-invalid", "true");
  const ids = (control.getAttribute("aria-describedby") ?? "")
    .split(/\s+/)
    .filter(Boolean);
  expect(ids.length).toBeGreaterThan(0);
  const description = ids
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");
  expect(description).toContain(message);
}

function expectBefore(first: Element, second: Element) {
  expect(
    first.compareDocumentPosition(second) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
}

function expectUniqueIdsAndValidReferences(root: HTMLElement) {
  const idElements = Array.from(
    root.querySelectorAll<HTMLElement>("[id]"),
  );
  const ids = idElements
    .map((element) => element.id)
    .filter(Boolean);
  expect(new Set(ids).size).toBe(ids.length);
  const idSet = new Set(ids);

  for (const element of root.querySelectorAll<HTMLElement>(
    "[aria-describedby], [aria-labelledby], label[for]",
  )) {
    const references = [
      element.getAttribute("aria-describedby"),
      element.getAttribute("aria-labelledby"),
      element instanceof HTMLLabelElement
        ? element.htmlFor
        : null,
    ]
      .filter((value): value is string => Boolean(value))
      .flatMap((value) => value.split(/\s+/))
      .filter(Boolean);
    for (const reference of references) {
      expect(idSet.has(reference)).toBe(true);
    }
  }
}

function individualFormState() {
  const form = document.querySelector<HTMLElement>(
    "[data-submission-state]",
  );
  if (!form) throw new Error("缺少个人客户表单状态");
  return form;
}

function PickerHarness() {
  const [value, setValue] = useState(
    createEmptyEnterpriseCustomerSelection,
  );
  return (
    <EnterpriseCustomerPicker
      canSearchEnterprise
      value={value}
      onValueChange={setValue}
    />
  );
}

async function showEnterpriseResults(total = 4) {
  mocks.searchEnterprise.mockResolvedValue(
    enterpriseSearchResult([candidate()], total),
  );
  fireEvent.change(searchbox(), {
    target: { value: "Task14 测试企业" },
  });
  await advanceTimers();
  await flushMicrotasks();
}

async function selectEnterprise() {
  await showEnterpriseResults(1);
  fireEvent.click(
    screen.getByRole("button", {
      name: /Task14 测试企业有限公司/,
    }),
  );
  await flushMicrotasks();
}

async function fillReadyIndividual() {
  fireEvent.change(
    screen.getByRole("textbox", { name: /姓名/ }),
    { target: { value: "测试客户" } },
  );
  fireEvent.change(
    screen.getByRole("textbox", { name: /手机号/ }),
    { target: { value: "13800000014" } },
  );
  await advanceTimers();
  await flushMicrotasks();
  expect(individualFormState()).toHaveAttribute(
    "data-submission-state",
    "READY_NEW",
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.createCustomer.mockResolvedValue({
    ok: true,
    createdClient: true,
    createdLead: true,
    clientId: CLIENT_ID,
    leadId: LEAD_ID,
  });
  mocks.previewEnterprise.mockResolvedValue(enterprisePreview());
  mocks.requireCrmSession.mockResolvedValue({
    session: { user: { id: "task14-user" } },
  });
  mocks.searchEnterprise.mockResolvedValue(
    enterpriseSearchResult([]),
  );
  mocks.searchIndividual.mockResolvedValue({ items: [] });
  vi.spyOn(crypto, "randomUUID").mockReturnValue(OPERATION_ID);
});

afterEach(() => {
  cleanup();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Task14 新增客户无障碍与响应式回归", () => {
  it("企业、候选、联系人和个人客户状态下的控件都有可访问名称", async () => {
    render(<SalesCustomerCreatePage canSearchEnterprise />);
    const layout = screen.getByTestId("sales-customer-layout");

    expectAllControlsToHaveAccessibleNames(layout);

    await showEnterpriseResults(1);
    expectAllControlsToHaveAccessibleNames(layout);

    fireEvent.click(
      screen.getByRole("button", {
        name: /Task14 测试企业有限公司/,
      }),
    );
    await flushMicrotasks();
    expect(
      screen.getByRole("heading", { name: "已选择企业" }),
    ).toBeVisible();
    expectAllControlsToHaveAccessibleNames(layout);

    fireEvent.click(
      screen.getByRole("radio", { name: "个人客户" }),
    );
    expectAllControlsToHaveAccessibleNames(layout);
  });

  it("客户类型由 fieldset/legend 和原生 radio 组成", () => {
    render(<SalesCustomerCreatePage canSearchEnterprise />);

    const group = screen.getByRole("group", {
      name: "客户类型",
    });
    expect(group.tagName).toBe("FIELDSET");
    const radios = within(group).getAllByRole("radio");
    expect(radios).toHaveLength(2);
    expect(radios.map((radio) => radio.getAttribute("type"))).toEqual([
      "radio",
      "radio",
    ]);
    expect(new Set(radios.map((radio) => radio.getAttribute("name")))).toEqual(
      new Set(["customer-type"]),
    );
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
  });

  it("客户类型 radio 使用可见标题和说明，不覆盖原生标签语义", () => {
    render(<SalesCustomerCreatePage canSearchEnterprise />);

    const enterprise = screen.getByRole("radio", {
      name: "企业客户",
    });
    const individual = screen.getByRole("radio", {
      name: "个人客户",
    });

    for (const radio of [enterprise, individual]) {
      expect(radio).not.toHaveAttribute("aria-label");
      expect(radio).toHaveAttribute("aria-labelledby");
      expect(radio).toHaveAttribute("aria-describedby");
    }
    expect(enterprise).toHaveAccessibleDescription(
      "从本地企业档案检索",
    );
    expect(individual).toHaveAccessibleDescription(
      "姓名与手机号快速建档",
    );
  });

  it("页面只保留一个顶层 form，个人客户区域不是嵌套表单地标", () => {
    render(<SalesCustomerCreatePage canSearchEnterprise={false} />);

    expect(screen.getAllByRole("form")).toHaveLength(1);
    expect(document.querySelectorAll("form")).toHaveLength(1);
    expect(
      document.querySelectorAll('form, [role="form"]'),
    ).toHaveLength(1);
    expect(
      screen.getByRole("group", { name: "个人客户信息" }),
    ).toBeVisible();
  });

  it("企业搜索按 Enter 只执行检索并阻止外层客户表单提交", () => {
    render(<SalesCustomerCreatePage canSearchEnterprise />);

    const input = searchbox();
    const enter = createEvent.keyDown(input, {
      key: "Enter",
      code: "Enter",
    });
    fireEvent(input, enter);

    expect(enter.defaultPrevented).toBe(true);
    expect(mocks.createCustomer).not.toHaveBeenCalled();
  });

  it("两个企业选择器实例的 DOM ID 和所有语义引用都唯一有效", async () => {
    mocks.searchEnterprise.mockResolvedValue(
      enterpriseSearchResult([candidate()], 1),
    );
    const { container } = render(
      <>
        <PickerHarness />
        <PickerHarness />
      </>,
    );

    let inputs = screen.getAllByRole("searchbox", {
      name: "搜索企业",
    });
    for (const input of inputs) {
      fireEvent.change(input, { target: { value: "短" } });
    }
    expectUniqueIdsAndValidReferences(container);

    inputs = screen.getAllByRole("searchbox", {
      name: "搜索企业",
    });
    for (const input of inputs) {
      fireEvent.change(input, {
        target: { value: "双实例企业" },
      });
    }
    await advanceTimers();
    await flushMicrotasks();
    expect(
      screen.getAllByRole("list", { name: "企业搜索结果" }),
    ).toHaveLength(2);

    const candidates = screen.getAllByRole("button", {
      name: /Task14 测试企业有限公司/,
    });
    fireEvent.click(candidates[0]);
    await flushMicrotasks();
    fireEvent.click(candidates[1]);
    await flushMicrotasks();

    expect(
      screen.getAllByRole("heading", { name: "已选择企业" }),
    ).toHaveLength(2);
    const phones = screen.getAllByRole("textbox", {
      name: /联系人电话/,
    });
    for (const phone of phones) {
      fireEvent.change(phone, { target: { value: "待确认" } });
    }
    expectUniqueIdsAndValidReferences(container);
  });

  it("两个新增客户页实例的 DOM ID 与引用仍唯一", () => {
    const { container } = render(
      <>
        <SalesCustomerCreatePage canSearchEnterprise={false} />
        <SalesCustomerCreatePage canSearchEnterprise={false} />
      </>,
    );

    expectUniqueIdsAndValidReferences(container);
  });

  it("企业结果列表由名称和唯一的实时数量区域共同描述", async () => {
    render(<SalesCustomerCreatePage canSearchEnterprise />);
    await showEnterpriseResults(4);

    const section = sourceSection();
    const liveRegions = section.querySelectorAll(
      '[aria-live="polite"]',
    );
    expect(liveRegions).toHaveLength(1);

    const status = within(section).getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status).toHaveTextContent("检索完成");
    expect(status).toHaveTextContent("当前显示 1 家，共 4 家");

    const list = within(section).getByRole("list", {
      name: "企业搜索结果",
    });
    expect(list).toHaveAccessibleDescription(
      /当前显示 1 家，共 4 家/,
    );
  });

  it("企业搜索过短错误关联搜索框并标记无效", () => {
    render(<SalesCustomerCreatePage canSearchEnterprise />);
    const input = searchbox();

    fireEvent.change(input, { target: { value: "短" } });

    expect(screen.getByText("请至少输入 2 个字符")).toBeVisible();
    expectAssociatedFieldError(input, "请至少输入 2 个字符");
  });

  it("企业联系人电话错误关联联系人字段", async () => {
    render(<SalesCustomerCreatePage canSearchEnterprise />);
    await selectEnterprise();

    const phone = screen.getByRole("textbox", {
      name: /联系人电话/,
    });
    fireEvent.change(phone, {
      target: { value: "待确认" },
    });

    expectAssociatedFieldError(phone, "联系人电话格式不正确");
  });

  it("个人客户与销售机会字段错误都关联对应输入", () => {
    render(<SalesCustomerCreatePage canSearchEnterprise={false} />);

    const name = screen.getByRole("textbox", { name: /姓名/ });
    const phone = screen.getByRole("textbox", { name: /手机号/ });
    const title = leadTitleInput();
    fireEvent.blur(name);
    fireEvent.blur(phone);
    fireEvent.change(title, { target: { value: "   " } });
    fireEvent.blur(title);

    expectAssociatedFieldError(name, "请填写姓名");
    expectAssociatedFieldError(phone, "请填写手机号");
    expectAssociatedFieldError(title, "请填写咨询事项");
  });

  it("销售机会分组暴露必填说明", () => {
    render(<SalesCustomerCreatePage canSearchEnterprise={false} />);

    const group = screen.getByRole("group", {
      name: "销售机会",
    });
    expect(group).toHaveAccessibleDescription(
      "咨询事项必填，其余信息可稍后补充。",
    );
  });

  it("无效表单提交按钮可点击并聚焦校验摘要", () => {
    render(<SalesCustomerCreatePage canSearchEnterprise={false} />);

    const submit = submitButton();
    expect(submit).toBeEnabled();
    expect(submit).toHaveAttribute("aria-disabled", "false");
    fireEvent.pointerDown(submit, { pointerType: "touch" });
    fireEvent.pointerUp(submit, { pointerType: "touch" });
    fireEvent.click(submit);

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(
      "请先完成个人客户信息与查重确认，并检查销售机会信息",
    );
    expect(alert).toHaveAttribute("tabindex", "-1");
    expect(alert).toHaveFocus();
  });

  it("个人客户提交失败摘要使用 alert 并接收焦点", async () => {
    mocks.createCustomer.mockRejectedValueOnce(
      flightError("个人客户提交暂时失败"),
    );
    render(<SalesCustomerCreatePage canSearchEnterprise={false} />);
    await fillReadyIndividual();

    fireEvent.click(submitButton());
    await flushMicrotasks();

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(
      "保存失败：个人客户提交暂时失败",
    );
    expect(alert).toHaveAttribute("tabindex", "-1");
    expect(alert).toHaveFocus();
  });

  it("返回链接用页面局部类达到 44×44，操作按钮都有名称和移动触控高度", async () => {
    render(<SalesCustomerCreatePage canSearchEnterprise />);
    await selectEnterprise();

    const layout = screen.getByTestId("sales-customer-layout");
    const back = screen.getByRole("link", {
      name: "返回销售机会",
    });
    expect(back).toHaveClass("mo-back", "min-h-11", "min-w-11");

    const actions = Array.from(
      layout.querySelectorAll<HTMLElement>('a[href], button'),
    );
    expect(actions.length).toBeGreaterThan(2);
    for (const action of actions) {
      expect(action).toHaveAccessibleName();
    }
    for (const button of within(layout).getAllByRole("button")) {
      expect(button).toHaveClass("min-h-11");
    }
  });

  it("PageHeader 未传 backClassName 时保持原返回链接输出", () => {
    render(
      <PageHeader
        title="默认页头"
        back={{ href: "/crm/leads", label: "返回销售机会" }}
      />,
    );

    const back = screen.getByRole("link", {
      name: "返回销售机会",
    });
    expect(back).toHaveClass("mo-back");
    expect(back).not.toHaveClass("min-h-11");
    expect(back).not.toHaveClass("min-w-11");
  });

  it("页面不再设置局部 dvh，单列移动端和双列桌面端及安全区提交栏保持结构", () => {
    render(<SalesCustomerCreatePage canSearchEnterprise={false} />);

    const layout = screen.getByTestId("sales-customer-layout");
    expect(layout).not.toHaveClass("min-h-[100dvh]");
    expect(layout.className).not.toMatch(
      /(?:^|\s)(?:min-)?h-screen\b|\[[^\]]*100(?:d)?vh/,
    );
    expect(layout).toHaveClass(
      "pb-[calc(9rem+env(safe-area-inset-bottom))]",
      "md:pb-8",
    );

    const grid = screen.getByTestId("sales-customer-layout-grid");
    expect(grid).toHaveClass("grid-cols-1");
    expect(grid).toHaveClass(
      "md:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)]",
    );

    const submitBar = screen.getByTestId("customer-submit-bar");
    expect(submitBar).toHaveClass(
      "fixed",
      "inset-x-0",
      "bottom-[calc(4.5rem+env(safe-area-inset-bottom))]",
      "z-30",
      "md:static",
      "md:border-0",
      "md:bg-transparent",
      "md:p-0",
    );
  });

  it("CRM 父布局负责页面最小视口高度", async () => {
    const route = await CrmLayout({
      children: <span data-testid="crm-layout-child" />,
    });
    const { container } = render(route);

    expect(container.firstElementChild).toHaveClass("min-h-dvh");
    expect(screen.getByTestId("crm-layout-child")).toBeVisible();
  });

  it("桌面双列结构中的 DOM 焦点顺序符合视觉阅读顺序且没有正向 tabIndex", async () => {
    render(<SalesCustomerCreatePage canSearchEnterprise />);
    await selectEnterprise();

    const layout = screen.getByTestId("sales-customer-layout");
    const back = screen.getByRole("link", {
      name: "返回销售机会",
    });
    const enterpriseType = screen.getByRole("radio", {
      name: "企业客户",
    });
    const individualType = screen.getByRole("radio", {
      name: "个人客户",
    });
    const contactName = screen.getByRole("textbox", {
      name: /联系人姓名/,
    });
    const contactPhone = screen.getByRole("textbox", {
      name: /联系人电话/,
    });
    const submit = submitButton();

    expectBefore(back, enterpriseType);
    expectBefore(enterpriseType, individualType);
    expectBefore(individualType, searchbox());
    expectBefore(searchbox(), contactName);
    expectBefore(contactName, contactPhone);
    expectBefore(contactPhone, leadTitleInput());
    expectBefore(leadTitleInput(), submit);

    for (const element of layout.querySelectorAll<HTMLElement>(
      "[tabindex]",
    )) {
      expect(Number(element.getAttribute("tabindex"))).toBeLessThanOrEqual(0);
    }
  });

  it("新页面自定义过渡与旋转在 reduced-motion 下显式关闭", async () => {
    const searchPending = deferred<ReturnType<typeof enterpriseSearchResult>>();
    mocks.searchEnterprise.mockReturnValueOnce(searchPending.promise);
    render(<SalesCustomerCreatePage canSearchEnterprise />);

    for (const name of ["企业客户", "个人客户"]) {
      const label = screen
        .getByRole("radio", { name })
        .closest("label");
      expect(label).toHaveClass(
        "transition-colors",
        "motion-reduce:transition-none",
      );
    }

    fireEvent.change(searchbox(), {
      target: { value: "缓慢企业" },
    });
    await advanceTimers();
    const spinner = sourceSection().querySelector(".animate-spin");
    expect(spinner).toHaveClass("motion-reduce:animate-none");
    await act(async () => {
      searchPending.resolve(
        enterpriseSearchResult([candidate()], 1),
      );
    });
    await flushMicrotasks();

    const resultButton = screen.getByRole("button", {
      name: /Task14 测试企业有限公司/,
    });
    expect(resultButton).toHaveClass(
      "transition-colors",
      "motion-reduce:transition-none",
    );

    cleanup();
    mocks.searchIndividual.mockResolvedValue({
      items: [
        {
          id: CLIENT_ID,
          displayName: "测*",
          matchStrength: "STRONG",
          relation: RELATIONS.REUSE,
        },
      ],
    });
    render(<SalesCustomerCreatePage canSearchEnterprise={false} />);
    fireEvent.change(
      screen.getByRole("textbox", { name: /姓名/ }),
      { target: { value: "测试客户" } },
    );
    fireEvent.change(
      screen.getByRole("textbox", { name: /手机号/ }),
      { target: { value: "13800000014" } },
    );
    await advanceTimers();
    await flushMicrotasks();
    const candidateLabel = screen
      .getByRole("radio", {
        name: /测\*.*已有客户档案/,
      })
      .closest("label");
    expect(candidateLabel).toHaveClass(
      "transition-colors",
      "motion-reduce:transition-none",
    );
    expect(
      screen.queryByText("仍按新客户创建"),
    ).not.toBeInTheDocument();
  });
});
