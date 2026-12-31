"use server";
import {approvalTransaction} from "@/lib/approvals/service";
import {changeWorkTx,readWorkRows,responsibilityReady} from "@/server/reminders/responsibility";
import { roleMutation, checkRoleMutation } from "@/lib/roles/service";

import { z } from "zod";
import {hasCustomPermission} from "@/lib/roles/catalog";
import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/auth/session";
import { audit } from "@/server/audit";
import { createNotification } from "@/server/notifications/create";
import { assertMatterWritable } from "@/lib/archive/guard";
import { matterAssociationFilter,matterSummaryFilter, assertCanAssociateMatter, assertCanHandleMatter, financeRoleAssociatesAnyMatter } from "@/lib/permissions";
import { matterHrefById, revalidateMatter } from "@/server/matters/route";
import { recordTimelineEvent } from "@/server/timeline/record";
import { ActionError } from "@/lib/action-error";
import { shDayKey } from "@/lib/ui/sh-time";
import {
  COMPANION_ITEM_CODES,
  companionItemByCode,
  parseCompanionMarker
} from "@/lib/service-events/companion-checklist";
import { closeCompanionTaskTx, createCompanionTasksTx } from "./companion-core";

const taskCreateSchema = z.object({
  matterId: z.string().cuid(),
  title: z.string().min(1, "事项标题必填").max(200),
  description: z.string().max(2000).optional().or(z.literal("")),
  assigneeId: z.string().cuid().optional().or(z.literal("")),
  dueAt: z.coerce.date().optional(),
  priority: z.coerce.number().int().min(0).max(2).default(0)
});

const taskUpdateSchema = taskCreateSchema.extend({
  id: z.string().cuid()
});

export type TaskCreateInput = z.infer<typeof taskCreateSchema>;
export type TaskUpdateInput = z.infer<typeof taskUpdateSchema>;

export async function createTask(input: TaskCreateInput) {
  const session = await requireSession("schedule.write");
  const data = taskCreateSchema.parse(input);
  if (parseCompanionMarker(data.description)) throw new ActionError("配套手续请从所属节点创建");
  await assertCanAssociateMatter(session.user.id, data.matterId);
  await assertMatterWritable(data.matterId);

  const created = await roleMutation(session.user, "schedule.write", async roleDb => roleDb.task.create({
    data: {
      matterId: data.matterId,
      title: data.title,
      description: data.description || null,
      assigneeId: data.assigneeId || null,
      dueAt: data.dueAt,
      priority: data.priority
    }
  }));

  await audit({
    userId: session.user.id,
    action: "TASK_CREATE",
    targetType: "Task",
    targetId: created.id,
    detail: { matterId: data.matterId, title: created.title }
  });

  // v0.43 项4：写入案件动态时间线
  await roleMutation(session.user, "schedule.write", async roleDb => recordTimelineEvent(roleDb, {
      matterId: data.matterId,
      eventType: "TASK_ADDED",
      title: `新增事项：${created.title}`,
      occurredAt: new Date(),
      refType: "Task",
      refId: created.id
    }));

  // 通知被指派人（非创建者本人时）
  if (data.assigneeId && data.assigneeId !== session.user.id) {
    await createNotification({
      userId: data.assigneeId,
      type: "TASK_ASSIGNED",
      title: "您有新事项",
      content: `事项「${created.title}」已指派给您`,
      href: await matterHrefById(data.matterId),
      refType: "Task",
      refId: created.id
    });
  }

  await revalidateMatter(data.matterId);
  return { ok: true, id: created.id };
}

export async function updateTask(input: TaskUpdateInput) {
  const session = await requireSession("schedule.write");
  const data = taskUpdateSchema.parse(input);
  const current = await prisma.task.findUnique({
    where: { id: data.id },
    select: { matterId: true, assigneeId: true, description: true }
  });
  if (!current || current.matterId !== data.matterId) throw new ActionError("事项不存在或不属于当前案件");
  await assertCanAssociateMatter(session.user.id, current.matterId);
  await assertMatterWritable(current.matterId);
  if (parseCompanionMarker(current.description) || parseCompanionMarker(data.description)) {
    throw new ActionError("配套手续不能通过普通任务编辑，请从事项责任面板改期或交接");
  }
  if(await responsibilityReady(prisma)&&data.assigneeId!==current.assigneeId)throw new ActionError("变更责任人请从事项责任面板发起交接，接收后生效");
  const { id, matterId, ...rest } = data;

  await roleMutation(session.user, "schedule.write", async roleDb => roleDb.task.update({
    where: { id, matterId: current.matterId },
    data: {
      title: rest.title,
      description: rest.description || null,
      assigneeId: rest.assigneeId || null,
      dueAt: rest.dueAt,
      priority: rest.priority
    }
  }));

  await audit({
    userId: session.user.id,
    action: "TASK_UPDATE",
    targetType: "Task",
    targetId: id
  });

  await revalidateMatter(matterId);
  return { ok: true };
}

export async function toggleTaskCompleted(id: string) {
  const session = await requireSession("schedule.write");
  const current = await prisma.task.findUnique({ where: { id } });
  if (!current) return { ok: false };
  await assertCanAssociateMatter(session.user.id, current.matterId);
  await assertMatterWritable(current.matterId);
  if (parseCompanionMarker(current.description)) {
    throw new ActionError("该待办为节点行政配套事项，须由对应责任岗位（用章回填 / 财务核付款 / 经办核回执）核验凭证后关闭");
  }

  if(await responsibilityReady(prisma)){
    if(current.completed)throw new ActionError("重新办理请从事项责任面板填写原因");
    await approvalTransaction(async db=>{const w=(await readWorkRows(db)).find(w=>w.kind==='Task'&&w.targetId===id);if(!w)throw new ActionError('事项责任缺失');await changeWorkTx(db,session.user.id,{id:w.id,revision:w.revision,action:'COMPLETE',reason:'经办通过完成操作确认已办结'});});
    await revalidateMatter(current.matterId);return {ok:true};
  }
  const next = !current.completed;
  await roleMutation(session.user, "schedule.write", async roleDb => roleDb.task.update({
    where: { id },
    data: {
      completed: next,
      completedAt: next ? new Date() : null
    }
  }));

  await audit({
    userId: session.user.id,
    action: next ? "TASK_COMPLETE" : "TASK_REOPEN",
    targetType: "Task",
    targetId: id
  });

  await revalidateMatter(current.matterId);
  return { ok: true };
}

/**
 * M-3b（2026-09-20 D 批）：批量人工办结低风险运营任务。仅 Task 类型（期限/开庭/保全天然
 * 不经此入口），逐项走与单条完成相同的责任链（COMPLETE + 原因），必须填写统一处置结果；
 * 单条失败不阻断其余，结果逐条返回。
 */
export async function completeTasksBatch(input: { ids: string[]; reason: string }) {
  const session = await requireSession("schedule.write");
  const reason = input.reason.trim();
  if (!reason) throw new ActionError("请填写批量办结的统一处置结果或原因");
  if (!input.ids.length) throw new ActionError("请先选择要办结的任务");
  // 2026-09-20 P3 修复：超过单批上限直接报错引导分批（此前静默截断到 100，被丢条目无提示）
  if (input.ids.length > 100) throw new ActionError(`单次批量办结最多 100 条（已选 ${input.ids.length} 条），请分批处理`);
  const results: { id: string; ok: boolean; error?: string }[] = [];
  for (const id of input.ids) {
    try {
      const current = await prisma.task.findUnique({ where: { id } });
      if (!current) throw new ActionError("任务不存在");
      if (current.completed) { results.push({ id, ok: true }); continue; }
      if (parseCompanionMarker(current.description)) {
        throw new ActionError("节点行政配套待办须按对应责任岗位核验凭证后单独关闭");
      }
      await assertCanAssociateMatter(session.user.id, current.matterId);
      await assertMatterWritable(current.matterId);
      if (await responsibilityReady(prisma)) {
        await approvalTransaction(async db => {
          const w = (await readWorkRows(db)).find(w => w.kind === "Task" && w.targetId === id);
          if (!w) throw new ActionError("事项责任缺失");
          await changeWorkTx(db, session.user.id, { id: w.id, revision: w.revision, action: "COMPLETE", reason });
        });
      } else {
        await roleMutation(session.user, "schedule.write", async roleDb => roleDb.task.update({
          where: { id },
          data: { completed: true, completedAt: new Date() }
        }));
      }
      await audit({ userId: session.user.id, action: "TASK_COMPLETE", targetType: "Task", targetId: id, detail: { batch: true, reason } });
      results.push({ id, ok: true });
    } catch (e) {
      results.push({ id, ok: false, error: e instanceof Error ? e.message : "失败" });
    }
  }
  revalidatePath("/schedule");
  return { ok: true, results };
}

export async function deleteTask(id: string) {
  if(await responsibilityReady(prisma))throw new ActionError("请在事项责任面板取消任务并填写原因，原记录保留");
  const session = await requireSession("schedule.write");
  const current = await prisma.task.findUnique({ where: { id } });
  if (!current) return { ok: false };
  await assertCanAssociateMatter(session.user.id, current.matterId);
  await assertMatterWritable(current.matterId);
  if (parseCompanionMarker(current.description)) {
    throw new ActionError("该待办为节点行政配套事项，须由对应责任岗位（用章回填 / 财务核付款 / 经办核回执）核验凭证后关闭");
  }

  await roleMutation(session.user, "schedule.write", async roleDb => roleDb.task.delete({ where: { id } }));

  await audit({
    userId: session.user.id,
    action: "TASK_DELETE",
    targetType: "Task",
    targetId: id
  });

  await revalidateMatter(current.matterId);
  return { ok: true };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 第4步（阶段三）：勾选生成节点行政配套待办 & 分岗位核验关闭
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const createCompanionSchema = z.object({
  sourceType: z.enum(["DEADLINE", "PRESERVATION_PROPERTY"]),
  sourceId: z.string().min(1).max(60),
  itemCodes: z.array(z.enum(COMPANION_ITEM_CODES)).min(1, "请先勾选至少一项配套待办").max(10),
  assigneeId: z.string().cuid().optional().or(z.literal(""))
});

/** 勾选后生成节点行政配套待办（不自动发起用章审批、不自动记账；续封沿用保全到期日） */
export async function createCompanionTasks(input: z.input<typeof createCompanionSchema>) {
  const session = await requireSession("schedule.write");
  const data = createCompanionSchema.parse(input);

  let matterId: string | null = null;
  if (data.sourceType === "DEADLINE") {
    const d = await prisma.deadline.findUnique({
      where: { id: data.sourceId },
      select: { procedure: { select: { matterId: true } } }
    });
    matterId = d?.procedure.matterId ?? null;
  } else {
    const p = await prisma.preservationProperty.findUnique({
      where: { id: data.sourceId },
      select: { target: { select: { case: { select: { matterId: true } } } } }
    });
    matterId = p?.target.case.matterId ?? null;
  }
  if (!matterId) throw new ActionError("来源节点不存在或尚未关联案件");
  await assertCanHandleMatter(session.user, matterId);
  await assertMatterWritable(matterId);

  const res = await prisma.$transaction(async (tx) => {
    await checkRoleMutation(tx, session.user, "schedule.write");
    if(data.sourceType==="DEADLINE"&&data.itemCodes.includes("NOTICE_FEE")){
      const current=await tx.deadline.findUniqueOrThrow({where:{id:data.sourceId},include:{origin:{select:{meta:true}}}});
      (await import("@/lib/service-events/review")).assertDeadlineAction(current,"complete");
    }
    return createCompanionTasksTx(tx, session.user, {
      sourceType: data.sourceType,
      sourceId: data.sourceId,
      itemCodes: data.itemCodes,
      assigneeId: data.assigneeId || null
    });
  });

  revalidatePath("/schedule");
  await revalidateMatter(res.matterId);
  return { ok: true, ...res };
}

const closeCompanionSchema = z.object({
  taskId: z.string().min(1).max(60),
  sealRequestId: z.string().max(60).nullish(),
  feeEntryId: z.string().max(60).nullish(),
  reimbursementId: z.string().max(60).nullish(),
  payer:z.string().trim().min(1).max(80).optional(),
  amount:z.string().regex(/^\d{1,10}(?:\.\d{1,2})?$/).refine(s=>Number(s)>0).optional(),
  paidDay:z.string().date().refine(day=>day<=shDayKey(new Date())).optional(),
  eventVersion:z.number().int().positive().optional(),
  reuseConfirmed:z.boolean().optional(),
  paymentRef: z.string().max(120).nullish(),
  serviceEventId: z.string().max(60).nullish(),
  documentId: z.string().max(60).nullish(),
  receiptRef: z.string().max(200).nullish(),
  note: z.string().max(500).nullish()
});

/** 分岗位核验关闭配套待办（用章人回填 / 财务核付款 / 经办核回执） */
export async function closeCompanionTask(input: z.input<typeof closeCompanionSchema>) {
  const session = await requireSession("personal");
  const data = closeCompanionSchema.parse(input);

  if(data.paymentRef&&!data.feeEntryId&&!data.reimbursementId&&(!data.payer||!data.amount||!data.paidDay))throw new ActionError("外部缴费请填写付款人、实际付款日及金额");
  if(data.serviceEventId&&(!data.eventVersion||data.receiptRef||data.documentId))throw new ActionError("请重新核对提交版本");
  const res = await approvalTransaction(async tx=>{
    const {resolveRoleUser}=await import("@/lib/roles/service");
    const live=await resolveRoleUser(session.user.id,session.user.role,tx);
    if(!live.enabled) throw new ActionError("岗位已变化，请刷新");
    return closeCompanionTaskTx(tx,{...live,id:session.user.id},data);
  });
  revalidatePath("/");
  if (res.gate === "SEAL_BACKFILL") revalidatePath("/approvals");
  revalidatePath("/schedule");
  if (res.gate === "FINANCE_PAYMENT") revalidatePath("/finance");
  await revalidateMatter(res.matterId);
  return { ok: true, ...res };
}

export type PendingFinanceCompanion = {
  taskId: string;
  title: string;
  label: string;
  dueAt: Date | null;
  matter: { id: string; internalCode: string; firmCaseNo: string | null; title: string };
  costs: { id: string; label: string }[];
  paidReimbursements: { id: string; label: string }[];
};

/** 财务页待核验缴费手续队列：仅面向具全所财务登记/确认权人员，仅返回案件概要字段与付款凭证选项 */
export async function paymentChoices(matterId:string) {
 const {user}=await requireSession("finance.read");
 if(!financeRoleAssociatesAnyMatter(user)||!matterId)return [];
 if(!await prisma.matter.count({where:{id:matterId,status:{not:"ARCHIVED"},...matterSummaryFilter(user.id)}}))return [];
 return (await import("./companion-links")).openPayments(prisma,matterId);
}
export async function listPendingFinanceCompanions(): Promise<PendingFinanceCompanion[]> {
  const session = await requireSession("personal");
  if (!financeRoleAssociatesAnyMatter(session.user)||!hasCustomPermission(session.user,"finance.read")) return [];

  const openTasks = await prisma.task.findMany({
    where: {
      completed: false,
      description: { startsWith: "[配套待办:" },
      matter: { ...matterSummaryFilter(session.user.id), status: { not: "ARCHIVED" } }
    },
    orderBy: [{ dueAt: "asc" }, { createdAt: "asc" }],
    select: {
      id: true,
      title: true,
      description: true,
      dueAt: true,
      matterId: true,
      matter: { select: { id: true, internalCode: true, firmCaseNo: true, title: true } }
    }
  });

  const matched = openTasks.flatMap((row) => {
    const marker = parseCompanionMarker(row.description);
    if (!marker || marker.gate !== "FINANCE_PAYMENT") return [];
    const def = companionItemByCode(marker.code);
    return [{ ...row, label: def?.label ?? row.title }];
  });
  if (!matched.length) return [];

  const matterIds = [...new Set(matched.map((r) => r.matterId))];
  const [costs, paidReimbs] = await Promise.all([
    prisma.feeEntry.findMany({
      where: { matterId: { in: matterIds }, type: "COST",expenseEffects:{none:{}},reimbursement:null },
      orderBy: { occurredAt: "desc" },
      select: { id: true, matterId: true, occurredAt: true, amount: true, note: true }
    }),
    prisma.reimbursement.findMany({
      where: { matterId: { in: matterIds }, status: "POSTED", paidAt: { not: null }, reversedAt: null },
      orderBy: { paidAt: "desc" },
      select: { id: true, matterId: true, paidAt: true, spentAt: true, amount: true, note: true }
    })
  ]);

  const costsByMatter = new Map<string, { id: string; label: string }[]>();
  for (const c of costs) {
    const list = costsByMatter.get(c.matterId) ?? [];
    list.push({
      id: c.id,
      label: [shDayKey(c.occurredAt), `¥${Number(c.amount).toLocaleString("zh-CN")}`, c.note?.trim()].filter(Boolean).join(" · ")
    });
    costsByMatter.set(c.matterId, list);
  }

  const reimbsByMatter = new Map<string, { id: string; label: string }[]>();
  for (const r of paidReimbs) {
    if (!r.matterId) continue;
    const list = reimbsByMatter.get(r.matterId) ?? [];
    list.push({
      id: r.id,
      label: [shDayKey(r.paidAt ?? r.spentAt), `报销实付 ¥${Number(r.amount).toLocaleString("zh-CN")}`, r.note.trim()].filter(Boolean).join(" · ")
    });
    reimbsByMatter.set(r.matterId, list);
  }

  return matched.map((row) => ({
    taskId: row.id,
    title: row.title,
    label: row.label,
    dueAt: row.dueAt,
    matter: row.matter,
    costs: costsByMatter.get(row.matterId) ?? [],
    paidReimbursements: reimbsByMatter.get(row.matterId) ?? []
  }));
}

/** 只给实际盖章人显示本人回填的凭证和手续短名，不下发案件期限、材料和任务说明。 */
export async function listStampedCompanions() {
  const { user } = await requireSession("personal");
  const seals = await prisma.sealRequest.findMany({
    where: { stampedById:user.id, status:"STAMPED", stampedDocId:{not:null},
      matter:{ ...matterSummaryFilter(user.id), status:{not:"ARCHIVED"},
        tasks:{some:{completed:false,description:{contains:"|gate=SEAL_BACKFILL|"}}} } },
    orderBy:{stampedAt:"desc"}, select:{id:true,code:true,matterId:true,documentTitle:true,purpose:true,sealDocTypeLabel:true,requestedBy:{select:{name:true}},stampedDoc:{select:{name:true}}}
  });
  if(!seals.length) return [];
  const tasks=await prisma.task.findMany({
    where:{completed:false,description:{contains:"|gate=SEAL_BACKFILL|"},
      matterId:{in:seals.flatMap(s=>s.matterId?[s.matterId]:[])}},
    select:{id:true,description:true,matter:{select:{id:true,internalCode:true,title:true}}}
  });
  return tasks.flatMap(t=>{
    const marker=parseCompanionMarker(t.description);
    if(marker?.gate!=="SEAL_BACKFILL")return [];
    const label=companionItemByCode(marker.code)?.label;
    if(!label)return [];
    return [{taskId:t.id,label,matter:t.matter,stampedSeals:seals.filter(s=>s.matterId===t.matter.id)
      .map(s=>({id:s.id,label:[s.code,s.documentTitle,s.sealDocTypeLabel,s.purpose,s.requestedBy.name,s.stampedDoc?.name].filter(Boolean).join(" · ")}))}];
  });
}

/** 确认缴费通知后，显式关联一项同程序手续或独立准备缴费。 */
export async function arrangePaymentNotice(input:{deadlineId:string;taskId?:string;date:string}){
 const {user}=await requireSession("schedule.write");
 const {deadlineId,taskId,date}=z.object({deadlineId:z.string().max(60),taskId:z.string().max(60).optional(),date:z.string().datetime()}).parse(input);
 const {companionSource}=await import("./companion-links");
 const {assertDeadlineAction}=await import("@/lib/service-events/review");
 const matterId=await approvalTransaction(async db=>{
   await checkRoleMutation(db,user,"schedule.write");
   const row=await db.deadline.findUniqueOrThrow({where:{id:deadlineId},include:{origin:{select:{meta:true}},procedure:{select:{matterId:true}}}});
   const matterId=row.procedure.matterId;
   if(row.category!=="CUSTOM" || row.dueAt.toISOString()!==date || !await db.matter.count({where:{id:matterId,deletedAt:null,status:{not:"ARCHIVED"},...matterAssociationFilter(user.id)}}))throw new ActionError("请核对本程序和缴费日期");
   assertDeadlineAction(row,"complete");
   const evidenceKey="notice:"+row.id;
   if(await db.companionEvidenceLink.count({where:{evidenceKey,state:"NOTICE",task:{responsibility:{state:{not:"CANCELLED"}}}}}))throw new ActionError("本次通知已有缴费手续，请核对原记录");
   const id=taskId||(await createCompanionTasksTx(db,user,{sourceType:"DEADLINE",sourceId:row.id,itemCodes:["NOTICE_FEE"]})).createdIds[0];
   if(!id)throw new ActionError("已有缴费手续，请刷新后核对");
   const task=await db.task.findUniqueOrThrow({where:{id},include:{responsibility:true}});
   const marker=parseCompanionMarker(task.description);
   if(task.completed||task.matterId!==matterId||marker?.gate!=="FINANCE_PAYMENT"||marker.sourceType!=="DEADLINE"||
     !await db.deadline.count({where:{id:marker.sourceId,procedureId:row.procedureId}}))throw new ActionError("仅可关联同一程序的未办缴费手续");
   const work=task.responsibility;
   if(!work)throw new ActionError("缺少事项责任记录");
   if(taskId)await changeWorkTx(db,user.id,{id:work.id,revision:work.revision,action:"RESCHEDULE",dueAt:row.dueAt,reason:"按已核实的缴费通知安排"});
   await db.companionEvidenceLink.updateMany({where:{taskId:id,state:"NOTICE"},data:{state:"SUPERSEDED"}});
   await db.companionEvidenceLink.create({data:{taskId:id,actorId:user.id,state:"NOTICE",evidenceKey,sourceKey:companionSource(task.description),snapshot:{date,procedureId:row.procedureId,prior:task.dueAt?.toISOString()??null}}});
   return matterId;
 });
 await revalidateMatter(matterId); revalidatePath("/finance");revalidatePath("/schedule");
}

/** 只给本案经办返回当前手续所属程序的有效提交摘要。 */
export async function receiptChoices(taskId:string){
  const {user}=await requireSession("schedule.write");
  if(!hasCustomPermission(user,"schedule.read")||!hasCustomPermission(user,"matters.read"))return [];
  const task=await prisma.task.findFirst({where:{id:taskId,completed:false,matter:{deletedAt:null,...matterAssociationFilter(user.id)}},select:{description:true,matterId:true}});
  const mark=parseCompanionMarker(task?.description);
  if(!task||mark?.gate!=="HANDLER_RECEIPT"||mark.sourceType!=="DEADLINE")return [];
  const deadline=await prisma.deadline.findFirst({where:{id:mark.sourceId,procedure:{matterId:task.matterId}},select:{procedureId:true}});
  if(!deadline)return [];
  const {serviceEventMetaSchema}=await import("@/lib/service-events/vocab");
  const events=await prisma.serviceEvent.findMany({where:{procedureId:deadline.procedureId,kind:"OUR_SUBMISSION",submittedAt:{not:null}},orderBy:{submittedAt:"desc"},select:{id:true,submittedAt:true,meta:true}});
  return events.flatMap(e=>{
    const meta=serviceEventMetaSchema.safeParse(e.meta).data;
    if(!meta||meta.voided||!e.submittedAt||meta.verification.status==="NEEDS_CHECK")return [];
    const proof=meta.source.receiptRef||meta.source.trackingNo||(meta.source.documentId&&hasCustomPermission(user,"documents.read")?"已附凭证":null);
    return proof?[{id:e.id,label:[shDayKey(e.submittedAt),meta.subject.name,proof].join(" · "),version:meta.version}]:[];
  });
}
