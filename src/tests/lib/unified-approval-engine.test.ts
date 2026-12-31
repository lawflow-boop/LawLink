// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  compileApprovalSteps,
  matchApprovalRoute,
  parseUnifiedToggles,
  type ResolvedItemInput,
  type RouteLike
} from "@/lib/approvals/unified-types";

function route(overrides: Partial<RouteLike> & { id: string; action: RouteLike["action"] }): RouteLike {
  return {
    name: overrides.id,
    priority: 100,
    isDefault: false,
    sealTypes: [],
    sealDocTypeIds: [],
    matterCategories: [],
    isTeamAffair: null,
    signMode: "OR",
    approverUserIds: ["u_firm1"],
    useDirectorDefault: false,
    active: true,
    ...overrides
  };
}

function item(overrides: Partial<ResolvedItemInput> & { key: string; action: ResolvedItemInput["action"] }): ResolvedItemInput {
  return {
    label: overrides.key,
    routeId: "r1",
    routeName: "默认规则",
    signMode: "OR",
    approverUserIds: ["u_firm1"],
    usedDirectorDefault: false,
    ...overrides
  };
}

const noTeam = { isTeamAffair: false, teamId: null, teamName: null, leaderId: null, skippedBecauseSelf: false };

describe("统一审批路由表匹配", () => {
  it("按优先级首条命中生效，不命中回落默认规则，停用规则不参与", () => {
    const routes: RouteLike[] = [
      route({ id: "r_default", action: "SEAL_APPROVE", isDefault: true, priority: 9999, approverUserIds: ["u_def"] }),
      route({ id: "r_disabled", action: "SEAL_APPROVE", priority: 1, sealDocTypeIds: ["sdt_opinion"], active: false, approverUserIds: ["u_off"] }),
      route({ id: "r_opinion", action: "SEAL_APPROVE", priority: 20, sealDocTypeIds: ["sdt_opinion"], approverUserIds: ["u_op"] }),
      route({ id: "r_director", action: "SEAL_APPROVE", priority: 10, sealTypes: ["LEGAL_REP_SEAL"], useDirectorDefault: true, approverUserIds: [] })
    ];

    // 主任章先命中 priority=10
    expect(matchApprovalRoute(routes, { action: "SEAL_APPROVE", sealType: "LEGAL_REP_SEAL", sealDocTypeId: "sdt_opinion", isTeamAffair: true })?.id).toBe("r_director");
    // 公章 + 法律意见书命中 priority=20（跳过停用的 priority=1）
    expect(matchApprovalRoute(routes, { action: "SEAL_APPROVE", sealType: "OFFICIAL_SEAL", sealDocTypeId: "sdt_opinion", isTeamAffair: true })?.id).toBe("r_opinion");
    // 公章 + 律师函回落默认规则
    expect(matchApprovalRoute(routes, { action: "SEAL_APPROVE", sealType: "OFFICIAL_SEAL", sealDocTypeId: "sdt_letter", isTeamAffair: false })?.id).toBe("r_default");
  });

  it("支持案件类型与是否团队事务条件组合匹配", () => {
    const routes: RouteLike[] = [
      route({ id: "r_crim_team", action: "INTAKE_APPROVE", priority: 10, matterCategories: ["CRIMINAL"], isTeamAffair: true, approverUserIds: ["u_crim"] }),
      route({ id: "r_non_team", action: "INTAKE_APPROVE", priority: 20, isTeamAffair: false, approverUserIds: ["u_ind"] }),
      route({ id: "r_def", action: "INTAKE_APPROVE", isDefault: true, approverUserIds: ["u_def"] })
    ];
    expect(matchApprovalRoute(routes, { action: "INTAKE_APPROVE", matterCategory: "CRIMINAL", isTeamAffair: true })?.id).toBe("r_crim_team");
    expect(matchApprovalRoute(routes, { action: "INTAKE_APPROVE", matterCategory: "CRIMINAL", isTeamAffair: false })?.id).toBe("r_non_team");
    expect(matchApprovalRoute(routes, { action: "INTAKE_APPROVE", matterCategory: "CIVIL_COMMERCIAL", isTeamAffair: true })?.id).toBe("r_def");
  });

  it("事项级开关默认 7 类全开，支持单类关闭回退", () => {
    const defaults = parseUnifiedToggles(null);
    expect(Object.values(defaults).every(Boolean)).toBe(true);
    const partial = parseUnifiedToggles({ SEAL_APPROVE: false });
    expect(partial.SEAL_APPROVE).toBe(false);
    expect(partial.REIMBURSE_APPROVE).toBe(true);
  });
});

describe("统一审批链编译：串行/并签/或签、团队步、同人合并、环路与自审", () => {
  it("串行按序拆分为连续步骤，仅第一步为 ACTIVE", () => {
    const steps = compileApprovalSteps({
      requesterId: "u_req",
      allowSelfApproval: false,
      team: noTeam,
      items: [item({ key: "i1", action: "SEAL_APPROVE", signMode: "SERIAL", approverUserIds: ["u1", "u2", "u3"] })]
    });
    expect(steps.map((s) => ({ order: s.stepOrder, users: s.userIds, status: s.status }))).toEqual([
      { order: 1, users: ["u1"], status: "ACTIVE" },
      { order: 2, users: ["u2"], status: "WAITING" },
      { order: 3, users: ["u3"], status: "WAITING" }
    ]);
  });

  it("并签 AND 与或签 OR 编为单步多人", () => {
    const andSteps = compileApprovalSteps({
      requesterId: "u_req",
      allowSelfApproval: false,
      team: noTeam,
      items: [item({ key: "i1", action: "INVOICE_APPROVE", signMode: "AND", approverUserIds: ["u1", "u2"] })]
    });
    expect(andSteps).toHaveLength(1);
    expect(andSteps[0]).toMatchObject({ signMode: "AND", userIds: ["u1", "u2"], status: "ACTIVE" });

    const orSteps = compileApprovalSteps({
      requesterId: "u_req",
      allowSelfApproval: false,
      team: noTeam,
      items: [item({ key: "i1", action: "INVOICE_APPROVE", signMode: "OR", approverUserIds: ["u1", "u2"] })]
    });
    expect(orSteps).toHaveLength(1);
    expect(orSteps[0]).toMatchObject({ signMode: "OR", userIds: ["u1", "u2"], status: "ACTIVE" });
  });

  it("团队事务固定前置团队负责人；申请人本人即负责人时记录 SKIPPED 直入所级", () => {
    const teamSteps = compileApprovalSteps({
      requesterId: "u_member",
      allowSelfApproval: false,
      team: { isTeamAffair: true, teamId: "t1", teamName: "一组", leaderId: "u_leader", skippedBecauseSelf: false },
      items: [item({ key: "i1", action: "REIMBURSE_APPROVE", signMode: "OR", approverUserIds: ["u_firm1", "u_firm2"] })]
    });
    expect(teamSteps).toHaveLength(2);
    expect(teamSteps[0]).toMatchObject({ stage: "TEAM_LEADER", userIds: ["u_leader"], status: "ACTIVE" });
    expect(teamSteps[1]).toMatchObject({ stage: "FIRM", signMode: "OR", userIds: ["u_firm1", "u_firm2"], status: "WAITING" });

    const leaderSelfSteps = compileApprovalSteps({
      requesterId: "u_leader",
      allowSelfApproval: true,
      team: { isTeamAffair: true, teamId: "t1", teamName: "一组", leaderId: "u_leader", skippedBecauseSelf: true },
      items: [item({ key: "i1", action: "REIMBURSE_APPROVE", signMode: "OR", approverUserIds: ["u_leader", "u_firm2"] })]
    });
    expect(leaderSelfSteps[0]).toMatchObject({ stage: "TEAM_LEADER", status: "SKIPPED" });
    // 报销硬禁自审，即便 allowSelfApproval=true 也剔除 u_leader，仅留 u_firm2
    expect(leaderSelfSteps[1]).toMatchObject({ stage: "FIRM", userIds: ["u_firm2"], status: "ACTIVE" });
  });

  it("报销硬性禁止自审（不受全所 allowSelfApproval=true 影响），其余事项沿用全所开关", () => {
    expect(() =>
      compileApprovalSteps({
        requesterId: "u_only",
        allowSelfApproval: true,
        team: noTeam,
        items: [item({ key: "r", action: "REIMBURSE_APPROVE", signMode: "OR", approverUserIds: ["u_only"] })]
      })
    ).toThrow("报销禁止自审");

    // 非报销事项在 allowSelfApproval=true 时允许自审
    const allowed = compileApprovalSteps({
      requesterId: "u_only",
      allowSelfApproval: true,
      team: noTeam,
      items: [item({ key: "d", action: "DOCUMENT_APPROVE", signMode: "OR", approverUserIds: ["u_only"] })]
    });
    expect(allowed[0].userIds).toEqual(["u_only"]);

    // 非报销事项关闭 allowSelfApproval 后阻断
    expect(() =>
      compileApprovalSteps({
        requesterId: "u_only",
        allowSelfApproval: false,
        team: noTeam,
        items: [item({ key: "d", action: "DOCUMENT_APPROVE", signMode: "OR", approverUserIds: ["u_only"] })]
      })
    ).toThrow("扣除申请人本人后无可用审批人");
  });

  it("同一人跨步合并：团队负责人兼所级审批人合并为一步；公章+主任章重叠审批人合并为一步", () => {
    // 团队负责人 u_leader 同时是所级 OR 候选人之一 → 合并成唯一一步由 u_leader 审批
    const mergedTeam = compileApprovalSteps({
      requesterId: "u_member",
      allowSelfApproval: false,
      team: { isTeamAffair: true, teamId: "t1", teamName: "一组", leaderId: "u_leader", skippedBecauseSelf: false },
      items: [item({ key: "r1", action: "REIMBURSE_APPROVE", signMode: "OR", approverUserIds: ["u_leader", "u_other"] })]
    });
    expect(mergedTeam).toHaveLength(1);
    expect(mergedTeam[0]).toMatchObject({ userIds: ["u_leader"], mergedTeamLeader: true, status: "ACTIVE" });

    // 公章 OR(叶森, 周岚, 王璐) + 主任章 SERIAL(叶森) → 叶森合并成 1 步覆盖双章
    const dualSeal = compileApprovalSteps({
      requesterId: "u_req",
      allowSelfApproval: false,
      team: noTeam,
      items: [
        item({ key: "seal:OFFICIAL_SEAL", action: "SEAL_APPROVE", signMode: "OR", approverUserIds: ["u_yesen", "u_zhoulan", "u_wanglu"] }),
        item({ key: "seal:LEGAL_REP_SEAL", action: "SEAL_APPROVE", signMode: "SERIAL", approverUserIds: ["u_yesen"] })
      ]
    });
    expect(dualSeal).toHaveLength(1);
    expect(dualSeal[0].userIds).toEqual(["u_yesen"]);
    expect(dualSeal[0].itemKeys.sort()).toEqual(["seal:LEGAL_REP_SEAL", "seal:OFFICIAL_SEAL"]);

    // 公章 SERIAL(周岚 → 叶森) + 主任章 SERIAL(叶森) → 周岚第 1 步，叶森第 2 步合并覆盖双章
    const serialDual = compileApprovalSteps({
      requesterId: "u_req",
      allowSelfApproval: false,
      team: noTeam,
      items: [
        item({ key: "seal:OFFICIAL_SEAL", action: "SEAL_APPROVE", signMode: "SERIAL", approverUserIds: ["u_zhoulan", "u_yesen"] }),
        item({ key: "seal:LEGAL_REP_SEAL", action: "SEAL_APPROVE", signMode: "SERIAL", approverUserIds: ["u_yesen"] })
      ]
    });
    expect(serialDual.map((s) => ({ users: s.userIds, items: s.itemKeys.sort() }))).toEqual([
      { users: ["u_zhoulan"], items: ["seal:OFFICIAL_SEAL"] },
      { users: ["u_yesen"], items: ["seal:LEGAL_REP_SEAL", "seal:OFFICIAL_SEAL"] }
    ]);
  });

  it("多事项串行顺序存在环路（甲→乙 与 乙→甲）时提交前阻断", () => {
    expect(() =>
      compileApprovalSteps({
        requesterId: "u_req",
        allowSelfApproval: false,
        team: noTeam,
        items: [
          item({ key: "seal:OFFICIAL_SEAL", action: "SEAL_APPROVE", signMode: "SERIAL", approverUserIds: ["u_a", "u_b"] }),
          item({ key: "seal:LEGAL_REP_SEAL", action: "SEAL_APPROVE", signMode: "SERIAL", approverUserIds: ["u_b", "u_a"] })
        ]
      })
    ).toThrow("串行顺序冲突");
  });

  it("回归 3a：两 OR 交集缩并为单人后同步 rekey，继续吸收含该人的其他 OR 且与团队负责人合并后不重复审批", () => {
    const steps = compileApprovalSteps({
      requesterId: "u_member",
      allowSelfApproval: false,
      team: { isTeamAffair: true, teamId: "t1", teamName: "一队", leaderId: "u_b", skippedBecauseSelf: false },
      items: [
        item({ key: "seal:OFFICIAL_SEAL", action: "SEAL_APPROVE", signMode: "OR", approverUserIds: ["u_a", "u_b"] }),
        item({ key: "seal:CONTRACT_SEAL", action: "SEAL_APPROVE", signMode: "OR", approverUserIds: ["u_b", "u_c"] }),
        item({ key: "seal:FINANCE_SEAL", action: "SEAL_APPROVE", signMode: "OR", approverUserIds: ["u_b", "u_d"] })
      ]
    });
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({
      stepOrder: 1,
      userIds: ["u_b"],
      mergedTeamLeader: true,
      status: "ACTIVE"
    });
    expect(steps[0].itemKeys.sort()).toEqual(["seal:CONTRACT_SEAL", "seal:FINANCE_SEAL", "seal:OFFICIAL_SEAL"]);
  });

  it("回归 3b：团队负责人 L 在所级串行路由中存在前驱（A -> L）时显式抛错阻断，绝不先所级后团队", () => {
    expect(() =>
      compileApprovalSteps({
        requesterId: "u_member",
        allowSelfApproval: false,
        team: { isTeamAffair: true, teamId: "t1", teamName: "一队", leaderId: "u_leader", skippedBecauseSelf: false },
        items: [
          item({ key: "seal:OFFICIAL_SEAL", action: "SEAL_APPROVE", signMode: "SERIAL", approverUserIds: ["u_first", "u_leader"] })
        ]
      })
    ).toThrow("团队事务须先过团队负责人");
  });

  it("回归 3c：重叠 AND 节点合并去重；SERIAL(A,B) 与 AND(A,B) 冲突时显式抛错阻断而非静默丢弃有向边", () => {
    const mergedAnd = compileApprovalSteps({
      requesterId: "u_req",
      allowSelfApproval: false,
      team: noTeam,
      items: [
        item({ key: "seal:OFFICIAL_SEAL", action: "SEAL_APPROVE", signMode: "AND", approverUserIds: ["u_a", "u_b"] }),
        item({ key: "seal:CONTRACT_SEAL", action: "SEAL_APPROVE", signMode: "AND", approverUserIds: ["u_b", "u_c"] })
      ]
    });
    expect(mergedAnd).toHaveLength(1);
    expect(mergedAnd[0].signMode).toBe("AND");
    expect(mergedAnd[0].userIds.sort()).toEqual(["u_a", "u_b", "u_c"]);

    expect(() =>
      compileApprovalSteps({
        requesterId: "u_req",
        allowSelfApproval: false,
        team: noTeam,
        items: [
          item({ key: "seal:OFFICIAL_SEAL", action: "SEAL_APPROVE", signMode: "SERIAL", approverUserIds: ["u_a", "u_b"] }),
          item({ key: "seal:LEGAL_REP_SEAL", action: "SEAL_APPROVE", signMode: "AND", approverUserIds: ["u_a", "u_b"] })
        ]
      })
    ).toThrow("签署方式冲突");
  });
});
