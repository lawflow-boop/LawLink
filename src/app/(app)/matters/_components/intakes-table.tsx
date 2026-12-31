"use client";

import type { IntakeStatus, ConflictSeverity } from "@prisma/client";
import { SealMark } from "@/components/patterns/moan";
import { matterCategoryTone } from "@/lib/ui/moan-tones";
import { matterCategoryLabel, matterCategoryShort, intakeStatusLabel } from "@/lib/enums";
import { formatDate } from "@/lib/utils";

export type IntakeRow = {
  id: string;
  title: string;
  category: keyof typeof matterCategoryLabel;
  status: IntakeStatus;
  receivedAt: Date;
  client: { id: string; name: string } | null;
  cause: { id: string; name: string } | null;
  conflictChecks: { id: string; conclusion: string; hits: { severity: ConflictSeverity }[] }[];
  parties: { name: string }[];
  matter: { id: string; internalCode: string } | null;
  claimAmount?: number | null;
  ownerName?: string | null;
};

/**
 * v0.17: 待审批 / 待补正 收案列表 — 复用 MattersTable 的 CaseListCard 保证视觉一致
 */
export function IntakesTable({
  items,
  kind = "intake"
}: {
  items: IntakeRow[];
  kind?: "intake" | "revision";
}) {
  if (items.length === 0) {
    return (
      <div className="empty">
        <div className="mo-empty-title">
          {kind === "revision" ? "暂无待补正收案" : "暂无待审批收案"}
        </div>
        <div className="mo-empty-desc">
          {kind === "revision"
            ? "在 待审批 中拒绝的收案，可补正材料后重新提交，会出现在这里"
            : (
              <>
                点击右上角 <span className="text-foreground/80">新建收案</span> 开始
              </>
            )}
        </div>
      </div>
    );
  }

  return (
    <div className="mo-scroll-x">
      <table data-stack="" className="mo-table" style={{ minWidth: 900 }}>
        <thead>
          <tr>
            <th style={{ width: "30%", paddingLeft: 20 }}>收案 / 当事人</th>
            <th style={{ width: "12%" }}>类别</th>
            <th style={{ width: "13%" }}>委托方</th>
            <th style={{ width: "11%" }}>收案时间</th>
            <th style={{ width: "12%" }} className="num">标的额</th>
            <th style={{ width: "22%" }}>冲突核查</th>
            <th style={{ width: "10%" }}>状态</th>
          </tr>
        </thead>
        <tbody>
          {items.map((it) => {
            const statusLabel = kind === "revision" ? "待补正" : intakeStatusLabel[it.status] ?? it.status;
            const hitSeverities = it.conflictChecks.flatMap((c) => c.hits.map((h) => h.severity));
            const hasBlocking = hitSeverities.includes("BLOCKING");
            const pendingConclusion = it.conflictChecks.some((c) => c.conclusion === "PENDING");
            return (
              <tr key={it.id} className="is-link" onClick={() => { window.location.href = `/intakes/${it.id}`; }}>
                <td data-label="收案 / 当事人" style={{ paddingLeft: 20 }}>
                  <a href={`/intakes/${it.id}`} className="oa-case-lead no-underline" onClick={(e) => e.stopPropagation()}>
                    <SealMark
                      glyph={matterCategoryShort[it.category as keyof typeof matterCategoryShort] ?? "案"}
                      tone={matterCategoryTone(it.category)}
                      dot={hasBlocking}
                      title={matterCategoryLabel[it.category]}
                    />
                    <span className="oa-case-body block">
                      <span className="block truncate text-[13px] font-semibold leading-5 text-foreground">{it.title}</span>
                      {it.parties.length > 0 ? (
                        <span className="mt-0.5 block truncate text-[11px] leading-4 text-muted-foreground">
                          当事人：{it.parties.map((p) => p.name).join("、")}
                        </span>
                      ) : null}
                      {it.matter ? (
                        <span className="mt-0.5 block font-mono text-[11px] leading-4 text-muted-foreground/70 tabular">
                          已转案件 {it.matter.internalCode}
                        </span>
                      ) : null}
                    </span>
                  </a>
                </td>
                <td data-label="类别" className="text-[12.5px] text-[var(--t-secondary)]">
                  {matterCategoryLabel[it.category as keyof typeof matterCategoryLabel] ?? it.category}
                </td>
                <td data-label="委托方" className="max-w-[9rem] truncate">
                  {it.client?.name ?? it.parties[0]?.name ?? "—"}
                </td>
                <td data-label="收案时间" className="font-mono text-[12px] text-[var(--t-secondary)]">
                  {formatDate(new Date(it.receivedAt))}
                </td>
                <td data-label="标的额" className="num font-mono">
                  {it.claimAmount != null ? it.claimAmount.toLocaleString("zh-CN", { maximumFractionDigits: 0 }) : "—"}
                </td>
                <td data-label="冲突核查">
                  {it.conflictChecks.length === 0 ? (
                    <span className="text-[12px] text-muted-foreground/55">未发起</span>
                  ) : (
                    <span className="flex flex-wrap items-center gap-1.5">
                      {hasBlocking ? (
                        <span className="badge b-outline-red">冲突 BLOCKING</span>
                      ) : hitSeverities.length > 0 ? (
                        <span className="badge b-amber">命中 {hitSeverities.length}</span>
                      ) : (
                        <span className="badge b-white">未命中</span>
                      )}
                      {pendingConclusion ? (
                        <span className="badge b-amber"><span className="bdot" />结论待出</span>
                      ) : (
                        <span className="badge b-green"><span className="bdot" />已出结论</span>
                      )}
                    </span>
                  )}
                </td>
                <td data-label="状态">
                  <span className={`badge ${hasBlocking ? "b-red" : "b-amber"}`}>
                    <span className="bdot" />
                    {statusLabel}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
