/** 待处理项与收件人办结说明共用同一口径。 */
export function dispositionReasons(sms: {
  smsType: string;
  needsManualAction: boolean;
  processingState: string;
  generatedHearingId: string | null;
  generatedDeadlineId: string | null;
  inboundFiles: readonly { state: string }[];
  suggestions: readonly { status: string; kind: string }[];
}) {
  const reasons: string[] = [];
  if (sms.needsManualAction || ["NEEDS_MANUAL_FETCH", "PARTIAL"].includes(sms.processingState)) reasons.push("需人工核对取件");
  if (sms.inboundFiles.some(f => f.state === "PENDING_REVIEW")) reasons.push("有文件待确认");
  if (sms.suggestions.some(s => s.status === "PENDING" && s.kind !== "DOC_TYPE")) reasons.push("有建议待处理");
  if (sms.smsType === "HEARING_NOTICE" && !sms.generatedHearingId) reasons.push("未关联开庭记录");
  if (["FEE_NOTICE","EVIDENCE_SUBMIT","SERVICE_NOTICE","JUDGMENT_NOTICE"].includes(sms.smsType) && !sms.generatedDeadlineId)
    reasons.push("请核对送达和期限去向");
  return reasons;
}
