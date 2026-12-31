// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApprovalDb } from "@/lib/approvals/service";
import { resolveApprovalPlan, resolveDirectorApprovers, resolveSealStampEligibleUsers, resolveTeamLeaderForApproval } from "@/lib/approvals/engine";

const { resolveRoleUserMock } = vi.hoisted(() => ({
  resolveRoleUserMock: vi.fn(async (_id: string, role: string) => ({ role, enabled: true }))
}));

vi.mock("@/lib/roles/service", () => ({
  resolveRoleUser: resolveRoleUserMock
}));

describe("团队负责人判定（按案件所属团队优先）与律所主任默认解析", () => {
  const db = {
    matter: { findUnique: vi.fn() },
    intake: { findUnique: vi.fn() },
    team: { findMany: vi.fn() },
    teamMember: { findMany: vi.fn() },
    systemSetting: { findUnique: vi.fn() },
    approvalRoute: { findMany: vi.fn() },
    user: { findUnique: vi.fn(), findMany: vi.fn() }
  };

  beforeEach(() => {
    vi.resetAllMocks();
    db.team.findMany.mockResolvedValue([]);
    resolveRoleUserMock.mockImplementation(async (_id: string, role: string) => ({ role, enabled: true }));
  });

  it.each(["SERIAL", "AND", "OR"] as const)("强制双步验证未绑定时，%s 不得锁定唯一审批人或跳过必签人", async (signMode) => {
    db.systemSetting.findUnique.mockResolvedValue(null);
    db.teamMember.findMany.mockResolvedValue([]);
    const route = {
      id: "r", name: "收案", action: "INTAKE_APPROVE", isDefault: true, active: true,
      priority: 1, signMode, approverUserIds: ["blocked"], useDirectorDefault: false
    };
    db.approvalRoute.findMany.mockResolvedValue([route]);
    const users = [
      { id: "blocked", name: "未绑定", role: "LAWYER", totpEnforced: true, totpEnabled: false },
      { id: "ready", name: "已绑定", role: "LAWYER", totpEnforced: true, totpEnabled: true }
    ];
    db.user.findMany.mockImplementation(async ({ where }) => users.filter(u => where.id.in.includes(u.id)));
    const plan = () => resolveApprovalPlan(db as unknown as ApprovalDb, {
      requesterId: "owner", items: [{ action: "INTAKE_APPROVE", key: "i", label: "收案审批" }]
    });
    await expect(plan()).rejects.toThrow("双步验证");
    route.approverUserIds.push("ready");
    if (signMode === "OR") expect((await plan()).steps.map(s => s.userIds)).toEqual([["ready"]]);
    else await expect(plan()).rejects.toThrow("双步验证");
    users[0].totpEnabled = true;
    expect((await plan()).steps.flatMap(s => s.userIds)).toEqual(["blocked", "ready"]);
  });

  it("主任尚未完成强制双步绑定时，不改派给超级管理员", async () => {
    db.systemSetting.findUnique.mockResolvedValue({ value: "director" });
    db.user.findMany.mockResolvedValue([{ id: "director", role: "LAWYER", totpEnforced: true, totpEnabled: false }]);
    const res = await resolveDirectorApprovers(db as unknown as ApprovalDb);
    expect(res).toMatchObject({ source: "DESIGNATED", userIds: [] });
  });

  it("有案件时取案件所属团队（主办人团队）负责人，不取申请人自身团队", async () => {
    db.matter.findUnique.mockResolvedValue({ ownerId: "u_case_owner", registeredById: "u_reg" });
    db.teamMember.findMany.mockImplementation(async ({ where }: { where: { userId: string } }) => {
      if (where.userId === "u_case_owner") {
        return [{ teamId: "team_case", team: { id: "team_case", name: "案件组", leaderId: "u_case_leader", leader: { name: "周岚", role: "PRINCIPAL_LAWYER" } } }];
      }
      return [{ teamId: "team_req", team: { id: "team_req", name: "申请人组", leaderId: "u_req_leader", leader: { name: "叶森", role: "INDEPENDENT_LAWYER" } } }];
    });

    const res = await resolveTeamLeaderForApproval(db as unknown as ApprovalDb, {
      matterId: "m1",
      requesterId: "u_applicant"
    });
    expect(res).toMatchObject({
      isTeamAffair: true,
      teamId: "team_case",
      leaderId: "u_case_leader",
      skippedBecauseSelf: false
    });
  });

  it("无案件时取申请人所在团队负责人；申请人本人即负责人则标记跳过", async () => {
    db.teamMember.findMany.mockResolvedValue([
      { teamId: "team_a", team: { id: "team_a", name: "叶森团队", leaderId: "u_yesen", leader: { name: "叶森", role: "INDEPENDENT_LAWYER" } } }
    ]);

    const res = await resolveTeamLeaderForApproval(db as unknown as ApprovalDb, {
      matterId: null,
      requesterId: "u_yesen"
    });
    expect(res).toMatchObject({
      isTeamAffair: true,
      teamId: "team_a",
      leaderId: "u_yesen",
      skippedBecauseSelf: true
    });
  });

  it("律所主任未指定时自动回落取全部有效 SUPER_ADMIN，多名超管按 OR 或签", async () => {
    db.systemSetting.findUnique.mockResolvedValue(null);
    db.user.findMany.mockResolvedValue([
      { id: "admin1", role: "INDEPENDENT_LAWYER" },
      { id: "admin2", role: "PRINCIPAL_LAWYER" }
    ]);

    const dir = await resolveDirectorApprovers(db as unknown as ApprovalDb);
    expect(dir).toMatchObject({
      userIds: ["admin1", "admin2"],
      signMode: "OR",
      source: "SUPER_ADMIN_FALLBACK"
    });
  });

  it("指定了有效律所主任时直接解析到该人（单人）", async () => {
    db.systemSetting.findUnique.mockImplementation(async ({ where }: { where: { key: string } }) =>
      where.key === "firmDirectorUserId" ? { value: { value: "u_director" } } : null
    );
    db.user.findMany.mockResolvedValue([{ id: "u_director", role: "PRINCIPAL_LAWYER" }]);

    const dir = await resolveDirectorApprovers(db as unknown as ApprovalDb);
    expect(dir).toMatchObject({
      userIds: ["u_director"],
      signMode: "SERIAL",
      source: "DESIGNATED",
      configuredUserId: "u_director"
    });
  });

  it("回归 4：管理后台显式清空律所主任（firmDirectorUserId 存在且值为 null）时不回落读取旧键 firmLegalRepUserId", async () => {
    db.systemSetting.findUnique.mockImplementation(async ({ where }: { where: { key: string } }) => {
      if (where.key === "firmDirectorUserId") return { key: "firmDirectorUserId", value: { value: null } };
      if (where.key === "firmLegalRepUserId") return { key: "firmLegalRepUserId", value: { value: "u_old_rep" } };
      return null;
    });
    db.user.findMany.mockResolvedValue([{ id: "u_super", role: "INDEPENDENT_LAWYER" }]);

    const dir = await resolveDirectorApprovers(db as unknown as ApprovalDb);
    expect(dir).toMatchObject({
      userIds: ["u_super"],
      source: "SUPER_ADMIN_FALLBACK",
      configuredUserId: null
    });
  });

  it("回归观察 4：resolveTeamLeaderForApproval 兼容仅 Team.leaderId 归属，并在首个团队负责人岗位停用时顺延筛选有效团队", async () => {
    db.teamMember.findMany.mockResolvedValue([
      { teamId: "team_1", team: { id: "team_1", name: "停用岗位队", leaderId: "u_disabled_role", leader: { name: "甲", role: "CUSTOM" } } },
      { teamId: "team_2", team: { id: "team_2", name: "有效队", leaderId: "u_valid_leader", leader: { name: "乙", role: "PRINCIPAL_LAWYER" } } }
    ]);
    resolveRoleUserMock.mockImplementation(async (uid: string, role: string) => ({
      role,
      enabled: uid !== "u_disabled_role"
    }));

    const fallbackTeam = await resolveTeamLeaderForApproval(db as unknown as ApprovalDb, {
      matterId: null,
      requesterId: "u_member"
    });
    expect(fallbackTeam).toMatchObject({
      isTeamAffair: true,
      teamId: "team_2",
      leaderId: "u_valid_leader"
    });

    // 无 TeamMember 记录但作为 Team.leaderId 时仍能命中团队并标记跳过自审
    db.teamMember.findMany.mockResolvedValue([]);
    db.team.findMany.mockResolvedValue([
      { id: "team_led", name: "仅负责人队", leaderId: "u_solo_leader", leader: { name: "丙", role: "PRINCIPAL_LAWYER" } }
    ]);
    const ledOnly = await resolveTeamLeaderForApproval(db as unknown as ApprovalDb, {
      matterId: null,
      requesterId: "u_solo_leader"
    });
    expect(ledOnly).toMatchObject({
      isTeamAffair: true,
      teamId: "team_led",
      leaderId: "u_solo_leader",
      skippedBecauseSelf: true
    });
  });

  it("律所主任章盖章回填不再因申请人本人或 allowSelfApproval=false 被硬排除，统一按 SEAL_STAMP 路由执行", async () => {
    db.teamMember.findMany.mockResolvedValue([]);
    db.approvalRoute.findMany.mockResolvedValue([
      {
        id: "rt_stamp_director",
        action: "SEAL_STAMP",
        name: "主任章回填",
        priority: 10,
        isDefault: false,
        sealTypes: ["LEGAL_REP_SEAL"],
        sealDocTypeIds: [],
        matterCategories: [],
        isTeamAffair: null,
        signMode: "OR",
        approverUserIds: ["u_director"],
        useDirectorDefault: false,
        active: true
      }
    ]);
    db.user.findMany.mockResolvedValue([{ id: "u_director", role: "PRINCIPAL_LAWYER" }]);

    const eligible = await resolveSealStampEligibleUsers(db as unknown as ApprovalDb, {
      sealTypes: ["LEGAL_REP_SEAL"],
      requesterId: "u_director"
    });
    expect(eligible).toEqual(["u_director"]);
  });
});
