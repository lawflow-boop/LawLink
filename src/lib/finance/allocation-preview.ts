// 客户端只预览本次输入。真实核销仍由 allocateLedgerTx 在事务内校验。
type Target = { id: string; remaining: string };
export function allocationPreview(available: number, targets: Target[], amounts: Record<string, string>) {
  const cents = Math.round(available * 100);
  let selected = 0, used = 0;
  for (const target of targets) {
    const raw = amounts[target.id] ?? "";
    if (!raw.trim()) continue;
    if (!/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(raw) || Number(raw) <= 0) {
      return { error: "金额须大于零，最多两位小数", invalidId: target.id };
    }
    const n = Math.round(Number(raw) * 100);
    if (n > Math.round(Number(target.remaining) * 100)) {
      return { error: "分配金额超过该项剩余金额", invalidId: target.id };
    }
    if (++selected > 100) return { error: "一次最多分配 100 项，请分批处理", invalidId: target.id };
    used += n;
    if (used > cents) return { error: "合计超过本次可用余额", invalidId: target.id };
  }
  return { selected, used: used / 100, remaining: (cents - used) / 100 };
}
