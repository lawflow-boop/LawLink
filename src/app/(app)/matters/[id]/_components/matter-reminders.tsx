import { ListChecks, MessagesSquare } from "lucide-react";
import type { MatterNode } from "@/lib/matters/nodes";
import type { FollowupItem } from "@/lib/matters/followups";
import { formatDate, formatDateTime } from "@/lib/utils";

export function MatterReminders({ nodes, followups, onWork, onLog }: {
  nodes: MatterNode[];
  followups: FollowupItem[];
  onWork: () => void;
  onLog: (item?: FollowupItem) => void;
}) {
  function goTo(node?: MatterNode, item?: FollowupItem) {
    if (node) onWork();
    else onLog(item);
    requestAnimationFrame(() => {
      const target = node ? "procedure-" + node.key : item ? "followup-" + item.key : "matter-followups";
      const element = document.getElementById(target);
      element?.focus({ preventScroll: true });
      element?.scrollIntoView?.({ block: node || item ? "center" : "start" });
    });
  }
  const dated = nodes.filter((node): node is MatterNode & { at: Date } => node.at !== null);
  const conversations = followups.filter(row => row.kind === "talk" || row.kind === "court");
  return (
    <>
      <section className="card" aria-label="近期重要时限">
        <div className="rail-sec-head">
          <ListChecks aria-hidden />近期重要时限
          <button type="button" className="link" onClick={() => {
            onWork();
            requestAnimationFrame(() => document.getElementById("matter-view")?.scrollIntoView?.({ block: "start" }));
          }}>查看全部</button>
        </div>
        {dated.length === 0 && <div className="panel-body t-xs t-mute">暂无已定日期的时限</div>}
        {dated.slice(0, 3).map(node => {
          const days = node.days;
          const review = node.kind === "hearing" && node.reviewWorkId;
          const overdue = !review && days !== null && days < 0;
          const pending = node.kind === "deadline" && node.pendingConfirm;
          return (
            <button type="button" key={node.key} className="dos-glance-row" onClick={() => goTo(node)}>
              <span className={overdue ? "w red" : days !== null && days <= 3 ? "w amber" : "w"}>
                {review ? "庭后待核" : overdue ? "逾期 " + -days + " 天" : days === 0 ? "今天" : formatDate(node.at)}
              </span>
              <span className="t">
                {pending && "待核 · "}{node.title}
                <span className="m block">{[node.procedureLabel, node.kind === "hearing" ? formatDateTime(node.at) : overdue ? formatDate(node.at) : null].filter(Boolean).join(" · ")}</span>
              </span>
            </button>
          );
        })}
      </section>
      <section className="card" aria-label="最近沟通">
        <div className="rail-sec-head">
          <MessagesSquare aria-hidden />最近沟通
          <button type="button" className="link" onClick={() => goTo()}>查看记录</button>
        </div>
        {!conversations.length && <div className="panel-body t-xs t-mute">暂无沟通记录</div>}
        {conversations.slice(0, 3).map(item => (
          <button type="button" key={item.key} className="dos-glance-row col" onClick={() => goTo(undefined, item)}>
            <span className="t">{item.title}</span>
            {item.body && <span className="b">{item.body}</span>}
            <span className="m">{formatDateTime(item.at)} · {item.meta}</span>
          </button>
        ))}
      </section>
    </>
  );
}
