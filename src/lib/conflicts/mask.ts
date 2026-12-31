/**
 * 证件号脱敏展示（2026-12-24）：冲突放行复核人核验「是否同一主体」时，
 * 队列只展示双方证件号的前 4 后 4——足以看出不同，不足以还原完整号码。
 * 脱敏后相同或一方未登记的，不能据此认定非同一主体，须核对原件。
 */

/** 前 4 后 4，中间固定 8 个星号；号码不足 9 位时只保留首 2 位。空值返回 null。 */
export function maskIdNumber(value: string | null | undefined): string | null {
  const v = (value ?? "").trim();
  if (!v) return null;
  if (v.length <= 8) return `${v.slice(0, 2)}********`;
  return `${v.slice(0, 4)}********${v.slice(-4)}`;
}
