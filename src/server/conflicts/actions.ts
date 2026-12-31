"use server";
import { getCurrentReview } from "./review-source";
import { randomUUID } from "node:crypto";
import { currentHits } from "./submitted-intakes";
import { hitRef } from "./coordination-matches";
import { assertCoordination, notifyCoordination, coordinationNotes, coordinationRows } from "./coordination";
import { decideCoordinationTx } from "./coordination-queue";
import { approvalTransaction } from "@/lib/approvals/service";
import { assertIntakeEditor, intakeState, intakeWorkflowReady, currentActor } from "@/server/intakes/workflow";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/auth/session";
import { audit } from "@/server/audit";
import { openableConflictMatters } from "./matter-links";
import { intakeVisibilityFilter } from "@/lib/permissions";
import { type RoleGrant } from "@/lib/roles/catalog";
import { runConflictCheck, conflictHitKey, dedupAndSortHits, type IntakeInfoForHit, type MatterInfoForHit, type QueryItem } from "./algorithm";
import { matchFirmMembers } from "./firm-members";
import { assertHighRiskWaiverTx, isIdentityConfirmed, readWaiverGate, recordConflictWaiverTx, recordNotSameSubjectTx } from "./waiver-core";
import { assertConflictReviewer, assertMaySignTarget } from "./waiver-authority";
import { enrichOrgLegalReps } from "@/lib/conflicts/name-normalize";
import { ActionError } from "@/lib/action-error";

/** 收案对象级授权：正式检索与结论只能作用于自己可见的收案，防止向他人收案挂记录、改写他人结论 */
async function assertCanAccessIntake(userId: string, role: string, intakeId: string, grants?: RoleGrant[] | null, managerAuthorized = false) {
  const row = await prisma.intake.findFirst({
    where: { id: intakeId, ...intakeVisibilityFilter(userId, role, grants ?? undefined, managerAuthorized) },
    select: { id: true }
  });
  if (!row) throw new ActionError("收案不存在或无权访问");
}

function serializeIntakeInfo(info: IntakeInfoForHit | null | undefined) {
  if (!info) return null;
  // 在办收案命中只披露名称、登记人、状态、登记日期与命中角色；不返回收案 ID
  const { intakeId: _intakeId, ...rest } = info;
  void _intakeId;
  return { ...rest, submittedAt: info.submittedAt?.toISOString() ?? null, receivedAt: info.receivedAt.toISOString() };
}

function serializeMatterInfo(info: MatterInfoForHit | null | undefined, canViewMatter: boolean) {
  if (!info) return null;
  return {
    ...(canViewMatter ? { matterId: info.matterId } : {}),
    title: info.title, restricted: info.restricted, internalCode: info.internalCode, summary: info.summary,
    causeText: info.causeText, status: info.status, ownerName: info.ownerName, category: info.category,
    partyRole: info.partyRole, partyStanding: info.partyStanding,
    canViewMatter,
    intakeDate: info.summary?.intakeDate ?? info.intakeDate?.toISOString() ?? null
  };
}

const queryItemSchema = z
  .object({
    // v0.4: 角色可选（顶栏快查不需要），server 端默认 OPPOSING_PARTY
    role: z
      .enum([
        "CLIENT_PARTY",
        "OPPOSING_PARTY",
        "THIRD_PARTY",
        "CO_LITIGANT",
        "AGENT",
        "WITNESS",
        "OTHER"
      ])
      .optional(),
    name: z.string().max(120).optional().or(z.literal("")),
    idNumber: z.string().max(50).optional().or(z.literal("")),
    formerNames: z.array(z.string().max(120)).max(20).optional(),
    legalRep: z.string().max(40).optional().or(z.literal(""))
  })
  .refine((q) => (q.name && q.name.trim()) || (q.idNumber && q.idNumber.trim()) || (q.formerNames ?? []).some((n) => n.trim()), {
    message: "姓名或证件号至少填写一项"
  });

const runCheckSchema = z.object({
  intakeId: z.string().cuid().optional(),
  queries: z.array(queryItemSchema).min(1)
}).superRefine((data, ctx) => {
  if (data.intakeId) data.queries.forEach((query, index) => {
    if (!query.role) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["queries", index, "role"], message: "收案检索必须包含当事人身份，请从收案页面重新检索" });
  });
});

/**
 * 跑一次冲突检索并落库。
 * - 带 intakeId：收案正式检索，挂在该收案上；未命中时系统自动给出「未命中」结论，供审批与转案件把关。
 * - 不带 intakeId：工作区「冲突预检」，律师自行了解本所记录。只留存检索记录与审计，
 *   不出任何结论（conclusion 恒为 PENDING），也不能被收案引用（2026-09-14 用户确认）。
 */
export async function runCheckAndSave(input: z.infer<typeof runCheckSchema>) {
  const session = await requireSession("intakes.create");
  const data = runCheckSchema.parse(input);
  if (data.intakeId) {
    await assertCanAccessIntake(session.user.id, session.user.role, data.intakeId, session.user.rolePermissions, session.user.managerAuthorized);
  }

  // 清理 query（v0.4: 允许 name 为空，由 idNumber 兜底；role 缺省视为 OPPOSING_PARTY）
  const queries: QueryItem[] = data.queries.map((q) => {
    const name = (q.name ?? "").trim();
    const formerNames = [...new Set((q.formerNames ?? []).map((x) => x.trim()).filter((x) => x.length > 0 && x !== name))];
    const legalRep = q.legalRep?.trim() || undefined;
    return {
      role: q.role ?? "OPPOSING_PARTY",
      name,
      idNumber: q.idNumber?.trim() || undefined,
      ...(formerNames.length > 0 ? { formerNames } : {}),
      ...(legalRep ? { legalRep } : {})
    };
  });

  const precheck = !data.intakeId;
  const {result,check,firmMemberNotes,warnings,precheckHits}=await approvalTransaction(async db=>{
    await currentActor(db,session.user.id,'intakes.create');
    let applicantId=session.user.id;
    let handlers:string[]=[];
    let subjectFingerprint:string|null=null;
    let intakeCategory: import("@prisma/client").MatterCategory | undefined = undefined;
    let execQueries: QueryItem[] = precheck ? queries.map((q,queryIndex)=>({...q,queryIndex})) : queries;
    if(data.intakeId && await intakeWorkflowReady(db)){
      await assertIntakeEditor(db,session.user.id,data.intakeId,undefined,'intakes.create');
      const state=await intakeState(db,data.intakeId);queries.splice(0,queries.length,...state.queries);subjectFingerprint=state.subjectFingerprint;intakeCategory=state.intake.category;
      applicantId=state.intake.ownerUserId ?? state.intake.createdById;
      handlers=[applicantId,state.intake.createdById,...state.intake.coUserIds];
      execQueries = enrichOrgLegalReps(queries, state.intake);
    }
    const result=await runConflictCheck(execQueries,{excludeIntakeId:data.intakeId,...(intakeCategory?{category:intakeCategory}:{}),db});
    // 本所成员证件级命中＝正式 BLOCKING 冲突，并入 hits 参与去重/排序与自动结论；同名命中仍为非阻断软提示。
    const coordination = { matches:result.coordination ?? [], decisions:[] };
    const rows = await coordinationRows(db,applicantId,result.hits,coordination,undefined,precheck);
    result.clientOwnershipNotes = coordinationNotes(rows);
    const {hits:memberHits,notes:firmMemberNotes}=await matchFirmMembers(execQueries,db);
    result.hits=dedupAndSortHits([...result.hits,...memberHits]);
    const noHits=result.hits.length===0&&!precheck;
    // 嵌套写入不保证返回顺序。以本次命中 ID 映射原查询行，不能反推姓名或依赖数组顺序。
    const precheckHits = new Map(precheck ? result.hits.map(h=>[randomUUID() as string,h] as const) : []);
    const ids = [...precheckHits.keys()];
    const check=await db.conflictCheck.create({
    data: {
      intakeId: data.intakeId,
      queryPayload: {
        queries,
        ...(precheck ? {hitRows: Object.fromEntries([...precheckHits].map(([id,h])=>[id,h.queryIndex]))} : {coordination}),
        sameNameClients: result.sameNameClients,
        idMatchedClients: result.idMatchedClients,
        clientOwnershipNotes: result.clientOwnershipNotes,
        firmMemberNotes
      } as object,
      conclusion: noHits ? "DIFFERENT" : "PENDING",
      decidedById: noHits ? session.user.id : null,
      decidedAt: noHits ? new Date() : null,
      note: noHits ? "系统自动标记：未命中历史案件冲突。" : null,
      hits: {
        create: result.hits.map((h,index) => ({
          ...(precheck ? {id:ids[index]} : {}),
          hitType: h.hitType,
          targetType: h.targetType,
          targetId: h.targetId,
          matchedName: h.matchedName,
          matchedField: h.matchedField,
          matchedValue: h.matchedValue,
          matchedRatio: h.matchedRatio,
          severity: h.severity,
          reason: h.reason
        }))
      }
    },
    include: { hits: true }

    });
    if(subjectFingerprint)await db.$executeRaw`UPDATE "ConflictCheck" SET "subjectFingerprint"=${subjectFingerprint} WHERE id=${check.id}`;
    if(!precheck)await notifyCoordination(db,rows,handlers);
    return {result,check,firmMemberNotes,precheckHits,warnings:new Set(rows.filter(r=>r.pending).flatMap(r=>r.refs))};
  });
  const noHits=result.hits.length===0&&!precheck;
  const matterInfoByHit=new Map(result.hits.map(h=>[conflictHitKey(h),h.matterInfo]));
  const intakeInfoByHit=new Map(result.hits.map(h=>[conflictHitKey(h),h.intakeInfo]));
  // 每次请求独立编号，同标题的两份收案不合并，不下发目标主键。
  const targetRefs = new Map<string,number>();
  const openableMatterIds=await openableConflictMatters(session.user,result.hits.filter(h=>h.targetType==='Matter').map(h=>h.targetId));

  await audit({
    userId: session.user.id,
    action: "CONFLICT_CHECK_RUN",
    targetType: "ConflictCheck",
    targetId: check.id,
    detail: {
      intakeId: data.intakeId,
      kind: precheck ? "PRECHECK" : "INTAKE",
      hitCount: result.hits.length,
      sameNameClientCount: result.sameNameClients.length,
      clientOwnershipNoteCount: result.clientOwnershipNotes.length,
      firmMemberNoteCount: firmMemberNotes.length,
      firmMemberHitCount: result.hits.filter((h) => h.hitType === "FIRM_MEMBER").length,
      autoConclusion: precheck ? null : noHits ? "DIFFERENT" : "PENDING"
    }
  });

  if (data.intakeId) {
    revalidatePath(`/intakes/${data.intakeId}`);
  }
  return {
    ok: true,
    checkId: check.id,
    hits: check.hits.map((h) => {
      const draft = precheckHits.get(h.id);
      const matter = draft ? draft.matterInfo : matterInfoByHit.get(conflictHitKey(h));
      const intake = draft ? draft.intakeInfo : intakeInfoByHit.get(conflictHitKey(h));
      const canViewMatter = !matter?.restricted && h.targetType === "Matter" && openableMatterIds.has(h.targetId);
      const targetKey = JSON.stringify([h.targetType,h.targetId]);
      if (!targetRefs.has(targetKey)) targetRefs.set(targetKey,targetRefs.size);
      return {
        ...h,
        queryIndex:draft?.queryIndex,
        targetRef:targetRefs.get(targetKey),
        coordinationRequired:warnings.has(hitRef(draft ?? h)),
        targetId: h.targetType === "Matter" && canViewMatter ? h.targetId : "",
        matterInfo: serializeMatterInfo(matter, canViewMatter),
        intakeInfo: serializeIntakeInfo(intake)
      };
    }),
    sameNameClients: result.sameNameClients,
    idMatchedClients: result.idMatchedClients,
    clientOwnershipNotes: result.clientOwnershipNotes,
    firmMemberNotes
  };
}

const conclusionSchema = z.object({
  checkId: z.string().cuid(),
  conclusion: z.enum(["PENDING", "SAME_SUBJECT", "DIFFERENT", "NEED_INFO"]),
  note: z.string().max(500).optional().or(z.literal(""))
});

export async function setConflictConclusion(input: z.infer<typeof conclusionSchema>) {
  const session = await requireSession("intakes.create");
  const data = conclusionSchema.parse(input);
  const target = await prisma.conflictCheck.findUnique({ where: { id: data.checkId }, select: { intakeId: true } });
  if (!target) throw new ActionError("检索记录不存在");
  if (!target.intakeId) throw new ActionError("冲突预检仅供了解情况，不出检索结论；正式结论请在收案中给出");
  // 送审轮次已冻结结论（轮次只追加不覆盖）：PENDING_CONFIRMATION 期间改结论须先撤回
  await assertCanAccessIntake(session.user.id, session.user.role, target.intakeId, session.user.rolePermissions, session.user.managerAuthorized);

  const updated = await approvalTransaction(async roleDb => {
    await currentActor(roleDb,session.user.id,'intakes.create');
    if(await intakeWorkflowReady(roleDb)){
      await assertIntakeEditor(roleDb,session.user.id,target.intakeId!,['INTAKE','NEEDS_REVISION'],'intakes.create');
      const state=await intakeState(roleDb,target.intakeId!);
      const latest=await roleDb.conflictCheck.findFirst({where:{intakeId:target.intakeId},orderBy:[{checkedAt:'desc'},{id:'desc'}],select:{id:true}});
      const [meta]=await roleDb.$queryRaw<{subjectFingerprint:string|null}[]>`SELECT "subjectFingerprint" FROM "ConflictCheck" WHERE id=${data.checkId}`;
      if(latest?.id!==data.checkId||meta.subjectFingerprint!==state.subjectFingerprint)throw new ActionError('旧检索已失效，请重新检索');
      if(data.conclusion==='DIFFERENT') {
        const check=await roleDb.conflictCheck.findUniqueOrThrow({where:{id:data.checkId},include:{hits:true}});
        if(!data.note?.trim() && (await currentHits(roleDb,check.hits,check.checkedAt)).length)throw new ActionError("请填写排除冲突的复核理由");
        await assertCoordination(roleDb,check,state.intake.ownerUserId??state.intake.createdById);
      }

    }
    // P2 分级审批：结论置 DIFFERENT 放行时，HIGH/BLOCKING 命中须有有效书面豁免（复核人资格实时复核）
    if(data.conclusion==='DIFFERENT')await assertHighRiskWaiverTx(roleDb,data.checkId);
    return roleDb.conflictCheck.update({
    where: { id: data.checkId },
    data: {
      conclusion: data.conclusion,
      decidedById: session.user.id,
      decidedAt: new Date(),
      note: data.note || null
    },
    include: { intake: { select: { id: true } } }
  });
  });

  await audit({
    userId: session.user.id,
    action: "CONFLICT_CONCLUSION_SET",
    targetType: "ConflictCheck",
    targetId: updated.id,
    detail: { conclusion: data.conclusion }
  });

  if (updated.intake) {
    revalidatePath(`/intakes/${updated.intake.id}`);
  }
  return { ok: true };
}

const waiverSchema = z.object({
  checkId: z.string().cuid(),
  hitIds: z.array(z.string().cuid()).min(1, "请选择要豁免的高风险命中").max(50).optional(),
  documentId: z.string().cuid(),
  secondaryDocumentId: z.string().cuid().optional().or(z.literal("")),
  jointConsentConfirmed: z.boolean().optional(),
  verifiedSeparateMatter: z.boolean().optional(),
  reason: z.string().min(1, "请填写豁免理由").max(500)
});

const notSameSubjectSchema = z.object({
  checkId: z.string().cuid(),
  hitIds: z.array(z.string().cuid()).min(1, "请选择要认定的命中").max(50),
  reason: z.string().min(1, "请填写认定依据").max(500),
  verifiedSeparateMatter: z.boolean().optional()
});

function revalidateReviewTarget(check: { intakeId: string | null; matterId: string | null }) {
  if (check.intakeId) revalidatePath(`/intakes/${check.intakeId}`);
  if (check.matterId) revalidatePath(`/matters/${check.matterId}`);
  revalidatePath("/conflicts");
}

/**
 * 利益冲突放行书面豁免签核（2026-12-24；2026-12-29 升级为逐条命中绑定 + 法定绝对禁止硬拦截 + 双边同意核验 + 受限隔离墙联动）。
 * 复核人＝系统超级管理员或律所指定的冲突放行复核人，且不得是本案承办人（超级管理员可自签，审计留痕）；
 * 须附归属本案的书面豁免附件（当事人知情同意书等）。资格与附件在签核与放行门禁均实时复核。
 */
export async function approveConflictWaiver(input: z.infer<typeof waiverSchema>) {
  const session = await requireSession("personal");
  const data = waiverSchema.parse(input);
  const reason = data.reason.trim();
  if (!reason) throw new ActionError("请填写豁免理由");
  await assertConflictReviewer(prisma, session.user.id);

  const secondaryDocId = data.secondaryDocumentId?.trim() || null;
  if (secondaryDocId && secondaryDocId === data.documentId) {
    throw new ActionError("双边知情同意的两份附件不能选择同一份文件；若为同一份合署豁免文件，请勾选合署确认");
  }

  const outcome = await approvalTransaction(async db => {
    // 事务内实时复核：账号在职、仍具复核资格（撤权即时失效）、不是本案承办人（超级管理员可自签，留痕）
    await assertConflictReviewer(db, session.user.id);
    const check = await getCurrentReview(db,data.checkId);
    if (!check) return null;
    // 书面豁免附件须为已上传、未删除、归属本次检索对应 intake/matter 的材料
    const doc = await db.document.findUnique({ where: { id: data.documentId }, select: { id: true, intakeId: true, matterId: true, deletedAt: true } });
    if (!doc || doc.deletedAt) throw new ActionError("书面豁免附件不存在或已删除，请先上传当事人知情同意书等附件");
    const belongs = (check.intakeId && doc.intakeId === check.intakeId) || (check.matterId && doc.matterId === check.matterId);
    if (!belongs) throw new ActionError("书面豁免附件须归属本案（收案/案件）材料");

    if (secondaryDocId) {
      const doc2 = await db.document.findUnique({ where: { id: secondaryDocId }, select: { id: true, intakeId: true, matterId: true, deletedAt: true } });
      if (!doc2 || doc2.deletedAt) throw new ActionError("双边豁免第二份附件不存在或已删除");
      const belongs2 = (check.intakeId && doc2.intakeId === check.intakeId) || (check.matterId && doc2.matterId === check.matterId);
      if (!belongs2) throw new ActionError("双边豁免第二份附件须归属本案（收案/案件）材料");
    }

    const { selfSign } = await assertMaySignTarget(db, session.user.id, check);
    const gate = await readWaiverGate(db, data.checkId);
    if (!gate.pending.length) throw new ActionError("当前没有待签核的命中，请刷新后核对");
    const hitById = new Map(gate.pending.map((h) => [h.id, h]));

    let selectedHits = gate.pending;
    if (data.hitIds && data.hitIds.length > 0) {
      const uniqueIds = [...new Set(data.hitIds)];
      selectedHits = uniqueIds.map((id) => {
        const hit = hitById.get(id);
        if (!hit) throw new ActionError("所选命中不存在、不属于本次检索或所属案件已不受一年回溯期限制");
        return hit;
      });
    } else {
      const distinctTargets = new Set(gate.pending.map((h) => `${h.targetType}:${h.targetId}`));
      if (distinctTargets.size > 1) {
        throw new ActionError("存在多个不同关联案件或主体的高风险命中，请逐条勾选本次书面豁免对应的命中记录，不得跨主体一签全免");
      }
    }

    if (selectedHits.some((h) => h.waiverPolicy === "FORBIDDEN")) {
      throw new ActionError("所选命中属于法定绝对禁止代理的利益冲突（本所成员为对方或利害对立方），依法不得通过书面知情同意豁免");
    }
    if (selectedHits.some((h) => h.waiverPolicy === "CONDITIONAL_VERIFY") && !data.verifiedSeparateMatter) {
      throw new ActionError("所选命中疑似同一案件同时代理双方、同一案件后续审理/执行反戈原委托人或刑事同案冲突（法定绝对禁止），须先核对案号与事实并勾选确认不属于上述绝对禁止情形，方可按相对冲突签核豁免");
    }
    if (selectedHits.some((h) => h.requiresBilateralConsent) && !secondaryDocId && !data.jointConsentConfirmed) {
      throw new ActionError("所选阻塞冲突涉及我所在办或结案未满一年的委托方，须同时关联双方知情同意附件（新委托方知情同意书 + 原委托方豁免函），或确认已上传包含各方委托人签章的合署豁免文件");
    }

    const targetMatterIdsToRestrict = selectedHits.filter((h) => h.targetType === "Matter").map((h) => h.targetId);
    const waiver = await recordConflictWaiverTx(db, {
      checkId: data.checkId,
      hitIds: selectedHits.map((h) => h.id),
      targetMatterIdsToRestrict,
      approverId: session.user.id,
      documentId: data.documentId,
      secondaryDocumentId: secondaryDocId,
      jointConsentConfirmed: data.jointConsentConfirmed,
      verifiedSeparateMatter: data.verifiedSeparateMatter,
      reason,
      intakeId: check.intakeId,
      matterId: check.matterId,
      selfSigned: selfSign
    });
    return {waiver,check};
  });
  if (!outcome) return {ok:false as const,message:"本次检索已失效，请核对最新复核事项"};
  const {waiver,check} = outcome;

  revalidateReviewTarget(check);
  revalidatePath("/approvals");
  return { ok: true as const, waiverId: waiver.id };
}

/**
 * 「非同一主体」认定（2026-12-24）：仅名称命中的高风险 / 阻塞命中，经复核人核验身份后记录为非同一主体，
 * 该命中不再触发放行门禁；不需附件。证件 / 信用代码一致的命中身份已确认，不能作此认定。
 * 复核人资格、非承办人与签核书面豁免同一口径。
 */
export async function markNotSameSubject(input: z.infer<typeof notSameSubjectSchema>) {
  const session = await requireSession("personal");
  const data = notSameSubjectSchema.parse(input);
  const reason = data.reason.trim();
  if (!reason) throw new ActionError("请填写认定依据");
  await assertConflictReviewer(prisma, session.user.id);

  const hitIds = [...new Set(data.hitIds)];

  const outcome = await approvalTransaction(async db => {
    await assertConflictReviewer(db, session.user.id);
    const check = await getCurrentReview(db,data.checkId);
    if (!check) return null;
    const { selfSign } = await assertMaySignTarget(db, session.user.id, check);
    const rows = await db.conflictHit.findMany({ where: { id: { in: hitIds }, checkId: data.checkId }, select: { id: true, targetType: true, severity: true, matchedField: true, matchedName: true } });
    if (rows.length !== hitIds.length) throw new ActionError("命中不存在或不属于本次检索");
    if (rows.some((r) => r.severity !== "HIGH" && r.severity !== "BLOCKING")) throw new ActionError("只能对高风险或阻塞命中作非同一主体认定");
    if (rows.some((r) => isIdentityConfirmed(r.matchedField))) {
      throw new ActionError("证件 / 信用代码一致的命中身份已确认，不能认定为非同一主体；如需放行请签核书面豁免");
    }
    const gate = await readWaiverGate(db, data.checkId);
    const gateById = new Map(gate.hits.map((h) => [h.id, h]));
    const removed=rows.find(r=>!gateById.has(r.id));
    if (removed) throw new ActionError(removed.targetType==="Intake" ? "该收案已退出本轮待审批范围，无须认定" : "该命中所属案件已结案或归档满一年，不受原案件限制，无须认定");
    if (rows.some((r) => gateById.get(r.id)?.waiverPolicy === "FORBIDDEN")) {
      throw new ActionError("法定绝对禁止代理的冲突命中不能认定放行");
    }
    // 已被有效认定或有效书面豁免覆盖的命中不重复登记
    const pending = new Set(gate.pending.map((h) => h.id));
    const targetIds = rows.filter((r) => pending.has(r.id)).map((r) => r.id);
    if (targetIds.some((id) => gateById.get(id)?.waiverPolicy === "CONDITIONAL_VERIFY") && !data.verifiedSeparateMatter) {
      throw new ActionError("疑似同一案件同时代理双方、同一案件后续审理/执行反戈原委托人或刑事同案/关联犯罪冲突命中，须先核对案号与事实并勾选确认不属于法定绝对禁止情形后，方可认定为非同一主体");
    }
    const count = await recordNotSameSubjectTx(db, {
      checkId: data.checkId,
      approverId: session.user.id,
      hitIds: targetIds,
      reason,
      verifiedSeparateMatter: data.verifiedSeparateMatter,
      intakeId: check.intakeId,
      matterId: check.matterId,
      selfSigned: selfSign
    });
    return {count,check};
  });
  if (!outcome) return {ok:false as const,message:"本次检索已失效，请核对最新复核事项"};
  const {count,check} = outcome;

  revalidateReviewTarget(check);
  revalidatePath("/approvals");
  return { ok: true as const, count };
}

export async function decideCoordination(input: unknown) {
  const {user}=await requireSession("personal");
  const data=z.object({checkId:z.string().cuid(),scope:z.string().regex(/^[a-f0-9]{64}$/),
    action:z.enum(["AGREE","DISPUTE","ALLOW","DENY"]),note:z.string().trim().min(1).max(500)}).parse(input);
  const target=await approvalTransaction(async db=>{
    const actor=await db.user.findUniqueOrThrow({where:{id:user.id},select:{active:true,role:true,roleDefinition:{select:{active:true}}}});
    if(!actor.active || (actor.role==="CUSTOM" && !actor.roleDefinition?.active)) throw new ActionError("账号或岗位已停用");
    return decideCoordinationTx(db,user.id,data);
  });
  revalidatePath("/conflicts");
  if(target.intakeId) revalidatePath("/intakes/"+target.intakeId);
  if(target.matterId) revalidatePath("/matters/[id]","page");
}
