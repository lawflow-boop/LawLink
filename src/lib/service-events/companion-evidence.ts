import type { CompanionItemCode } from "./companion-checklist";

export function wrongPurpose(code: CompanionItemCode, title: string) {
  if (code.endsWith("_FEE")) return /交通费|差旅费|住宿费|餐费|打车费|律师费|办公费/.test(title);
  if (code.endsWith("_SEAL")) {
    if (/委托代理合同|代理合同|顾问合同|聘用合同|财务专用章/.test(title)) return true;
    const purposes = {
      APPEAL: /上诉状/,
      RESPONSE: /答辩状/,
      EVIDENCE: /举证清单/,
      ENFORCEMENT: /执行申请书/,
      RENEWAL: /续封申请/,
    };
    return Object.entries(purposes).some(([prefix, re]) => !code.startsWith(prefix + "_") && re.test(title));
  }
  return false;
}
export function unsuitableReceipt(doc: { category: string; name: string; isLatest: boolean; status: string }) {
  return (
    !doc.isLatest ||
    doc.status === "REJECTED" ||
    ["CONTRACT", "PLEADING"].includes(doc.category) ||
    /草稿|待盖章|未签|作废|空白模板/.test(doc.name)
  );
}
