/**
 * 第4步（阶段三）：节点临期行政配套清单（纯函数，无数据库依赖）。
 *
 * 口径（设计稿「回执台账与期限」）：
 * - 临期提示上诉用章及诉讼费、答辩举证和申请执行用章、续封用章及保全费；
 * - 续封沿用保全到期日（不新建镜像期限）；
 * - 勾选才建待办，系统不自动发起审批、不自动记账；
 * - 用章人回填、财务核付款、经办核回执后各自关闭。
 */

export type CompanionSourceType = "DEADLINE" | "PRESERVATION_PROPERTY";
export type CompanionCloseGate = "SEAL_BACKFILL" | "FINANCE_PAYMENT" | "HANDLER_RECEIPT";

export const COMPANION_ITEM_CODES = [
  "NOTICE_FEE",
  "APPEAL_SEAL",
  "APPEAL_FEE",
  "APPEAL_RECEIPT",
  "RESPONSE_SEAL",
  "RESPONSE_RECEIPT",
  "EVIDENCE_SEAL",
  "EVIDENCE_RECEIPT",
  "ENFORCEMENT_SEAL",
  "ENFORCEMENT_RECEIPT",
  "RENEWAL_SEAL",
  "RENEWAL_FEE",
  "RENEWAL_RECEIPT"
] as const;
export type CompanionItemCode = (typeof COMPANION_ITEM_CODES)[number];

export type CompanionItemDef = {
  code: CompanionItemCode;
  label: string;
  gate: CompanionCloseGate;
  gateLabel: string;
  sourceType: CompanionSourceType;
  applicableCategories?: readonly string[];
  guide: string;
};

export const COMPANION_GATE_LABEL: Record<CompanionCloseGate, string> = {
  SEAL_BACKFILL: "用章人盖章回填后关闭",
  FINANCE_PAYMENT: "财务核实实际付款后关闭（不自动记账）",
  HANDLER_RECEIPT: "经办律师核对提交/受理回执后关闭"
};

export const COMPANION_ITEMS: readonly CompanionItemDef[] = [
  {code:"NOTICE_FEE",label:"核对通知缴费",gate:"FINANCE_PAYMENT",gateLabel:COMPANION_GATE_LABEL.FINANCE_PAYMENT,sourceType:"DEADLINE",applicableCategories:["CUSTOM"],guide:"按本次通知核对付款凭证，不自动记账。"},
  // 上诉类（含抗诉、不服劳动仲裁起诉）
  {
    code: "APPEAL_SEAL",
    label: "申请上诉文书用章",
    gate: "SEAL_BACKFILL",
    gateLabel: COMPANION_GATE_LABEL.SEAL_BACKFILL,
    sourceType: "DEADLINE",
    applicableCategories: ["APPEAL"],
    guide: "请按所内流程单独发起用章申请；用章人完成盖章回填后凭已盖章记录关闭本待办。"
  },
  {
    code: "APPEAL_FEE",
    label: "准备并核对上诉诉讼费缴纳",
    gate: "FINANCE_PAYMENT",
    gateLabel: COMPANION_GATE_LABEL.FINANCE_PAYMENT,
    sourceType: "DEADLINE",
    applicableCategories: ["APPEAL"],
    guide: "系统不自动审批或记账；实际缴纳后由财务人员核对支出流水或缴费凭证号关闭本待办。"
  },
  {
    code: "APPEAL_RECEIPT",
    label: "核对上诉提交回执或交邮凭证",
    gate: "HANDLER_RECEIPT",
    gateLabel: COMPANION_GATE_LABEL.HANDLER_RECEIPT,
    sourceType: "DEADLINE",
    applicableCategories: ["APPEAL"],
    guide: "由经办律师核对期满前交邮凭证或法院电子回执后关闭本待办。"
  },
  // 答辩 / 异议类
  {
    code: "RESPONSE_SEAL",
    label: "申请答辩/异议文书用章",
    gate: "SEAL_BACKFILL",
    gateLabel: COMPANION_GATE_LABEL.SEAL_BACKFILL,
    sourceType: "DEADLINE",
    applicableCategories: ["RESPONSE"],
    guide: "请按需发起用章申请；用章人完成盖章回填后关闭本待办。"
  },
  {
    code: "RESPONSE_RECEIPT",
    label: "核对答辩/异议提交回执或交邮凭证",
    gate: "HANDLER_RECEIPT",
    gateLabel: COMPANION_GATE_LABEL.HANDLER_RECEIPT,
    sourceType: "DEADLINE",
    applicableCategories: ["RESPONSE"],
    guide: "由经办律师核对提交或交邮回执后关闭本待办。"
  },
  // 举证类
  {
    code: "EVIDENCE_SEAL",
    label: "申请举证材料用章",
    gate: "SEAL_BACKFILL",
    gateLabel: COMPANION_GATE_LABEL.SEAL_BACKFILL,
    sourceType: "DEADLINE",
    applicableCategories: ["EVIDENCE"],
    guide: "请按需发起用章申请；用章人完成盖章回填后关闭本待办。"
  },
  {
    code: "EVIDENCE_RECEIPT",
    label: "核对举证提交回执或交邮凭证",
    gate: "HANDLER_RECEIPT",
    gateLabel: COMPANION_GATE_LABEL.HANDLER_RECEIPT,
    sourceType: "DEADLINE",
    applicableCategories: ["EVIDENCE"],
    guide: "由经办律师核对证据签收单、电子提交回执或交邮凭证后关闭本待办。"
  },
  // 申请执行 / 执行异议 / 撤销仲裁裁决类
  {
    code: "ENFORCEMENT_SEAL",
    label: "申请执行/撤裁文书用章",
    gate: "SEAL_BACKFILL",
    gateLabel: COMPANION_GATE_LABEL.SEAL_BACKFILL,
    sourceType: "DEADLINE",
    applicableCategories: ["ENFORCEMENT", "ARBITRATION_SET_ASIDE"],
    guide: "请按需发起用章申请；用章人完成盖章回填后关闭本待办。"
  },
  {
    code: "ENFORCEMENT_RECEIPT",
    label: "核对立案受理回执或交邮凭证",
    gate: "HANDLER_RECEIPT",
    gateLabel: COMPANION_GATE_LABEL.HANDLER_RECEIPT,
    sourceType: "DEADLINE",
    applicableCategories: ["ENFORCEMENT", "ARBITRATION_SET_ASIDE"],
    guide: "由经办律师核对法院受理回执或交邮凭证后关闭本待办。"
  },
  // 续封类（沿用保全到期日 PreservationProperty.expiryDate）
  {
    code: "RENEWAL_SEAL",
    label: "申请续封文书用章",
    gate: "SEAL_BACKFILL",
    gateLabel: COMPANION_GATE_LABEL.SEAL_BACKFILL,
    sourceType: "PRESERVATION_PROPERTY",
    guide: "续封沿用保全到期日；请按需发起用章申请，用章人完成盖章回填后关闭本待办。"
  },
  {
    code: "RENEWAL_FEE",
    label: "准备并核对续封保全费/担保费付款",
    gate: "FINANCE_PAYMENT",
    gateLabel: COMPANION_GATE_LABEL.FINANCE_PAYMENT,
    sourceType: "PRESERVATION_PROPERTY",
    guide: "系统不自动审批或记账；实际付款后由财务人员核对支出记录或缴费凭证号关闭本待办。"
  },
  {
    code: "RENEWAL_RECEIPT",
    label: "核对续封申请回执及新裁定",
    gate: "HANDLER_RECEIPT",
    gateLabel: COMPANION_GATE_LABEL.HANDLER_RECEIPT,
    sourceType: "PRESERVATION_PROPERTY",
    guide: "由经办律师核对法院续封受理回执后关闭本待办，并在保全页更新续封记录。"
  }
];

export function companionItemsForDeadline(category: string): CompanionItemDef[] {
  return COMPANION_ITEMS.filter(
    (item) => item.sourceType === "DEADLINE" && item.applicableCategories?.includes(category)
  );
}

export function companionItemsForPreservation(): CompanionItemDef[] {
  return COMPANION_ITEMS.filter((item) => item.sourceType === "PRESERVATION_PROPERTY");
}

export function companionItemByCode(code: string): CompanionItemDef | undefined {
  return COMPANION_ITEMS.find((item) => item.code === code);
}

/** 临期提醒中的行政配套提示语（只提示，勾选才建待办，不自动审批记账） */
export function companionReminderHint(
  target: { kind: "DEADLINE"; category: string } | { kind: "PRESERVATION_PROPERTY" }
): string | null {
  if (target.kind === "PRESERVATION_PROPERTY") {
    return "临期配套提示：请按需准备续封用章及保全费（勾选才建待办，系统不自动审批记账）。";
  }
  switch (target.category) {
    case "APPEAL":
      return "临期配套提示：请按需准备上诉用章及诉讼费（勾选才建待办，系统不自动审批记账）。";
    case "RESPONSE":
      return "临期配套提示：请按需准备答辩/异议用章（勾选才建待办）。";
    case "EVIDENCE":
      return "临期配套提示：请按需准备举证材料用章（勾选才建待办）。";
    case "ENFORCEMENT":
    case "ARBITRATION_SET_ASIDE":
      return "临期配套提示：请按需准备申请执行/撤裁用章（勾选才建待办）。";
    default:
      return null;
  }
}

const MARKER_RE = /^\[配套待办:([A-Z_]+)\|gate=(SEAL_BACKFILL|FINANCE_PAYMENT|HANDLER_RECEIPT)\|source=(DEADLINE|PRESERVATION_PROPERTY):([^\]]+)\]/;

export type ParsedCompanionMarker = {
  previousRound?:string;
  code: CompanionItemCode;
  gate: CompanionCloseGate;
  sourceType: CompanionSourceType;
  sourceId: string;
};

export function formatCompanionDescription(input: {
  code: CompanionItemCode;
  gate: CompanionCloseGate;
  sourceType: CompanionSourceType;
  sourceId: string;
  guide: string;
}): string {
  return `[配套待办:${input.code}|gate=${input.gate}|source=${input.sourceType}:${input.sourceId}]\n${input.guide}`;
}

export function parseCompanionMarker(description: string | null | undefined): ParsedCompanionMarker | null {
  if (!description) return null;
  const m = MARKER_RE.exec(description.trim());
  if (!m) return null;
  const def = companionItemByCode(m[1]);
  if (!def || def.gate!==m[2] || def.sourceType!==m[3]) return null;
  const previousRound=description.match(/\[历史轮次:([^\]]+)\]/)?.[1];
  return {
    ...(previousRound?{previousRound}:{}),
    code: def.code,
    gate: m[2] as CompanionCloseGate,
    sourceType: m[3] as CompanionSourceType,
    sourceId: m[4]
  };
}
