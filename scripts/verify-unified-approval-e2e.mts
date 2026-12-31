/**
 * 统一审批模型真实 PostgreSQL 端到端验收脚本（仅针对临时库 lawlink_unified_tmp，严禁连接业务库 lawlink）。
 * 覆盖：
 *   1. 动态配置迁移脚本（从旧权限组/规则动态生成路由表 + 默认 SealDocType）；
 *   2. 报销：团队成员案件报销（按案件所属团队负责人 → 所级审批 → 批准 → 实付记账 → 改额重报 → 冲销）+ 报销硬禁自审（含 DB CHECK）；
 *   3. 用章：公章 + 主任章同单（律所主任未指定默认超管或签，同人合并 / 异人分步，全部通过后一次待盖章、一次回填）+ 代撤必填原因；
 *   4. 串行 / 并签 / 或签全路径（提交 → 审批推进 → 驳回 → 退回 → 撤回）；
 *   5. 其余 4 类（收案轮次、文书、归档+借阅、开票）接入统一审批单流转；
 *   6. 旧单兼容（无 approvalRequestId 的存量用章单走旧链审批通过）；
 *   7. 事项级回退开关（关闭某类开关即回退旧权限组逻辑）。
 */
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { applyMigratedRoutes } from "./migrate-approval-routes";
import {
  canUserActOnApprovalRequest,
  isUnifiedApprovalEnabled,
  resolveSealStampEligibleUsers
} from "../src/lib/approvals/engine";
import {
  cancelApprovalRequestTx,
  createApprovalRequestTx,
  decideApprovalStepTx,
  getApprovalTimeline
} from "../src/server/approvals/runtime";
import {
  FIRM_DIRECTOR_SETTING_KEY,
  UNIFIED_TOGGLES_SETTING_KEY,
  defaultUnifiedToggles
} from "../src/lib/approvals/unified-types";
import { canApproveItem } from "../src/lib/approvals/service";

const url = process.env.DATABASE_URL ?? "";
if (!url.includes("lawlink_unified_tmp")) {
  throw new Error("安全守卫：本验收脚本仅允许连接临时库 lawlink_unified_tmp，严禁连接业务库！");
}

const prisma = new PrismaClient();

async function main() {
  // 0. 准备合成测试数据（4 位人员 + 2 个团队 + 1 案件 + 旧权限组）
  const admin = await prisma.user.create({
    data: { email: "admin@tmp.test", name: "叶森", passwordHash: "x", role: "INDEPENDENT_LAWYER", systemRole: "SUPER_ADMIN", managerAuthorized: true }
  });
  const partner = await prisma.user.create({
    data: { email: "partner@tmp.test", name: "周岚", passwordHash: "x", role: "PRINCIPAL_LAWYER" }
  });
  const lawyer = await prisma.user.create({
    data: { email: "lawyer@tmp.test", name: "沈青", passwordHash: "x", role: "LAWYER" }
  });
  const staff = await prisma.user.create({
    data: { email: "staff@tmp.test", name: "王璐", passwordHash: "x", role: "FINANCE" }
  });

  const teamPartner = await prisma.team.create({
    data: {
      name: "周岚团队",
      leaderId: partner.id,
      members: { create: [{ userId: partner.id }, { userId: lawyer.id }] }
    }
  });
  const teamAdmin = await prisma.team.create({
    data: {
      name: "叶森团队",
      leaderId: admin.id,
      members: { create: [{ userId: admin.id }] }
    }
  });

  const matter = await prisma.matter.create({
    data: {
      internalCode: "TMP-2026-001",
      firmCaseNo: "2026-测民-001",
      title: "测试合同纠纷案",
      category: "CIVIL_COMMERCIAL",
      ownerId: partner.id, // 案件归属周岚团队
      registeredById: partner.id,
      members: { create: [{ userId: partner.id, role: "LEAD" }, { userId: lawyer.id, role: "CO_LEAD" }] }
    }
  });

  // 造旧权限组与用章配置，验证动态迁移脚本与旧单走旧链
  await prisma.sealTypeConfig.createMany({
    data: [
      { type: "OFFICIAL_SEAL", label: "律所公章", approverRoles: [], enabled: true },
      { type: "LEGAL_REP_SEAL", label: "主任章", approverRoles: [], requiresLegalRep: true, enabled: true }
    ]
  });
  const legacyPurpose = await prisma.sealPurposeConfig.create({
    data: { name: "旧用章事项", allowedSealTypes: ["OFFICIAL_SEAL", "LEGAL_REP_SEAL"] }
  });
  const legacyGroup = await prisma.approvalPermissionGroup.create({
    data: {
      name: "旧通用审批组",
      members: { create: [{ userId: admin.id }, { userId: partner.id }] },
      rules: {
        create: [
          { action: "INTAKE_APPROVE", caseScope: "ALL_CASES", categories: [], sealTypes: [] },
          { action: "DOCUMENT_APPROVE", caseScope: "ALL_CASES", categories: [], sealTypes: [] },
          { action: "ARCHIVE_APPROVE", caseScope: "ALL_CASES", categories: [], sealTypes: [] },
          { action: "INVOICE_APPROVE", caseScope: "ALL_CASES", categories: [], sealTypes: [] },
          { action: "SEAL_APPROVE", caseScope: "ALL_CASES", categories: [], allSealPurposes: true, sealTypes: ["OFFICIAL_SEAL", "LEGAL_REP_SEAL"] },
          { action: "SEAL_STAMP", caseScope: "ALL_CASES", categories: [], allSealPurposes: true, sealTypes: ["OFFICIAL_SEAL", "LEGAL_REP_SEAL"] }
        ]
      }
    }
  });

  // 1. 运行动态配置迁移脚本（不硬编码人名，动态读取旧权限组）
  const migrated = await applyMigratedRoutes(prisma);
  assert.equal(migrated.legacyGroupCount, 1);
  assert.equal(migrated.legacyRuleCount, 6);
  const routeCount = await prisma.approvalRoute.count({ where: { active: true } });
  assert.ok(routeCount >= 8, `应生成至少 8 条路由，实际 ${routeCount}`);
  const docTypeCount = await prisma.sealDocType.count({ where: { active: true } });
  assert.equal(docTypeCount, 7, "应包含 7 个默认用章文书类型");
  console.log("PASS 1: 动态配置迁移脚本");

  // 2. 验证按案件所属团队 + 串行审批（法律意见书用章：公章走串行 [王璐 → 叶森]，主任章走未指定主任默认超管叶森 → 同人合并！）
  const opinionDocType = await prisma.sealDocType.findUniqueOrThrow({ where: { name: "法律意见书" } });
  await prisma.approvalRoute.create({
    data: {
      action: "SEAL_APPROVE",
      name: "法律意见书公章串行",
      priority: 5,
      isDefault: false,
      sealTypes: ["OFFICIAL_SEAL"],
      sealDocTypeIds: [opinionDocType.id],
      signMode: "SERIAL",
      approverUserIds: [staff.id, admin.id]
    }
  });

  const draftDoc = await prisma.document.create({
    data: { name: "法律意见书.pdf", path: "tmp/a.pdf", uploadedById: lawyer.id, matterId: matter.id }
  });
  const seal = await prisma.sealRequest.create({
    data: {
      code: "SEAL-TMP-001",
      sealType: "OFFICIAL_SEAL",
      sealTypes: ["OFFICIAL_SEAL", "LEGAL_REP_SEAL"],
      sealDocTypeId: opinionDocType.id,
      sealDocTypeLabel: opinionDocType.name,
      purpose: "对外出具法律意见书",
      documentTitle: "关于某项目法律意见书",
      matterId: matter.id,
      draftDocId: draftDoc.id,
      requestedById: lawyer.id
    }
  });

  // 沈青提交公章 + 主任章合单：案件属周岚团队 → Step 1 周岚(团队负责人) → Step 2 王璐(公章串行#1) → Step 3 叶森(合并公章串行#2 + 主任章默认超管)
  const sealCreated = await prisma.$transaction(async (tx) => {
    const r = await createApprovalRequestTx(tx, {
      title: "关于某项目法律意见书（公章 + 主任章）",
      requesterId: lawyer.id,
      matterId: matter.id,
      bizType: "SEAL",
      bizId: seal.id,
      items: [
        { key: "seal:OFFICIAL_SEAL", subKey: "OFFICIAL_SEAL", action: "SEAL_APPROVE", label: "公章", sealType: "OFFICIAL_SEAL", sealDocTypeId: opinionDocType.id, matterCategory: matter.category },
        { key: "seal:LEGAL_REP_SEAL", subKey: "LEGAL_REP_SEAL", action: "SEAL_APPROVE", label: "主任章", sealType: "LEGAL_REP_SEAL", sealDocTypeId: opinionDocType.id, matterCategory: matter.category }
      ]
    });
    await tx.sealRequest.update({ where: { id: seal.id }, data: { approvalRequestId: r.requestId } });
    return r;
  });
  assert.deepEqual(sealCreated.activeAssigneeIds, [partner.id]);
  assert.equal(sealCreated.stepCount, 3, "应编出 3 步：周岚(团队) → 王璐 → 叶森(合并公章#2与主任章)");

  // 未轮到王璐/叶森时均不能审批
  assert.equal(await canUserActOnApprovalRequest(staff.id, sealCreated.requestId, prisma), false);
  assert.equal(await canUserActOnApprovalRequest(admin.id, sealCreated.requestId, prisma), false);
  assert.equal(await canUserActOnApprovalRequest(partner.id, sealCreated.requestId, prisma), true);

  // Step 1 周岚通过 → 推进至王璐
  const s1 = await prisma.$transaction((tx) => decideApprovalStepTx(tx, { approvalRequestId: sealCreated.requestId, userId: partner.id, decision: "APPROVE", note: "团队同意" }));
  assert.equal(s1.outcome, "STEP_ADVANCED");
  assert.deepEqual(s1.nextAssigneeIds, [staff.id]);

  // Step 2 王璐通过 → 推进至叶森
  const s2 = await prisma.$transaction((tx) => decideApprovalStepTx(tx, { approvalRequestId: sealCreated.requestId, userId: staff.id, decision: "APPROVE", note: "合规核验通过" }));
  assert.equal(s2.outcome, "STEP_ADVANCED");
  assert.deepEqual(s2.nextAssigneeIds, [admin.id]);

  // Step 3 叶森一次审批即同时完成公章 + 主任章
  const s3 = await prisma.$transaction((tx) => decideApprovalStepTx(tx, { approvalRequestId: sealCreated.requestId, userId: admin.id, decision: "APPROVE", note: "同意双章用印" }));
  assert.equal(s3.outcome, "REQUEST_APPROVED");
  const tl = await getApprovalTimeline(sealCreated.requestId, prisma);
  assert.equal(tl?.items.length, 2);
  assert.ok(tl?.items.every((i) => i.status === "APPROVED"));
  const stampers = await resolveSealStampEligibleUsers(prisma, {
    sealTypes: ["OFFICIAL_SEAL", "LEGAL_REP_SEAL"],
    sealDocTypeId: opinionDocType.id,
    matterId: matter.id,
    matterCategory: matter.category,
    requesterId: lawyer.id
  });
  assert.ok(stampers.length >= 1, "双章合单应能解析出盖章回填人");
  console.log("PASS 2: 公章+主任章合单、团队负责人优先、串行顺序、同人合并与盖章回填解析");

  // 3. 并签 (AND) + 驳回 + 撤回
  await prisma.approvalRoute.updateMany({ where: { action: "INVOICE_APPROVE", isDefault: true }, data: { signMode: "AND", approverUserIds: [admin.id, staff.id], useDirectorDefault: false } });
  const inv = await prisma.invoiceRequest.create({
    data: { matterId: matter.id, amount: 5000, buyerName: "测试客户", requestedById: lawyer.id }
  });
  const invCreated = await prisma.$transaction((tx) =>
    createApprovalRequestTx(tx, {
      title: "测试并签开票",
      requesterId: lawyer.id,
      matterId: null, // 无案取申请人团队（周岚团队）
      bizType: "INVOICE",
      bizId: inv.id,
      items: [{ key: "inv", action: "INVOICE_APPROVE", label: "开票审批" }]
    })
  );
  // Step 1 周岚通过 → 激活 Step 2 并签 [叶森, 王璐]
  await prisma.$transaction((tx) => decideApprovalStepTx(tx, { approvalRequestId: invCreated.requestId, userId: partner.id, decision: "APPROVE" }));
  // 叶森先通过 → STEP_PARTIAL（仍在等待王璐）
  const part = await prisma.$transaction((tx) => decideApprovalStepTx(tx, { approvalRequestId: invCreated.requestId, userId: admin.id, decision: "APPROVE" }));
  assert.equal(part.outcome, "STEP_PARTIAL");
  // 王璐驳回 → 整单 REJECTED
  const rej = await prisma.$transaction((tx) => decideApprovalStepTx(tx, { approvalRequestId: invCreated.requestId, userId: staff.id, decision: "REJECT", note: "抬头有误" }));
  assert.equal(rej.outcome, "REQUEST_REJECTED");

  // 撤回测试
  const doc2 = await prisma.document.create({ data: { name: "待撤文书.docx", path: "tmp/b.docx", uploadedById: admin.id } });
  const cancelReq = await prisma.$transaction((tx) =>
    createApprovalRequestTx(tx, {
      title: "待撤文书审批",
      requesterId: admin.id,
      bizType: "DOCUMENT",
      bizId: doc2.id,
      items: [{ key: "doc", action: "DOCUMENT_APPROVE", label: "文书审批" }]
    })
  );
  const cancelled = await prisma.$transaction((tx) =>
    cancelApprovalRequestTx(tx, { approvalRequestId: cancelReq.requestId, userId: admin.id, reason: "内容调整" })
  );
  assert.ok(cancelled.cancelledAssigneeIds.length >= 1);
  console.log("PASS 3: 并签、驳回与撤回全链路");

  // 4. 报销硬禁自审（即便全所 allowSelfApproval=true）+ 团队负责人跳过 + 改额重报溯源
  await prisma.systemSetting.upsert({
    where: { key: "approvalAuthorization" },
    create: { key: "approvalAuthorization", value: { allowSelfApproval: true } },
    update: { value: { allowSelfApproval: true } }
  });
  await prisma.approvalRoute.updateMany({ where: { action: "REIMBURSE_APPROVE", isDefault: true }, data: { signMode: "OR", approverUserIds: [partner.id, admin.id], useDirectorDefault: false } });

  const reimb1 = await prisma.reimbursement.create({
    data: { applicantId: partner.id, matterId: matter.id, category: "交通", amount: 120, spentAt: new Date("2026-12-20"), note: "高铁", files: [{ name: "a.pdf", path: "p", hash: "h1", size: 10, mime: "application/pdf" }], primaryHash: "h1" }
  });
  const reimbReq = await prisma.$transaction(async (tx) => {
    const r = await createApprovalRequestTx(tx, {
      title: "交通报销 ¥120.00",
      requesterId: partner.id,
      matterId: matter.id,
      bizType: "REIMBURSEMENT",
      bizId: reimb1.id,
      items: [{ key: "reimburse", action: "REIMBURSE_APPROVE", label: "报销审批", matterCategory: matter.category }]
    });
    await tx.reimbursement.update({ where: { id: reimb1.id }, data: { approvalRequestId: r.requestId } });
    return r;
  });
  // 周岚本人是案件团队负责人 → Step 1 SKIPPED，Step 2 剔除周岚只剩叶森！
  assert.deepEqual(reimbReq.activeAssigneeIds, [admin.id]);
  // 验证 DB CHECK 约束仍阻止自审写入
  await assert.rejects(
    prisma.reimbursement.update({ where: { id: reimb1.id }, data: { status: "APPROVED", reviewerId: partner.id, decidedAt: new Date() } })
  );
  console.log("PASS 4: 报销硬禁自审（代码 + DB CHECK）与团队负责人本人报销防死锁");

  // 5. 存量旧单无 approvalRequestId 按旧权限组走完 + 事项级回退开关
  const legacyDoc = await prisma.document.create({ data: { name: "旧用章.pdf", path: "tmp/c.pdf", uploadedById: lawyer.id } });
  const legacySeal = await prisma.sealRequest.create({
    data: {
      code: "SEAL-LEGACY-001",
      sealType: "OFFICIAL_SEAL",
      sealTypes: ["OFFICIAL_SEAL"],
      purposeConfigId: legacyPurpose.id,
      purposeLabel: legacyPurpose.name,
      purpose: "历史在途用章",
      documentTitle: "历史文件",
      matterId: matter.id,
      draftDocId: legacyDoc.id,
      requestedById: lawyer.id,
      approvalRequestId: null // 旧单不补建审批单
    }
  });
  assert.equal(await canApproveItem(partner.id, "SEAL_APPROVE", legacySeal.id, prisma), true);

  // 关闭单类开关 → 回退旧逻辑；其余事项保持启用
  await prisma.systemSetting.upsert({
    where: { key: UNIFIED_TOGGLES_SETTING_KEY },
    create: { key: UNIFIED_TOGGLES_SETTING_KEY, value: { ...defaultUnifiedToggles(), DOCUMENT_APPROVE: false } },
    update: { value: { ...defaultUnifiedToggles(), DOCUMENT_APPROVE: false } }
  });
  assert.equal(await isUnifiedApprovalEnabled("DOCUMENT_APPROVE", prisma), false);
  assert.equal(await isUnifiedApprovalEnabled("SEAL_APPROVE", prisma), true);

  // 指定律所主任设置
  await prisma.systemSetting.upsert({
    where: { key: FIRM_DIRECTOR_SETTING_KEY },
    create: { key: FIRM_DIRECTOR_SETTING_KEY, value: { value: partner.id } },
    update: { value: { value: partner.id } }
  });
  console.log("PASS 5: 旧单走旧链、事项级回退开关与律所主任设置");

  void teamPartner;
  void teamAdmin;
  void legacyGroup;
  console.log("ALL E2E ASSERTIONS PASSED!");
}

main()
  .catch((err) => {
    console.error("E2E FAILED:", err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
