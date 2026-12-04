// @vitest-environment node
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ActionError,
  actionErrorMessage,
} from "@/lib/action-error";
import type {
  EnterpriseCustomerCreateInput,
  IndividualCustomerCreateInput,
  SalesIndividualDuplicateSearchInput,
} from "@/server/crm/customer-entry/schemas";

const mocks = vi.hoisted(() => ({
  searchSalesEnterpriseCandidates: vi.fn(),
  previewSalesEnterpriseCandidate: vi.fn(),
  searchSalesIndividualDuplicates: vi.fn(),
  createSalesCustomerWithLead: vi.fn(),
}));

vi.mock("@/server/crm/customer-entry/search", () => ({
  searchSalesEnterpriseCandidates:
    mocks.searchSalesEnterpriseCandidates,
  previewSalesEnterpriseCandidate:
    mocks.previewSalesEnterpriseCandidate,
  searchSalesIndividualDuplicates:
    mocks.searchSalesIndividualDuplicates,
}));

vi.mock("@/server/crm/customer-entry/create", () => ({
  createSalesCustomerWithLead:
    mocks.createSalesCustomerWithLead,
}));

import * as actions from "@/server/crm/customer-entry/actions";

const NOW = new Date("2026-12-05T08:00:00.000Z");
const OPERATION_ID = "11111111-1111-4111-8111-111111111111";
const ENTERPRISE_ID = "cmcrmarchive000000000001";
const CLIENT_ID = "cmcrmclient000000000001";
const LEAD_ID = "cmcrmlead000000000001";

const enterpriseSearchResult = {
  items: [
    {
      id: ENTERPRISE_ID,
      name: "测试企业有限公司",
      unifiedSocialCreditCode: "91440300MA5T000001",
      legalRepresentative: "张三",
      registrationStatus: "存续",
      province: "广东省",
      city: "深圳市",
      district: "南山区",
      industry: "软件和信息技术服务业",
      maskedPrimaryPhone: "***0000",
      rank: 1000,
      updatedAt: NOW,
      relation: {
        status: "REUSE" as const,
        clientId: CLIENT_ID,
      },
    },
  ],
  total: 1,
  page: 1,
  pageSize: 30,
  atLimit: false,
};

const enterprisePreview = {
  id: ENTERPRISE_ID,
  name: "测试企业有限公司",
  unifiedSocialCreditCode: "91440300MA5T000001",
  legalRepresentative: "张三",
  registrationStatus: "存续",
  province: "广东省",
  city: "深圳市",
  district: "南山区",
  registeredAddress: "深圳市南山区测试路 1 号",
  industry: "软件和信息技术服务业",
  maskedPrimaryPhone: "***0000",
  relation: {
    status: "OWN_OPEN" as const,
    clientId: CLIENT_ID,
    leadId: LEAD_ID,
  },
};

const individualSearchResult = {
  items: [
    {
      id: CLIENT_ID,
      displayName: "张*",
      matchStrength: "WEAK" as const,
      relation: {
        status: "REUSE" as const,
        clientId: CLIENT_ID,
      },
    },
  ],
};

const createResult = {
  ok: true as const,
  createdClient: true,
  createdLead: true,
  clientId: CLIENT_ID,
  leadId: LEAD_ID,
};

const reusedCreateResult = {
  ...createResult,
  createdClient: false,
  createdLead: false,
};

const enterpriseInput: EnterpriseCustomerCreateInput = {
  kind: "ENTERPRISE",
  enterpriseArchiveId: ENTERPRISE_ID,
  contactName: "王经理",
  contactPhone: "13800000000",
  operationId: OPERATION_ID,
  lead: {
    title: "合同纠纷咨询",
  },
};

const individualInput: IndividualCustomerCreateInput = {
  kind: "INDIVIDUAL",
  name: "张三",
  phone: "13800000000",
  operationId: OPERATION_ID,
  lead: {
    title: "劳动争议咨询",
  },
};

const individualSearchInput: SalesIndividualDuplicateSearchInput = {
  name: "张三",
  phone: "13800000000",
};

function callIndividualSearchAction(args: unknown[]) {
  return Reflect.apply(
    actions.searchSalesIndividualDuplicatesAction,
    undefined,
    args,
  );
}

const invalidIndividualSearchCalls: Array<{
  label: string;
  args: unknown[];
}> = [
  { label: "null", args: [null] },
  { label: "undefined", args: [undefined] },
  { label: "无参数", args: [] },
  {
    label: "额外字段",
    args: [{ name: "张三", role: "SUPER_ADMIN" }],
  },
  {
    label: "121 字符姓名",
    args: [{ name: "张".repeat(121) }],
  },
  {
    label: "超长手机号",
    args: [{ phone: "1".repeat(31) }],
  },
  {
    label: "非法手机号",
    args: [{ name: "张三", phone: "not-a-phone" }],
  },
  {
    label: "10 位中国手机号",
    args: [{ name: "张三", phone: "1380000000" }],
  },
  {
    label: "3-3-4 分组 10 位号码",
    args: [{ name: "张三", phone: "138 000 0000" }],
  },
  {
    label: "+86 10 位中国手机号",
    args: [{ name: "张三", phone: "+86 138 000 0000" }],
  },
  {
    label: "12 位中国手机号",
    args: [{ name: "张三", phone: "138000000000" }],
  },
  {
    label: "无国际上下文的美国号码",
    args: [{ name: "张三", phone: "141555526710" }],
  },
  {
    label: "ext 扩展号",
    args: [{ name: "张三", phone: "13800000000 ext123" }],
  },
  {
    label: "转扩展号",
    args: [{ name: "张三", phone: "13800000000 转123" }],
  },
  {
    label: "括号扩展号",
    args: [{ name: "张三", phone: "13800000000 (123)" }],
  },
  {
    label: "连字符扩展号",
    args: [{ name: "张三", phone: "13800000000-123" }],
  },
  {
    label: "NFKC 扩张后超长姓名",
    args: [{ name: "ﬃ".repeat(60) }],
  },
  {
    label: "NFKC 扩张后超长姓名和有效手机",
    args: [
      {
        name: "ﬃ".repeat(60),
        phone: "13800000000",
      },
    ],
  },
];

beforeEach(() => {
  vi.resetAllMocks();
});

describe("销售快捷建档 Server Actions", () => {
  it("文件首行为 use server，且只导出四个 AsyncFunction 动作", () => {
    const source = readFileSync(
      new URL(
        "../../server/crm/customer-entry/actions.ts",
        import.meta.url,
      ),
      "utf8",
    );
    expect(source.replace(/^\uFEFF/, "").split(/\r?\n/, 1)[0]).toBe(
      '"use server";',
    );

    expect(Object.keys(actions).sort()).toEqual([
      "createSalesCustomerWithLeadAction",
      "previewSalesEnterpriseCandidateAction",
      "searchSalesEnterpriseCandidatesAction",
      "searchSalesIndividualDuplicatesAction",
    ]);
    for (const action of Object.values(actions)) {
      expect(typeof action).toBe("function");
      expect(Object.prototype.toString.call(action)).toBe(
        "[object AsyncFunction]",
      );
      expect(action.length).toBe(1);
    }
  });

  it("企业候选检索精确委托并原样返回安全结果", async () => {
    const input = { query: "测试企业" };
    mocks.searchSalesEnterpriseCandidates.mockResolvedValueOnce(
      enterpriseSearchResult,
    );

    const result =
      await actions.searchSalesEnterpriseCandidatesAction(input);

    expect(mocks.searchSalesEnterpriseCandidates.mock.calls).toHaveLength(
      1,
    );
    expect(
      mocks.searchSalesEnterpriseCandidates,
    ).toHaveBeenNthCalledWith(1, input);
    expect(result).toBe(enterpriseSearchResult);
  });

  it("企业可信预览精确委托并原样返回安全结果", async () => {
    mocks.previewSalesEnterpriseCandidate.mockResolvedValueOnce(
      enterprisePreview,
    );

    const result =
      await actions.previewSalesEnterpriseCandidateAction(
        ENTERPRISE_ID,
      );

    expect(mocks.previewSalesEnterpriseCandidate.mock.calls).toHaveLength(
      1,
    );
    expect(
      mocks.previewSalesEnterpriseCandidate,
    ).toHaveBeenNthCalledWith(1, ENTERPRISE_ID);
    expect(result).toBe(enterprisePreview);
  });

  it("个人疑似重复检索精确委托并原样返回安全结果", async () => {
    mocks.searchSalesIndividualDuplicates.mockResolvedValueOnce(
      individualSearchResult,
    );

    const result =
      await actions.searchSalesIndividualDuplicatesAction(
        individualSearchInput,
      );

    expect(mocks.searchSalesIndividualDuplicates.mock.calls).toHaveLength(
      1,
    );
    expect(
      mocks.searchSalesIndividualDuplicates,
    ).toHaveBeenNthCalledWith(1, individualSearchInput);
    expect(result).toBe(individualSearchResult);
  });

  it("个人疑似重复检索在委托前归一化分组主号码", async () => {
    mocks.searchSalesIndividualDuplicates.mockResolvedValueOnce(
      individualSearchResult,
    );

    await actions.searchSalesIndividualDuplicatesAction({
      name: "张三",
      phone: "138 0000 0000",
    });

    expect(
      mocks.searchSalesIndividualDuplicates,
    ).toHaveBeenCalledWith({
      name: "张三",
      phone: "13800000000",
    });
  });

  it.each(invalidIndividualSearchCalls)(
    "个人疑似重复 action 拒绝 $label 且不调用服务",
    async ({ args }) => {
      const error = await callIndividualSearchAction(args).catch(
        (caught: unknown) => caught,
      );

      expect(error).toBeInstanceOf(ActionError);
      expect(error).toMatchObject({
        message: "请至少填写姓名或有效手机号",
        digest: "ACTION_ERROR:请至少填写姓名或有效手机号",
      });
      expect(
        mocks.searchSalesIndividualDuplicates,
      ).not.toHaveBeenCalled();
    },
  );

  it("企业和个人创建共用同一服务并原样传递判别输入", async () => {
    mocks.createSalesCustomerWithLead
      .mockResolvedValueOnce(createResult)
      .mockResolvedValueOnce(reusedCreateResult);

    const enterpriseResult =
      await actions.createSalesCustomerWithLeadAction(
        enterpriseInput,
      );
    const individualResult =
      await actions.createSalesCustomerWithLeadAction(
        individualInput,
      );

    expect(
      mocks.createSalesCustomerWithLead,
    ).toHaveBeenCalledTimes(2);
    expect(
      mocks.createSalesCustomerWithLead,
    ).toHaveBeenNthCalledWith(1, enterpriseInput);
    expect(
      mocks.createSalesCustomerWithLead,
    ).toHaveBeenNthCalledWith(2, individualInput);
    expect(enterpriseResult).toBe(createResult);
    expect(individualResult).toBe(reusedCreateResult);
  });

  it("四个动作都原样传播服务层错误", async () => {
    const error = new ActionError("服务层稳定业务错误");

    mocks.searchSalesEnterpriseCandidates.mockRejectedValueOnce(
      error,
    );
    await expect(
      actions.searchSalesEnterpriseCandidatesAction({
        query: "测试企业",
      }),
    ).rejects.toBe(error);

    mocks.previewSalesEnterpriseCandidate.mockRejectedValueOnce(
      error,
    );
    await expect(
      actions.previewSalesEnterpriseCandidateAction(ENTERPRISE_ID),
    ).rejects.toBe(error);

    mocks.searchSalesIndividualDuplicates.mockRejectedValueOnce(
      error,
    );
    await expect(
      actions.searchSalesIndividualDuplicatesAction({
        name: "张三",
        phone: "13800000000",
      }),
    ).rejects.toBe(error);

    mocks.createSalesCustomerWithLead.mockRejectedValueOnce(error);
    await expect(
      actions.createSalesCustomerWithLeadAction(
        individualInput,
      ),
    ).rejects.toBe(error);
  });

  it("actionErrorMessage 可从生产 Flight digest 提取固定中文", () => {
    const flightError = Object.assign(
      new Error("Minified React error #441"),
      {
        digest:
          "ACTION_ERROR:查询过于频繁，请稍后再试",
      },
    );

    expect(actionErrorMessage(flightError)).toBe(
      "查询过于频繁，请稍后再试",
    );
  });
});
