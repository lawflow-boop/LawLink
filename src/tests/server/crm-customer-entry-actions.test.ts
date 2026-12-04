// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ActionError } from "@/lib/action-error";
import type {
  EnterpriseCustomerCreateInput,
  IndividualCustomerCreateInput,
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

beforeEach(() => {
  vi.resetAllMocks();
});

describe("销售快捷建档 Server Actions", () => {
  it("文件级 use server，且只导出四个 async 动作", async () => {
    const source = readFileSync(
      path.join(
        process.cwd(),
        "src/server/crm/customer-entry/actions.ts",
      ),
      "utf8",
    );

    expect(source.trimStart().startsWith('"use server";')).toBe(true);
    const exportDeclarations = source.match(/^export .+$/gm) ?? [];
    expect(exportDeclarations).toHaveLength(4);
    for (const declaration of exportDeclarations) {
      expect(declaration.startsWith("export async function")).toBe(true);
    }

    expect(Object.keys(actions).sort()).toEqual([
      "createSalesCustomerWithLeadAction",
      "previewSalesEnterpriseCandidateAction",
      "searchSalesEnterpriseCandidatesAction",
      "searchSalesIndividualDuplicatesAction",
    ]);
    for (const action of Object.values(actions)) {
      expect(action.constructor.name).toBe("AsyncFunction");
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

    expect(
      mocks.searchSalesEnterpriseCandidates,
    ).toHaveBeenCalledOnce();
    expect(
      mocks.searchSalesEnterpriseCandidates.mock.calls[0][0],
    ).toBe(input);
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

    expect(
      mocks.previewSalesEnterpriseCandidate,
    ).toHaveBeenCalledOnce();
    expect(
      mocks.previewSalesEnterpriseCandidate.mock.calls[0][0],
    ).toBe(ENTERPRISE_ID);
    expect(result).toBe(enterprisePreview);
  });

  it("个人疑似重复检索精确委托并原样返回安全结果", async () => {
    const input = {
      name: "张三",
      phone: "13800000000",
    };
    mocks.searchSalesIndividualDuplicates.mockResolvedValueOnce(
      individualSearchResult,
    );

    const result =
      await actions.searchSalesIndividualDuplicatesAction(input);

    expect(
      mocks.searchSalesIndividualDuplicates,
    ).toHaveBeenCalledOnce();
    expect(
      mocks.searchSalesIndividualDuplicates.mock.calls[0][0],
    ).toBe(input);
    expect(result).toBe(individualSearchResult);
  });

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
      mocks.createSalesCustomerWithLead.mock.calls[0][0],
    ).toBe(enterpriseInput);
    expect(
      mocks.createSalesCustomerWithLead.mock.calls[1][0],
    ).toBe(individualInput);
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
});
