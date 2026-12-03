export function PoolRulePreview({
  counts,
}: {
  counts: {
    OWNED: number;
    WARNING: number;
    POOL: number;
    PROTECTED: number;
    SCHEDULED: number;
    EXCLUDED: number;
  };
}) {
  const items = [
    { label: "正常跟进", value: counts.OWNED, tone: "var(--t-secondary)" },
    { label: "预警", value: counts.WARNING, tone: "var(--amber)" },
    { label: "将入公海", value: counts.POOL, tone: "var(--red)" },
    { label: "保护中", value: counts.PROTECTED, tone: "var(--teal)" },
    { label: "已排期", value: counts.SCHEDULED, tone: "var(--blue)" },
    { label: "已转案/排除", value: counts.EXCLUDED, tone: "var(--t-muted)" },
  ];
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      {items.map((item) => (
        <div
          key={item.label}
          className="rounded-[10px] border border-[var(--bd-default)] bg-card p-3"
        >
          <div className="text-xs text-[var(--t-muted)]">
            {item.label} {item.value} 户
          </div>
          <div
            className="mt-1 text-xl font-semibold"
            style={{ color: item.tone }}
          >
            {item.value}
          </div>
        </div>
      ))}
    </div>
  );
}
