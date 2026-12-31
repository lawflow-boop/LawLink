import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { IntakeApprovalContent, IntakeReviewValue } from "@/app/(app)/approvals/intake-approval-content";
afterEach(cleanup);
describe("立案详情人工核查展示", () => {
  it("审批资料直接明文展示", () => {
    render(<IntakeReviewValue label="联系电话" value="TEST-PHONE" />);
    expect(screen.getByText("TEST-PHONE")).toBeInTheDocument();
  });
  it("无检索时不能显示无冲突结论", () => {
    render(<IntakeApprovalContent detail={{ sections: [], rounds: [], currentParties: [], checks: [] }} />);
    expect(screen.getByText(/尚未运行利益冲突检索/)).toBeInTheDocument();
    expect(screen.getByText(/不能代替审批判断/)).toBeInTheDocument();
  });
  it("展开相同、相似和证件结果，具体结果先于结论", () => {
    const base = { id: "exact", hitType: "HISTORICAL_PARTY", matchedField: "name", matchedValue: "测试公司", matchedName: "测试公司", matchedRatio: 1, severity: "LOW" as const, reason: "历史同名记录", intake: null, matter: { code: "TEST-001", title: "测试历史案件", ownerName: "测试律师", roles: "委托方" } };
    render(<IntakeApprovalContent view="conflicts" detail={{ sections: [], rounds: [], currentParties: [{ role: "OPPOSING_PARTY", name: "本案测试对方", idNumber: "" }], checks: [{
      id: "check", checkedAt: new Date(), conclusion: "待人工核实", source: "历史记录", decidedBy: null, decidedAt: null, note: null, coversCurrentParties: true, queries: [], sameNameClients: [], idMatchedClients: [], clientOwnershipNotes: [], firmMemberNotes: [], waivers: [],
      waiverGate: { relevant: 0, pending: 0, satisfied: true },
      hits: [base, { ...base, id: "similar", matchedName: "测试公司分公司", matchedRatio: 0.6 }, { ...base, id: "id", matchedField: "idNumber", matchedValue: "TEST-SECRET-ID" }, { ...base, id: "old", matchedField: "legacy" }]
    }] }} />);
    const results = screen.getByRole("region", { name: "具体检索结果" });
    expect(screen.getByText("本案测试对方")).toBeInTheDocument();
    expect(screen.getByText("对方")).toBeInTheDocument();
    expect(screen.queryByText("角色未记录")).not.toBeInTheDocument();
    expect(within(results).getByRole("region", { name: "名称相同结果" })).toHaveTextContent("测试公司");
    expect(within(results).getByRole("region", { name: "名称相似结果" })).toHaveTextContent("测试公司分公司");
    expect(within(results).getByRole("region", { name: "其他历史匹配结果" })).toBeInTheDocument();
    expect(results).toHaveTextContent("TEST-001 · 测试历史案件");
    expect(results).toHaveTextContent("不代表同一主体概率");
    expect(results.compareDocumentPosition(screen.getByText("当前保存结论")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "证件一致结果" }))).toBeDefined();
    expect(screen.getByText("TEST-SECRET-ID")).toBeInTheDocument();
  });

  it("审批详情展示所内成员同名软提示与案源提示（非阻断）", () => {
    render(<IntakeApprovalContent view="conflicts" detail={{ sections: [], rounds: [], currentParties: [], checks: [{
      id: "check", checkedAt: new Date(), conclusion: "待人工核实", source: "历史记录", decidedBy: null, decidedAt: null, note: null, coversCurrentParties: true, queries: [], sameNameClients: [], idMatchedClients: [],
      clientOwnershipNotes: [{ clientName: "华东置业", matchedField: "name", ownerNames: ["张律师"], note: "客户「华东置业」已由 张律师 律师承办" }],
      firmMemberNotes: [{ memberName: "张三", matchedField: "name", queryRole: "OPPOSING_PARTY", note: "本所成员「张三」与检索主体同名，为本次对方，请核对是否为同一人" }],
      waivers: [],
      waiverGate: { relevant: 0, pending: 0, satisfied: true },
      hits: []
    }] }} />);
    expect(screen.getByText(/本所成员同名提示/)).toBeInTheDocument();
    expect(screen.getByText(/请核对是否为同一人/)).toBeInTheDocument();
    expect(screen.getByText(/所内业务协调/)).toBeInTheDocument();
    expect(screen.getByText(/已由 张律师 律师承办/)).toBeInTheDocument();
  });

  it("本所成员证件级命中在审批详情列为 BLOCKING 冲突（本所成员 · 证件级命中）", () => {
    render(<IntakeApprovalContent view="conflicts" detail={{ sections: [], rounds: [], currentParties: [], checks: [{
      id: "check", checkedAt: new Date(), conclusion: "待人工核实", source: "历史记录", decidedBy: null, decidedAt: null, note: null, coversCurrentParties: true, queries: [], sameNameClients: [], idMatchedClients: [], clientOwnershipNotes: [], firmMemberNotes: [], waivers: [],
      waiverGate: { relevant: 1, pending: 1, satisfied: false },
      hits: [{ id: "member", hitType: "FIRM_MEMBER", matchedField: "idNumber", matchedValue: "11010119900101123X", matchedName: "王律师", matchedRatio: 1, severity: "BLOCKING" as const, reason: "本所成员「王律师」为当事人（证件级命中），构成不能代理冲突", intake: null, matter: null }]
    }] }} />);
    const results = screen.getByRole("region", { name: "具体检索结果" });
    expect(within(results).getByRole("region", { name: "证件一致结果" })).toBeInTheDocument();
    expect(screen.getByText("本所成员 · 证件级命中")).toBeInTheDocument();
    expect(screen.getByText(/为当事人（证件级命中），构成不能代理冲突/)).toBeInTheDocument();
    expect(screen.getByText(/未排除冲突前不能转正式案件/)).toBeInTheDocument();
  });

  it("冲突核查视图固定展示近亲属/利害关系自查提醒（纯静态，无命中也显示）", () => {
    render(<IntakeApprovalContent view="conflicts" detail={{ sections: [], rounds: [], currentParties: [], checks: [] }} />);
    expect(screen.getByText(/系统不登记本所成员的近亲属及投资关联/)).toBeInTheDocument();
    expect(screen.getByText(/本项需人工核实/)).toBeInTheDocument();
  });

  it("高风险命中无豁免时审批详情提示需豁免复核", () => {
    render(<IntakeApprovalContent view="conflicts" detail={{ sections: [], rounds: [], currentParties: [], checks: [{
      id: "check", checkedAt: new Date(), conclusion: "待人工核实", source: "历史记录", decidedBy: null, decidedAt: null, note: null, coversCurrentParties: true, queries: [], sameNameClients: [], idMatchedClients: [], clientOwnershipNotes: [], firmMemberNotes: [], waivers: [],
      waiverGate: { relevant: 1, pending: 1, satisfied: false },
      hits: [{ id: "h", hitType: "HISTORICAL_PARTY", matchedField: "name", matchedValue: "甲公司", matchedName: "甲公司", matchedRatio: 1, severity: "BLOCKING" as const, reason: "历史案件当事人命中", intake: null, matter: { code: "T-001", title: "历史案件", ownerName: "律师", roles: "委托方" } }]
    }] }} />);
    expect(screen.getByText(/需放行复核：存在高风险\/阻塞命中，须由律所指定的冲突放行复核人处理/)).toBeInTheDocument();
    expect(screen.getByText(/证件一致的签核书面豁免并附当事人知情同意书等附件/)).toBeInTheDocument();
  });

  it("已签核书面豁免时审批详情显示份数与复核人", () => {
    render(<IntakeApprovalContent view="conflicts" detail={{ sections: [], rounds: [], currentParties: [], checks: [{
      id: "check", checkedAt: new Date(), conclusion: "可承接", source: "历史记录", decidedBy: null, decidedAt: null, note: null, coversCurrentParties: true, queries: [], sameNameClients: [], idMatchedClients: [], clientOwnershipNotes: [], firmMemberNotes: [],
      waivers: [{ id: "w1", kind: "WAIVER", matchedName: null, approverName: "张合伙人", documentName: "当事人知情同意书.pdf", reason: "已披露并取得书面同意", createdAt: new Date(), valid: true, invalidReason: null }],
      waiverGate: { relevant: 1, pending: 0, satisfied: true },
      hits: [{ id: "h", hitType: "HISTORICAL_PARTY", matchedField: "name", matchedValue: "甲公司", matchedName: "甲公司", matchedRatio: 1, severity: "HIGH" as const, reason: "历史案件当事人命中", intake: null, matter: { code: "T-001", title: "历史案件", ownerName: "律师", roles: "委托方" } }]
    }] }} />);
    expect(screen.getByText(/高风险命中已全部处理（有效书面豁免 1 份 · 有效非同一主体认定 0 项；复核人：张合伙人）/)).toBeInTheDocument();
    expect(screen.queryByText(/需放行复核/)).not.toBeInTheDocument();
  });

  it("已签核豁免全部失效时审批详情提示须重新签核（与放行门禁同口径）", () => {
    render(<IntakeApprovalContent view="conflicts" detail={{ sections: [], rounds: [], currentParties: [], checks: [{
      id: "check", checkedAt: new Date(), conclusion: "可承接", source: "历史记录", decidedBy: null, decidedAt: null, note: null, coversCurrentParties: true, queries: [], sameNameClients: [], idMatchedClients: [], clientOwnershipNotes: [], firmMemberNotes: [],
      waivers: [{ id: "w1", kind: "WAIVER", matchedName: null, approverName: "张合伙人", documentName: "当事人知情同意书.pdf", reason: "已披露并取得书面同意", createdAt: new Date(), valid: false, invalidReason: "书面豁免附件已删除" }],
      waiverGate: { relevant: 1, pending: 1, satisfied: false },
      hits: [{ id: "h", hitType: "HISTORICAL_PARTY", matchedField: "name", matchedValue: "甲公司", matchedName: "甲公司", matchedRatio: 1, severity: "HIGH" as const, reason: "历史案件当事人命中", intake: null, matter: null }]
    }] }} />);
    expect(screen.getByText(/已有复核记录 1 份，仍有 1 条高风险命中未处理/)).toBeInTheDocument();
  });

  it("仅名称命中已认定为非同一主体时审批详情显示认定份数与复核人", () => {
    render(<IntakeApprovalContent view="conflicts" detail={{ sections: [], rounds: [], currentParties: [], checks: [{
      id: "check", checkedAt: new Date(), conclusion: "可承接", source: "历史记录", decidedBy: null, decidedAt: null, note: null, coversCurrentParties: true, queries: [], sameNameClients: [], idMatchedClients: [], clientOwnershipNotes: [], firmMemberNotes: [],
      waivers: [{ id: "w1", kind: "NOT_SAME_SUBJECT", matchedName: "甲公司", approverName: "王复核人", documentName: null, reason: "双方证件号不同", createdAt: new Date(), valid: true, invalidReason: null }],
      waiverGate: { relevant: 1, pending: 0, satisfied: true },
      hits: [{ id: "h", hitType: "HISTORICAL_PARTY", matchedField: "name", matchedValue: "甲公司", matchedName: "甲公司", matchedRatio: 1, severity: "HIGH" as const, reason: "历史案件当事人命中", intake: null, matter: null }]
    }] }} />);
    expect(screen.getByText(/高风险命中已全部处理（有效书面豁免 0 份 · 有效非同一主体认定 1 项；复核人：王复核人）/)).toBeInTheDocument();
    expect(screen.queryByText(/需放行复核/)).not.toBeInTheDocument();
  });

  it("命中案件已结案或归档满一年时审批详情不再要求放行复核", () => {
    render(<IntakeApprovalContent view="conflicts" detail={{ sections: [], rounds: [], currentParties: [], checks: [{
      id: "check", checkedAt: new Date(), conclusion: "可承接", source: "历史记录", decidedBy: null, decidedAt: null, note: null, coversCurrentParties: true, queries: [], sameNameClients: [], idMatchedClients: [], clientOwnershipNotes: [], firmMemberNotes: [],
      waivers: [],
      waiverGate: { relevant: 0, pending: 0, satisfied: true },
      hits: [{ id: "h", hitType: "HISTORICAL_PARTY", matchedField: "name", matchedValue: "甲公司", matchedName: "甲公司", matchedRatio: 1, severity: "HIGH" as const, reason: "历史案件当事人命中", intake: null, matter: null }]
    }] }} />);
    expect(screen.queryByText(/需放行复核/)).not.toBeInTheDocument();
    expect(screen.queryByText(/高风险命中已全部处理/)).not.toBeInTheDocument();
  });

});
