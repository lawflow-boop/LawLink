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

import { EnterpriseDetail } from "@/app/(app)/enterprise/_components/enterprise-detail";
import type { EnterpriseArchiveDetail } from "@/server/enterprise/detail";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, reject, resolve };
}

const DETAIL: EnterpriseArchiveDetail = {
  id: "enterprise-1",
  name: "测试科技有限公司",
  unifiedSocialCreditCode: "91440300MA5T000001",
  legalRepresentative: "测试法人",
  registrationStatus: "存续",
  enterpriseType: "有限责任公司",
  registeredCapital: {
    raw: "1000万人民币",
    amount: "10000000.0000",
    currency: "CNY",
    unit: "万",
  },
  paidCapital: {
    raw: "500万人民币",
    amount: "5000000.0000",
    currency: "CNY",
    unit: "万",
  },
  establishedAt: new Date("2020-01-02T00:00:00.000Z"),
  approvedAt: new Date("2026-01-02T00:00:00.000Z"),
  businessTermRaw: "2020-01-02 至 长期",
  province: "广东省",
  city: "深圳市",
  district: "南山区",
  registeredAddress: "深圳市南山区注册地址",
  annualReportAddress: "深圳市南山区年报地址",
  industry: "软件和信息技术服务业",
  insuredCount: 18,
  website: "example.test",
  businessScope:
    "软件开发；信息技术咨询；数据处理和存储支持服务；依法须经批准的项目，经相关部门批准后方可开展经营活动。",
  updatedAt: new Date("2026-12-03T08:00:00.000Z"),
  formerNames: [{ id: "former-1", name: "测试科技旧名有限公司" }],
  identifiers: [
    {
      type: "TAXPAYER_ID",
      label: null,
      last4: "0001",
      maskedValue: "***0001",
    },
  ],
  phones: [
    {
      id: "phone-1",
      kind: "PRIMARY",
      maskedValue: "***0000",
      last4: "0000",
      verifiedAt: new Date("2026-12-01T00:00:00.000Z"),
      isSourceManaged: false,
    },
    {
      id: "phone-2",
      kind: "OTHER",
      maskedValue: "***1111",
      last4: "1111",
      verifiedAt: null,
      isSourceManaged: true,
    },
  ],
  emails: [
    {
      id: "email-1",
      kind: "PRIMARY",
      maskedValue: "***ecom",
      last4: "ecom",
      verifiedAt: null,
      isSourceManaged: false,
    },
  ],
  linkedClients: [{ id: "client-1", name: "已关联客户有限公司" }],
  salesLeads: [],
};

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(cleanup);

describe("企业档案详情", () => {
  it("按分区展示完整信息，联系方式默认只显示 mask 且不出现内部备注", () => {
    render(<EnterpriseDetail detail={DETAIL} />);

    expect(screen.getByRole("heading", { name: "测试科技有限公司" })).toBeVisible();
    expect(screen.getByText("91440300MA5T000001")).toBeVisible();
    expect(screen.getByText(/软件开发；信息技术咨询/)).toBeInTheDocument();
    expect(screen.getByText("深圳市南山区注册地址")).toBeVisible();
    expect(screen.getByText("深圳市南山区年报地址")).toBeVisible();
    expect(screen.getByText("广东省 · 深圳市 · 南山区")).toBeVisible();
    expect(screen.getByText("测试科技旧名有限公司")).toBeVisible();
    expect(screen.getByText("***0001")).toBeVisible();
    expect(screen.getByText("***0000")).toBeVisible();
    expect(screen.getByText("***ecom")).toBeVisible();
    expect(screen.queryByText("内部备注")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "已关联客户有限公司" })).toHaveAttribute(
      "href",
      "/clients/client-1",
    );
    expect(screen.getByRole("link", { name: "example.test" })).toHaveAttribute(
      "href",
      "https://example.test/",
    );
    expect(screen.getByText(/销售机会将在后续 CRM 阶段接入/)).toBeVisible();
  });

  it("电话操作切换后保持键盘焦点，防双击重复审计，并可重新遮挡", async () => {
    const pending = deferred<string>();
    mocks.revealPhone.mockReturnValueOnce(pending.promise);
    render(<EnterpriseDetail detail={DETAIL} />);
    const phoneList = screen.getByRole("list", { name: "企业电话" });
    const first = within(phoneList).getByRole("listitem", { name: /尾号 0000/ });
    const second = within(phoneList).getByRole("listitem", { name: /尾号 1111/ });

    const reveal = within(first).getByRole("button", {
      name: "查看完整电话，尾号 0000",
    });
    reveal.focus();
    expect(document.activeElement).toBe(reveal);
    fireEvent.click(reveal);
    fireEvent.click(reveal);
    expect(
      within(first).getByRole("button", { name: /正在读取完整电话/ }),
    ).toBeDisabled();

    await act(async () => pending.resolve("13800000000"));
    expect(await within(first).findByText("13800000000")).toBeVisible();
    expect(within(second).getByText("***1111")).toBeVisible();
    expect(screen.queryByText("13911111111")).not.toBeInTheDocument();
    expect(mocks.revealPhone).toHaveBeenCalledOnce();
    expect(mocks.revealPhone).toHaveBeenCalledWith("phone-1");

    const remask = within(first).getByRole("button", {
      name: "重新遮挡电话，尾号 0000",
    });
    expect(document.activeElement).toBe(remask);
    fireEvent.click(remask);
    expect(within(first).getByText("***0000")).toBeVisible();
    expect(within(first).queryByText("13800000000")).not.toBeInTheDocument();
    const revealAgain = within(first).getByRole("button", {
      name: "查看完整电话，尾号 0000",
    });
    expect(revealAgain).toBeVisible();
    expect(document.activeElement).toBe(revealAgain);
  });

  it("邮箱揭示和重新遮挡后焦点落到对应新按钮", async () => {
    mocks.revealEmail.mockResolvedValueOnce("contact@example.test");
    render(<EnterpriseDetail detail={DETAIL} />);
    const emailList = screen.getByRole("list", { name: "企业邮箱" });
    const row = within(emailList).getByRole("listitem", { name: /尾号 ecom/ });
    const reveal = within(row).getByRole("button", {
      name: "查看完整邮箱，尾号 ecom",
    });

    reveal.focus();
    expect(document.activeElement).toBe(reveal);
    fireEvent.click(reveal);

    const remask = await within(row).findByRole("button", {
      name: "重新遮挡邮箱，尾号 ecom",
    });
    expect(document.activeElement).toBe(remask);
    fireEvent.click(remask);

    const revealAgain = within(row).getByRole("button", {
      name: "查看完整邮箱，尾号 ecom",
    });
    expect(document.activeElement).toBe(revealAgain);
    expect(within(row).queryByText("contact@example.test")).not.toBeInTheDocument();
  });

  it("A 揭示 pending 后转到 B，A 完成不抢 B 的焦点", async () => {
    const pending = deferred<string>();
    mocks.revealPhone.mockReturnValueOnce(pending.promise);
    render(<EnterpriseDetail detail={DETAIL} />);
    const phoneList = screen.getByRole("list", { name: "企业电话" });
    const first = within(phoneList).getByRole("listitem", { name: /尾号 0000/ });
    const second = within(phoneList).getByRole("listitem", { name: /尾号 1111/ });
    const revealA = within(first).getByRole("button", {
      name: "查看完整电话，尾号 0000",
    });
    const revealB = within(second).getByRole("button", {
      name: "查看完整电话，尾号 1111",
    });

    revealA.focus();
    fireEvent.click(revealA);
    revealB.focus();
    expect(document.activeElement).toBe(revealB);

    await act(async () => pending.resolve("13800000000"));
    expect(await within(first).findByText("13800000000")).toBeVisible();
    expect(document.activeElement).toBe(revealB);
  });

  it("失败恢复只在本行仍持有焦点或被卸载到 body 时聚焦按钮", async () => {
    const stays = deferred<string>();
    mocks.revealPhone.mockReturnValueOnce(stays.promise);
    const firstRender = render(<EnterpriseDetail detail={DETAIL} />);
    const firstList = screen.getByRole("list", { name: "企业电话" });
    const firstRow = within(firstList).getByRole("listitem", {
      name: /尾号 0000/,
    });
    const firstReveal = within(firstRow).getByRole("button", {
      name: "查看完整电话，尾号 0000",
    });
    firstReveal.focus();
    fireEvent.click(firstReveal);
    document.body.tabIndex = -1;
    document.body.focus();
    expect(document.activeElement).toBe(document.body);
    await act(async () => stays.reject(new Error("failed")));
    const restored = await within(firstRow).findByRole("button", {
      name: "查看完整电话，尾号 0000",
    });
    await waitFor(() => expect(document.activeElement).toBe(restored));
    document.body.removeAttribute("tabindex");
    firstRender.unmount();

    const moves = deferred<string>();
    mocks.revealPhone.mockReturnValueOnce(moves.promise);
    render(<EnterpriseDetail detail={DETAIL} />);
    const nextList = screen.getByRole("list", { name: "企业电话" });
    const rowA = within(nextList).getByRole("listitem", { name: /尾号 0000/ });
    const rowB = within(nextList).getByRole("listitem", { name: /尾号 1111/ });
    const revealA = within(rowA).getByRole("button", {
      name: "查看完整电话，尾号 0000",
    });
    const revealB = within(rowB).getByRole("button", {
      name: "查看完整电话，尾号 1111",
    });
    revealA.focus();
    fireEvent.click(revealA);
    revealB.focus();
    await act(async () => moves.reject(new Error("failed")));
    await within(rowA).findByRole("button", {
      name: "查看完整电话，尾号 0000",
    });
    expect(document.activeElement).toBe(revealB);
  });

  it("邮箱揭示失败只显示该行错误，不暴露多余值", async () => {
    mocks.revealEmail.mockRejectedValueOnce(new Error("raw audit failure"));
    render(<EnterpriseDetail detail={DETAIL} />);
    const emailList = screen.getByRole("list", { name: "企业邮箱" });
    const row = within(emailList).getByRole("listitem", { name: /尾号 ecom/ });

    fireEvent.click(
      within(row).getByRole("button", { name: "查看完整邮箱，尾号 ecom" }),
    );

    await waitFor(() =>
      expect(within(row).getByRole("alert")).toHaveTextContent(/读取失败/),
    );
    expect(within(row).getByText("***ecom")).toBeVisible();
    expect(within(row).queryByText("raw audit failure")).not.toBeInTheDocument();
    expect(mocks.revealEmail).toHaveBeenCalledWith("email-1");
  });

  it.each([
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
    "mailto:test@example.test",
  ])("危险或非 http(s) 网站 %s 只显示原文，不生成链接", (website) => {
    render(<EnterpriseDetail detail={{ ...DETAIL, website }} />);

    expect(screen.getByText(website)).toBeVisible();
    expect(screen.getByText("地址格式无效")).toBeVisible();
    expect(screen.queryByRole("link", { name: website })).not.toBeInTheDocument();
  });
});
