/**
 * 法院来件事项建议的程序归属（2026-12-23 回归修复 P2-8）。
 *
 * 多程序案件确认开庭/期限时不再默认取排序第一的代理程序：按文书案号匹配，
 * 唯一命中用命中程序；无案号且仅一程序时可回退；其余（零命中多程序、
 * 多命中）为歧义，由律师显式指定。纯函数，服务端确认与收件箱 UI 共用同一口径。
 * 案号比对规则与 analysis.ts 字段修正建议一致（归一后完整相等）。
 */

/** 案号归一：全角→半角、去空白、ASCII 小写（括号统一为半角后比对） */
export function normalizeCaseNumber(raw: string): string {
  return raw
    .replace(/[！-～]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/　/g, "")
    .replace(/\s+/g, "")
    .toLowerCase();
}

export type ProcedureCaseRef = { id: string; caseNumber: string | null };

/** 返回案号命中的程序（可能 0/1/多个）；调用方按数量决定唯一采用或交律师指定。 */
export function matchProceduresByCaseNumber<T extends ProcedureCaseRef>(
  procedures: readonly T[],
  caseNumbers: readonly string[]
): T[] {
  const docs = caseNumbers.map(normalizeCaseNumber).filter(Boolean);
  if (!docs.length) return [];
  return procedures.filter((p) => {
    if (!p.caseNumber) return false;
    const cn = normalizeCaseNumber(p.caseNumber);
    if (!cn) return false;
    return docs.some((x) => cn === x);
  });
}
export function uniqueNoticeMatter<T extends {matterId:string}>(rows:T[]) {
  if(!rows.length || new Set(rows.map(row=>row.matterId)).size!==1) return null;
  return rows[0];
}
export function canInferProcedure(procs:readonly ProcedureCaseRef[],numbers:readonly string[]){
  return procs.length===1 && (!numbers.some(n=>n.trim()) || !procs[0].caseNumber);
}
