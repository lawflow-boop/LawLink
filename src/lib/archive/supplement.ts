import { ActionError } from "@/lib/action-error";
import { parseArchiveSnapshot, type ArchiveDocumentSnapshot } from "./snapshot";
import type { SupplementInput } from "@/server/archive/schemas";

export const supplementLabels = { ADD: "新增材料", FILL: "补齐原卷缺项", CORRECT: "材料更正" };
export const supplementChecks = [
  { id: "supplement_scope", label: "已核对本次补充范围、原因和对应的历史材料或缺项" },
  { id: "supplement_files", label: "已核对新增文件版本、原件去向、目录顺序和页数" },
  { id: "supplement_followup", label: "已核对是否需要另行跟进送达、期限或财务事项" },
];

type RecordInfo = { id: string; archiveNo: string; supplementOfId: string | null; checklistJson: unknown };
export function archiveHistory(records: RecordInfo[]) {
  const root = records.find((r) => !r.supplementOfId);
  if (!root || records.some((r) => r !== root && r.supplementOfId !== root.id))
    throw new ActionError("原卷关联异常，请核对已批准的归档记录");
  const gaps = new Map<string, string>();
  const targets = new Map<string, string>();
  const frozen = new Set<string>();
  const batches = records.map((r) => {
    const snapshot = parseArchiveSnapshot(r.checklistJson);
    if (!snapshot) throw new ActionError("已批准卷宗缺少可核验的材料快照");
    const change = snapshot.supplement;
    if (r === root)
      for (const item of snapshot.checklist.items) {
        if (item.required && item.status === "MISSING") gaps.set(item.id, item.label);
      }
    if (change?.kind === "FILL") gaps.delete(change.target);
    if (change?.kind === "CORRECT") targets.delete(change.target);
    const files = snapshot.documents.filter((d) => {
      frozen.add(d.id);
      frozen.add(d.sha256);
      return !d.checklistItemIds.some((item) => ["archive_cover", "archive_catalog"].includes(item));
    });
    for (const file of files) targets.set(file.id, r.archiveNo + " · " + file.order + " · " + file.name);
    return {
      number: r.archiveNo,
      count: files.length,
      label: change ? supplementLabels[change.kind] : r === root ? "原卷" : "补卷",
      reason: change?.reason,
      target: change?.targetLabel,
    };
  });
  return { frozen, summary: { batches, gaps: [...gaps], targets: [...targets] } };
}

export function validateSupplement(
  history: ReturnType<typeof archiveHistory>,
  change: SupplementInput | undefined,
  files: ArchiveDocumentSnapshot[],
) {
  if (!change?.reason.trim() || !files.length) throw new ActionError("请填写补充原因并选择本次材料");
  if (files.some((d) => history.frozen.has(d.id) || history.frozen.has(d.sha256)))
    throw new ActionError("请移除已批准卷宗中的重复文件");
  const { kind, target } = change;
  const choices = kind === "FILL" ? history.summary.gaps : history.summary.targets;
  const targetLabel = kind === "ADD" ? "新增" : choices.find(([id]) => id === target)?.[1];
  if (!targetLabel || (kind === "ADD" && target)) throw new ActionError("补充对象无效或已处理，请重新选择");
  if (kind === "FILL" && !files.some((d) => d.checklistItemIds.includes(target)))
    throw new ActionError("请将实际材料关联到所选缺项");
  return { ...change, targetLabel };
}

/** 例外核准中的“不适用”不计入待补项。仅合并同一原卷下已经批准的补缺。 */
export function archiveGapCounts(root:ReturnType<typeof parseArchiveSnapshot>, children:unknown[]) {
  const missing=root?.checklist.items.filter(i=>i.required&&i.status==="MISSING")??[];
  const filled=new Set<string>();
  for(const value of children) {
    const item=parseArchiveSnapshot(value);
    const change=item?.supplement;
    if(change?.kind==="FILL" && item?.checklist.items.some(i=>i.id===change.target&&i.status==="ATTACHED"&&i.documentIds.length))
      filled.add(change.target);
  }
  return {atApproval:missing.length,remaining:missing.filter(i=>!filled.has(i.id)).length};
}
