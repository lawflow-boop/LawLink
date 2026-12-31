/** 仅用于查询和展示排序，不改变保存的案号或业务关联判断。 */
export function numberKey(value: string) {
  return value.normalize("NFKC").replace(/[\s()]/g, "").toLowerCase();
}

export function matchingNumber(numbers: string[], query: string) {
  const key = numberKey(query);
  if (!key) return undefined;
  return numbers.find(n => numberKey(n) === key) ?? numbers.find(n => numberKey(n).includes(key));
}
