import type { Prisma } from "@prisma/client";
import { ActionError } from "@/lib/action-error";
import { sha256 } from "@/lib/storage/crypto";
import { formatDate, formatDateTime } from "@/lib/utils";
import { procedureTypeLabel, matterCategoryLabel } from "@/lib/enums";
import { readIntakeRounds } from "@/server/intakes/revision-history";
import { checklistForCategory } from "@/lib/archive/checklists";
import { CLOSED_REASON_CN, formLabels, type formInput, type FormKind } from "./schemas";

type Fields = ReturnType<typeof formInput.parse>;
export async function formSource(db: Prisma.TransactionClient, input: Fields) {
  const { kind, matterId } = input;
  const m = await db.matter.findFirst({
    where: { id: matterId, deletedAt: null },
    select: {
      internalCode: true,
      firmCaseNo: true,
      title: true,
      category: true,
      closedAt: true,
      status: true,
      serviceScope: true,
      serviceStart: true,
      serviceEnd: true,
      owner: { select: { name: true } },
      primaryClient: { select: { name: true } },
      members: { select: { user: { select: { name: true } } }, orderBy: { userId: "asc" } },
      procedures: {
        where: { engagement: "ENGAGED" },
        orderBy: { order: "asc" },
        select: {
          type: true,
          customLabel: true,
          caseNumber: true,
          handlingAgency: true,
          concludedAt: true,
          outcome: true,
        },
      },
      intake: {
        select: {
          id: true,
          status: true,
          revisions: {
            orderBy: { round: "desc" },
            take: 1,
            select: {
              id: true,
              round: true,
              approvalRequest: { select: { code: true, status: true, completedAt: true } },
            },
          },
        },
      },
    },
  });
  if (
    !m ||
    m.status !== "CLOSED" ||
    !m.closedAt ||
    !checklistForCategory(m.category).items.some((i) => i.id === kind)
  )
    throw new ActionError("本案状态或清单不支持生成该材料");
  const title = formLabels[kind];
  const lines: string[] = [];
  if (kind === "intake_form") {
    const revision = m.intake?.revisions[0];
    const approval = revision?.approvalRequest;
    if (!m.intake || m.intake.status !== "CONVERTED" || !revision || (approval && approval.status !== "APPROVED"))
      throw new ActionError("没有可核实的已转案收案轮次，请上传原登记表");
    const round = (await readIntakeRounds(db, m.intake.id, false)).find((r) => r.id === revision.id);
    if (!round) throw new ActionError("收案快照不可用，请上传原登记表");
    lines.push(
      "收案送审记录　第 " + round.round + " 轮　" + round.submittedAt,
      approval
        ? "审批记录　" +
            approval.code +
            "　已通过　" +
            (approval.completedAt ? formatDateTime(approval.completedAt) : "时间待核")
        : "已转为正式案件，审批信息请核对原始记录",
    );
    const labels = [
      "所案号",
      "案件名称",
      "案件类别",
      "收案日期",
      "主办",
      "共同承办",
      "案由",
      "补充案由",
      "服务范围",
      "首程序",
      "办理机构",
      "服务开始",
      "服务结束",
    ];
    for (const label of labels) {
      const field = round.fields.find((f) => f.label === label);
      if (field && (field.value !== "未填写" || labels.indexOf(label) < 5)) lines.push(label + "　" + field.value);
    }
    for (const party of round.parties) {
      const name = party.find((f) => f.label === "姓名/名称")?.value;
      if (name) lines.push((party.find((f) => f.label === "本案角色")?.value || "当事人") + "　" + name);
    }
    lines.push("利益冲突检索　" + (round.conflict.conclusion || "待核"), "收费约定　详见原委托合同及收费记录");
  } else {
    if (!input.closedReason || !input.summary.trim()) throw new ActionError("请先核对结案方式和结案小结");
    const reason =
      input.closedReason === "OTHER" && input.reasonDetail
        ? input.reasonDetail
        : CLOSED_REASON_CN[input.closedReason];
    const team = [...new Set([m.owner.name, ...m.members.map((a) => a.user.name)])];
    lines.push(
      "所案号　" + (m.firmCaseNo || "未登记") + "　内部编号　" + m.internalCode,
      "案件名称　" + m.title,
      "案件类别　" + matterCategoryLabel[m.category],
      "委托人　" + (m.primaryClient?.name || "待核"),
      "主办律师　" + m.owner.name,
      "承办团队　" + team.join("、"),
    );
    if (m.serviceScope) lines.push("服务范围　" + m.serviceScope);
    if (m.serviceStart || m.serviceEnd)
      lines.push(
        "约定服务期间　" +
          (m.serviceStart ? formatDate(m.serviceStart) : "待核") +
          " 至 " +
          (m.serviceEnd ? formatDate(m.serviceEnd) : "待核"),
      );
    for (const proc of m.procedures)
      lines.push(
        [
          proc.customLabel || procedureTypeLabel[proc.type],
          proc.caseNumber,
          proc.handlingAgency,
          proc.concludedAt ? formatDate(proc.concludedAt) : "",
          proc.outcome,
        ]
          .filter(Boolean)
          .join("　"),
      );
    lines.push("结案日期　" + formatDate(m.closedAt), "结案方式　" + reason);
    if (input.judgmentSummary) lines.push("办理结果　" + input.judgmentSummary);
    lines.push(kind === "term_summary" ? "顾问服务情况" : "办理情况", input.summary.trim());
    if (kind === "closing_form") {
      lines.push(
        "原件退还、移交或保管　" + (input.originals || "待核实并填写"),
        "收款与票据　以财务台账为准，待确认款不计入已收款",
        "财务核对　________________",
      );
    }
  }
  lines.push("经办人签名　________________　　日期　____年__月__日");
  return { title, lines, hash: sha256(Buffer.from(JSON.stringify([matterId, kind, title, lines]))) };
}

export async function verifyForms(
  db: Prisma.TransactionClient,
  fields: Omit<Fields, "kind">,
  ids: string[],
  assignments: Record<string, string[]>,
) {
  const docs = await db.document.findMany({
    where: {
      matterId: fields.matterId,
      id: { in: ids },
      templateContextSnapshot: { path: ["archiveForm"], equals: true },
    },
    select: { id: true, isLatest: true, templateContextSnapshot: true, sha256: true },
  });
  for (const doc of docs) {
    const meta = doc.templateContextSnapshot as { kind: FormKind; hash: string; digest: string };
    if (
      !doc.isLatest ||
      !Object.hasOwn(formLabels, meta.kind) ||
      !assignments[meta.kind]?.includes(doc.id) ||
      meta.digest !== doc.sha256 ||
      meta.hash !== (await formSource(db, { ...fields, kind: meta.kind })).hash
    )
      throw new ActionError(
        "“" + (formLabels[meta.kind] || "行政材料") + "”来源或版本已变化，请重新生成并核对，或上传定稿",
      );
  }
}
