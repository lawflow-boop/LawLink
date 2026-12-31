import type { SourceProgress } from "@/server/events/source-progress";
import { shDayKey } from "@/lib/ui/sh-time";

export function SourceProgressLine({progress}:{progress?:SourceProgress}) {
  if (!progress || (!progress.registered && !progress.deadlines.length)) return null;
  const today = shDayKey(new Date());
  return <div className="my-2 space-y-1 break-words text-xs">
    {progress.registered > 0 && <p>送达登记 {progress.registered} 条 · 关联期限 {progress.deadlines.length} 条
      {progress.review && <strong className="text-destructive"> · 请复核送达事实</strong>}
    </p>}
    {progress.deadlines.map((d,i)=>{
      const open = !["已取消","已办结"].includes(d.status);
      const overdue = open && d.due < today;
      return <p key={i}>
        <span className={overdue ? "font-semibold text-destructive" : "font-medium"}>
          {d.due} {overdue ? "已逾期 · " : open && d.due === today ? "今日届满 · " : ""}{d.status}
        </span> · {d.title} · {d.owner}
      </p>;
    })}
  </div>;
}
