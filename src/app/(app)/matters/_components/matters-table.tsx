"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { FolderOpen } from "lucide-react";
import { InitialAvatar, SealMark } from "@/components/patterns/moan";
import { avatarTone, deadlineRisk, matterCategoryTone } from "@/lib/ui/moan-tones";
import type { DeadlineCategory, LitigationStanding, MatterCategory, MatterStatus } from "@prisma/client";
import type { matterListSummary } from "@/server/matters/summary";
import {
  matterCategoryColor,
  matterCategoryLabel,
  matterCategoryShort,
  matterStatusLabel,
  litigationStandingLabel,
  procedureTypeLabel as PROC_TYPE_LABEL
} from "@/lib/enums";
import { formatCurrency, cn, formatDate as fmtDate } from "@/lib/utils";
import { matterHref } from "@/lib/matters/route";
import { shDayKey, shDaysFromToday, shTime } from "@/lib/ui/sh-time";

/**
 * 详情层增强字段（仅当当前用户对该案件具备详情可见权时由服务端注入；
 * 仅具概要可见权的行 `detail` 恒为 null，绝不越界下发标的额、阶段或期限）。
 */
export type MatterRowDetail = {
  category: MatterCategory;
  ourStanding: LitigationStanding | null;
  claimAmount: number | null;
  archiving: boolean;
  procedures: {
    id: string;
    type: string;
    customLabel?: string | null;
    caseNumber: string | null;
    status: string;
    deadlines: { id: string; title: string; dueAt: Date | string; category?: DeadlineCategory | string }[];
  }[];
};

export type MatterRow = ReturnType<typeof matterListSummary> & {
  matchedCaseNumber?: string;
  detail?: MatterRowDetail | null;
};

/** 兼容经典列表视图的完整行类型 */
export type ClassicMatterRow = {
  id: string;
  internalCode: string;
  title: string;
  category: MatterCategory;
  status: MatterStatus;
  intakeDate: Date | null;
  archivedAt: Date | null;
  latestHearingAt: Date | null;
  firmCaseNo: string | null;
  claimAmount: number | null;
  primaryClient: { id: string; name: string } | null;
  owner: { id: string; name: string } | null;
  cause: { id: string; name: string } | null;
  procedures: { id: string; type: string; caseNumber: string | null; status: string }[];
  archiveRecords?: { id: string }[];
  _count: { procedures: number };
};

type MetaColumn = "hearing" | "firmCaseNo";

// 墨案 03 效果图列结构：案件/案由 · 委托方 · 案号 · 程序 · 主办 · 标的 · 开庭时间 · 状态
const MATTER_ROW_GRID =
  "grid gap-x-3 gap-y-2 lg:grid-cols-[minmax(15rem,1.45fr)_9rem_minmax(9rem,1fr)_6.5rem_6rem_6rem_8rem_5.5rem] lg:items-center";
const MATTER_ROW_GRID_WITH_INTAKE =
  "grid gap-x-3 gap-y-2 lg:grid-cols-[8.5rem_minmax(16rem,1.1fr)_minmax(9rem,0.8fr)_minmax(13rem,1.2fr)_6.5rem_5.5rem] lg:items-center";
const MATTER_ROW_GRID_WITH_ARCHIVE =
  "grid gap-x-3 gap-y-2 lg:grid-cols-[8.5rem_minmax(16rem,1.1fr)_minmax(9rem,0.8fr)_minmax(13rem,1.2fr)_8.5rem_5.5rem] lg:items-center";

export function CaseListHeader({
  metaColumn = "hearing",
  showIntakeDateColumn = false,
  showArchiveDateColumn = false
}: {
  metaColumn?: MetaColumn;
  detailColumnLabel?: string;
  showIntakeDateColumn?: boolean;
  showArchiveDateColumn?: boolean;
}) {
  const metaHeader = <div>{metaColumn === "firmCaseNo" ? "所内案号" : "开庭时间"}</div>;

  return (
    <div
      className={cn(
        showArchiveDateColumn
          ? MATTER_ROW_GRID_WITH_ARCHIVE
          : showIntakeDateColumn
            ? MATTER_ROW_GRID_WITH_INTAKE
            : MATTER_ROW_GRID,
        "hidden border-b border-border bg-[#FAFBFA] px-5 py-2.5 text-[10.5px] font-semibold tracking-[0.05em] text-[#98A3AD] lg:grid"
      )}
    >
      {showArchiveDateColumn ? (
        <>
          <div>归档时间</div>
          <div>案件 / 案由</div>
          <div>委托方</div>
          <div>案号</div>
          {metaHeader}
        </>
      ) : showIntakeDateColumn ? (
        <>
          <div>收案时间</div>
          <div>案件 / 案由</div>
          <div>委托方</div>
          <div>案由</div>
          <div>标的</div>
        </>
      ) : (
        <>
          <div>案件 / 案由</div>
          <div>委托方</div>
          <div>案号</div>
          <div>程序</div>
          <div>主办</div>
          <div>标的</div>
          {metaHeader}
        </>
      )}
      <div>状态</div>
    </div>
  );
}

export function MattersTable({
  items,
  metaColumn = "hearing",
  showIntakeDateColumn = false,
  showArchiveDateColumn = false
}: {
  items: ClassicMatterRow[];
  metaColumn?: MetaColumn;
  showIntakeDateColumn?: boolean;
  showArchiveDateColumn?: boolean;
}) {
  if (items.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-md border border-border bg-card py-20 text-center">
        <div className="text-base text-muted-foreground">没有匹配的案件</div>
        <div className="text-xs text-muted-foreground/70">
          点击右上角 <span className="text-foreground/80">新建收案</span> 开始
        </div>
      </div>
    );
  }

  return (
    <div className="ll-surface overflow-hidden">
      <CaseListHeader
        metaColumn={metaColumn}
        showIntakeDateColumn={showIntakeDateColumn}
        showArchiveDateColumn={showArchiveDateColumn}
      />
      <ul>
        {items.map((m) => (
          <CaseListCard
            key={m.id}
            href={matterHref(m)}
            title={m.title}
            accent={matterCategoryColor[m.category]}
            status={{
              label:
                (m.archiveRecords?.length ?? 0) > 0
                  ? "归档中"
                  : matterStatusLabel[m.status],
              dot:
                (m.archiveRecords?.length ?? 0) > 0
                  ? MATTER_STATUS_DOT.ARCHIVED
                  : MATTER_STATUS_DOT[m.status]
            }}
            categoryShort={matterCategoryShort[m.category]}
            intakeDate={m.intakeDate}
            archivedAt={m.archivedAt}
            latestHearingAt={m.latestHearingAt}
            firmCaseNo={m.firmCaseNo}
            showTitleMeta={false}
            causeName={m.cause?.name ?? null}
            clientName={m.primaryClient?.name ?? null}
            ownerName={m.owner?.name ?? null}
            detailColumnLabel="案号"
            procedureLabel={m.procedures[0]?.caseNumber ?? null}
            procedureFallback="暂无案号"
            proceduresCount={m._count.procedures}
            claimAmount={m.claimAmount}
            metaColumn={metaColumn}
            showIntakeDateColumn={showIntakeDateColumn}
            showArchiveDateColumn={showArchiveDateColumn}
            inTable
          />
        ))}
      </ul>
    </div>
  );
}

const MATTER_STATUS_DOT: Record<MatterStatus, string> = {
  PENDING_ACCEPTANCE: "#96650B",
  IN_PROGRESS: "#1E56C8",
  ON_HOLD: "#98A3AD",
  CLOSED: "#1A7F45",
  ARCHIVED: "#8A6B3E"
};

export function CaseListCard({
  href,
  title,
  accent,
  status,
  categoryShort,
  intakeDate,
  archivedAt = null,
  latestHearingAt = null,
  firmCaseNo = null,
  showTitleMeta = true,
  showTitleFirmCaseNo = true,
  causeName = null,
  clientName = null,
  ownerName = null,
  detailColumnLabel = "案号",
  procedureLabel = null,
  procedureFallback = "暂无案号",
  procedureValueClassName,
  showProcedureDots = true,
  proceduresCount = 0,
  claimAmount,
  metaColumn = "hearing",
  showIntakeDateColumn = false,
  showArchiveDateColumn = false,
  inTable = false
}: {
  href: string;
  title: string;
  accent: string;
  status: { label: string; dot: string };
  categoryShort: string;
  intakeDate: Date | null;
  archivedAt?: Date | null;
  latestHearingAt?: Date | null;
  firmCaseNo?: string | null;
  showTitleMeta?: boolean;
  showTitleFirmCaseNo?: boolean;
  causeName?: string | null;
  clientName?: string | null;
  ownerName?: string | null;
  detailColumnLabel?: string;
  procedureLabel?: string | null;
  procedureFallback?: string;
  procedureValueClassName?: string;
  showProcedureDots?: boolean;
  proceduresCount?: number;
  claimAmount: number | null;
  metaColumn?: MetaColumn;
  showIntakeDateColumn?: boolean;
  showArchiveDateColumn?: boolean;
  inTable?: boolean;
}) {
  const hasLeadingDateColumn = showIntakeDateColumn || showArchiveDateColumn;
  const metaCell = showIntakeDateColumn ? null : (
    <DataCell label={metaColumn === "firmCaseNo" ? "所内案号" : "开庭时间"}>
      {metaColumn === "firmCaseNo" ? (
        <span className="font-mono tabular-nums text-foreground/75">
          {firmCaseNo || "—"}
        </span>
      ) : (
        <span
          className={cn(
            "font-mono tabular-nums",
            latestHearingAt ? "text-primary" : "text-muted-foreground/55"
          )}
        >
          {formatDateTime(latestHearingAt)}
        </span>
      )}
    </DataCell>
  );



  return (
    <li
      className={cn(inTable ? "border-t border-border first:border-t-0" : "card")}
    >
      <Link
        href={href}
        className={cn(
          "group block transition-colors",
          inTable ? "px-5 py-3 hover:bg-muted" : "rounded-lg px-4 py-3 hover:bg-muted"
        )}
      >
        <div
          className={
            showArchiveDateColumn
              ? MATTER_ROW_GRID_WITH_ARCHIVE
              : showIntakeDateColumn
                ? MATTER_ROW_GRID_WITH_INTAKE
                : MATTER_ROW_GRID
          }
        >
          {hasLeadingDateColumn ? (
            <DataCell label={showArchiveDateColumn ? "归档时间" : "收案时间"}>
              <span className="font-mono tabular-nums text-foreground/75">
                {formatDate(showArchiveDateColumn ? archivedAt : intakeDate)}
              </span>
            </DataCell>
          ) : null}

          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-start gap-2">
              <span
                aria-hidden
                className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-sm border px-1 text-[10.5px] font-medium leading-none"
                style={{
                  background: `${accent}14`,
                  borderColor: `${accent}66`,
                  color: accent
                }}
              >
                {categoryShort}
              </span>
              <div className="min-w-0">
                <span className="block min-w-0 truncate text-[13px] font-semibold leading-5 text-foreground">
                  {title || "（未命名）"}
                </span>
                {causeName ? (
                  <span className="mt-0.5 block truncate text-[11px] leading-4 text-muted-foreground">
                    {causeName}
                  </span>
                ) : null}
                {showTitleMeta ? (
                  <span className="mt-0.5 block font-mono text-[11px] text-muted-foreground tabular">
                    {showTitleFirmCaseNo && firmCaseNo ? firmCaseNo : formatDate(intakeDate)}
                  </span>
                ) : null}
              </div>
            </div>
          </div>

          {hasLeadingDateColumn ? (
            <>
              <DataCell label="客户">
                <OwnerCell name={clientName} fallback="未关联客户" />
              </DataCell>
              <DataCell label={detailColumnLabel}>
                <span
                  className={cn(
                    "block truncate text-[12px] text-muted-foreground",
                    procedureValueClassName ?? "font-mono tabular-nums"
                  )}
                >
                  {procedureLabel ?? procedureFallback}
                </span>
              </DataCell>
              {showArchiveDateColumn ? metaCell : null}
              {showArchiveDateColumn ? null : (
                <DataCell label="标的">
                  <span className="font-mono text-[12px] tabular-nums text-foreground/75">
                    {claimAmount != null ? formatCurrency(claimAmount, { compact: true }) : "—"}
                  </span>
                </DataCell>
              )}
            </>
          ) : (
            <>
              <DataCell label="委托方">
                <OwnerCell name={clientName} fallback="未关联客户" />
              </DataCell>

              <DataCell label={detailColumnLabel}>
                <span
                  className={cn(
                    "block truncate text-[12px] text-muted-foreground",
                    procedureValueClassName ?? "font-mono tabular-nums"
                  )}
                >
                  {procedureLabel ?? procedureFallback}
                </span>
              </DataCell>

              <DataCell label="程序">
                <span className="flex min-w-0 items-center gap-1.5">
                  {showProcedureDots ? <span className="ll-dot bg-primary" /> : null}
                  {showProcedureDots && proceduresCount > 1 ? <span className="ll-dot bg-primary/40" /> : null}
                  <span className="truncate text-[12px] text-muted-foreground">
                    {proceduresCount > 0 ? `${proceduresCount} 个程序` : "—"}
                  </span>
                </span>
              </DataCell>

              <DataCell label="主办">
                <OwnerCell name={ownerName} fallback="—" plain />
              </DataCell>

              <DataCell label="标的">
                <span className="block font-mono text-[12px] tabular-nums text-foreground/75">
                  {claimAmount != null ? formatCurrency(claimAmount, { compact: true }) : "—"}
                </span>
              </DataCell>

              {metaCell}
            </>
          )}

          <DataCell label="状态">
            <StatusChip label={status.label} dot={status.dot} />
          </DataCell>
        </div>
      </Link>
    </li>
  );
}

function OwnerCell({ name, fallback, plain = false }: { name: string | null; fallback: string; plain?: boolean }) {
  const label = name ?? fallback;
  if (plain && !name) return <span className="text-[12px] text-muted-foreground/55">{fallback}</span>;
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {!plain ? (
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent text-[10px] font-semibold text-primary">
          {label.charAt(0)}
        </span>
      ) : null}
      <span className="truncate text-[12.5px] text-muted-foreground">{label}</span>
    </span>
  );
}

function DataCell({
  label,
  className,
  children
}: {
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("flex min-w-0 items-center gap-1 text-[12px] text-muted-foreground lg:block", className)}>
      <span className="shrink-0 text-[11px] text-muted-foreground/60 lg:hidden">
        {label}：
      </span>
      {children}
    </div>
  );
}

function formatDate(value: Date | null) {
  if (!value) return "—";
  return fmtDate(new Date(value));
}

function formatDateTime(value: Date | null) {
  if (!value) return "暂无开庭";
  return `${shDayKey(value)} ${shTime(value)}`;
}

function StatusChip({ label, dot }: { label: string; dot: string }) {
  return (
    <span
      className="inline-flex h-5 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 text-[10.5px]"
      style={{
        background: `${dot}12`,
        borderColor: `${dot}55`,
        color: dot
      }}
    >
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: dot }} />
      {label}
    </span>
  );
}

/* ============ 墨案 03 效果图：列表 DOM 原版还原 + 两层可见性适配（真 table + 案卷脊 + 阶段进度 + 期限阶梯） ============ */
const MOCKUP_STATUS_BADGE: Record<MatterStatus, string> = {
  PENDING_ACCEPTANCE: "b-amber",
  IN_PROGRESS: "b-blue",
  ON_HOLD: "b-slate",
  CLOSED: "b-green",
  ARCHIVED: "b-bronze"
};

export type MatterColumn = "client" | "caseNo" | "stage" | "owner" | "amount" | "deadline" | "status";
export const MATTER_COLUMNS: { key: MatterColumn; label: string }[] = [
  { key: "client", label: "客户 / 对方" },
  { key: "caseNo", label: "所案号 / 收案日" },
  { key: "stage", label: "法院案号 / 程序" },
  { key: "owner", label: "经办 / 团队" },
  { key: "amount", label: "标的额" },
  { key: "deadline", label: "最近期限" },
  { key: "status", label: "状态" }
];

const DEADLINE_SHORT: Record<string, string> = {
  LIMITATION: "时效",
  EVIDENCE: "举证",
  APPEAL: "上诉",
  PERFORMANCE: "履行",
  RESPONSE: "答辩",
  ENFORCEMENT: "执行",
  ARBITRATION_SET_ASIDE: "撤裁",
  PRESERVATION: "保全",
  CUSTOM: "期限"
};

/** 案件台账：所案号与法院案号分列，按权限显示程序与最近期限 */
export function MockupMattersTable({ items, columns }: { items: MatterRow[]; columns?: MatterColumn[] }) {
  const router = useRouter();
  const activeCols = columns ?? MATTER_COLUMNS.map((c) => c.key);
  const show = (c: MatterColumn) => activeCols.includes(c);
  if (items.length === 0) {
    return (
      <div className="empty">
        <div className="empty-ic">
          <FolderOpen />
        </div>
        <div className="mo-empty-title">没有匹配的案件</div>
        <div className="mo-empty-desc">调整筛选条件，或点击右上角「新建收案」开始。</div>
      </div>
    );
  }
  return (
    <div className="mo-scroll-x">
      <table data-stack="" className="mo-table oa-matters">
        <thead>
          <tr>
            <th scope="col">案件 / 案由</th>
            {show("caseNo") && <th scope="col">所案号 / 收案日</th>}
            {show("stage") && <th scope="col">法院案号 / 程序</th>}
            {show("client") && <th scope="col">客户 / 对方</th>}
            {show("owner") && <th scope="col">经办 / 团队</th>}
            {show("amount") && <th scope="col" className="num">标的额</th>}
            {show("deadline") && <th scope="col">最近期限</th>}
            {show("status") && <th scope="col">状态</th>}
          </tr>
        </thead>
        <tbody>
          {items.map((m) => (
            <MockupMatterRow key={m.id} m={m} show={show} onOpen={() => router.push(matterHref(m))} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MockupMatterRow({ m, show, onOpen }: { m: MatterRow; show: (c: MatterColumn) => boolean; onOpen: () => void }) {
  const detail = m.detail ?? null;
  const hasDetail = detail !== null;
  const proc = detail?.procedures.find(p => p.status === "IN_PROGRESS") ?? detail?.procedures[0] ?? null;
  const nearest = (detail?.procedures ?? [])
    .flatMap((p) => p.deadlines ?? [])
    .sort((a, b) => new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime())[0] ?? null;
  const days = nearest ? shDaysFromToday(nearest.dueAt) : null;
  const risk = deadlineRisk(days);
  const overdue = days !== null && days < 0;

  const procLabel = proc
    ? (proc.customLabel ?? PROC_TYPE_LABEL[proc.type as keyof typeof PROC_TYPE_LABEL] ?? proc.type)
    : null;
  const standingText = detail?.ourStanding
    ? litigationStandingLabel[detail.ourStanding as keyof typeof litigationStandingLabel]
    : null;
  const shortCat = nearest ? DEADLINE_SHORT[String(nearest.category ?? "CUSTOM")] ?? "期限" : "";

  const leadLawyer = m.lawyers[0] ?? null;
  const coLawyers = m.lawyers.slice(1);
  const clientText = m.clients.join("、");
  const opponentText = m.opponents.join("、");
  const courtCaseNo = m.matchedCaseNumber ?? proc?.caseNumber ?? m.caseNumbers[0] ?? null;

  return (
    <tr className="is-link" onClick={onOpen}>
      <td>
        <Link href={matterHref(m)} className="oa-case-lead no-underline" onClick={e => e.stopPropagation()}>
          <SealMark
            glyph={detail ? matterCategoryShort[detail.category] : "卷"}
            tone={matterCategoryTone(detail?.category)}
            dot={overdue}
            title={detail ? matterCategoryLabel[detail.category] : "概要只读"}
          />
          <span className="oa-case-body block">
            <span className="matter-name">{m.title || "（未命名）"}</span>
            <small>{[m.cause || (detail ? matterCategoryLabel[detail.category] : null), standingText].filter(Boolean).join(" · ") || "—"}</small>
            {m.missingFields.length > 0 && <small title={m.missingFields.join("、")}>待补录 · {m.missingFields.length} 项</small>}
            {!show("stage") && m.matchedCaseNumber && <small>命中 {m.matchedCaseNumber}</small>}
            {!show("deadline") && overdue && nearest && <small className="t-red">逾期 {Math.abs(days)} 天 · {nearest.title}</small>}
          </span>
        </Link>
      </td>
      {show("caseNo") && <td data-label="所案号 / 收案日">
        <div title={m.internalCode}>{m.missingFields.includes("所案号") && "内部编号 "}{m.firmCaseNo || m.internalCode}</div>
        <small>{m.intakeDate || "收案日未登记"}</small>
        {m.firmCaseNo && m.internalCode !== m.firmCaseNo && <small>{m.internalCode}</small>}
      </td>}
      {show("stage") && <td data-label="法院案号 / 程序">
        <div title={m.caseNumbers.join("、")}>
          {m.matchedCaseNumber && <span className="t-teal">命中 </span>}
          {courtCaseNo || "案号未登记"}
        </div>
        {hasDetail ? <small>{procLabel ? "当前 · " + procLabel : "暂无程序"}</small> :
          <small title="仅展示概要，详情需另行授权">{m.status === "ARCHIVED" ? "概要 · 可借阅" : "概要只读"}</small>}
      </td>}
      {show("client") && <td data-label="客户 / 对方">
        <div>{clientText || "未关联客户"}</div>
        {opponentText && <small>对方 · {opponentText}</small>}
      </td>}
      {show("owner") ? (
        <td data-label="经办 / 团队">
          {leadLawyer ? (
            <div className="min-w-0">
              <span className="flex items-center gap-[6px]">
                <InitialAvatar name={leadLawyer} tone={avatarTone(leadLawyer)} size={22} />
                <span className="truncate text-[12.5px]">{leadLawyer}</span>
                {coLawyers.length > 0 ? (
                  <span className="av-stack" title={`共同经办：${coLawyers.join("、")}`}>
                    {coLawyers.slice(0, 2).map((name) => (
                      <InitialAvatar key={name} name={name} tone="slate" size={18} />
                    ))}
                  </span>
                ) : null}
              </span>
              {m.teams.length > 0 ? (
                <span className="mt-0.5 block truncate text-[11px] text-[var(--t-muted)]" title={m.teams.join("、")}>
                  {m.teams.join("、")}
                </span>
              ) : null}
            </div>
          ) : (
            <span className="t-faint">—</span>
          )}
        </td>
      ) : null}

      {show("amount") ? (
        <td data-label="标的额" className="num font-mono text-[12.75px] font-medium whitespace-nowrap">
          {hasDetail && detail.claimAmount != null ? (
            `¥${Math.round(detail.claimAmount).toLocaleString("zh-CN")}`
          ) : (
            <span className="t-faint">—</span>
          )}
        </td>
      ) : null}

      {show("deadline") && <td data-label="最近期限">
        {nearest && days !== null ? (
          <div className={risk.tone === "red" ? "t-red" : risk.tone === "amber" ? "t-amber" : undefined}>
            <time>{fmtDate(new Date(nearest.dueAt))}</time>
            <small className="oa-deadline" title={nearest.title}>
              {shortCat} · {overdue ? `逾期 ${-days} 天` : days === 0 ? "今天" : `剩 ${days} 天`}
            </small>
          </div>
        ) : <span className="t-mute">{hasDetail ? "暂无未办期限" : "概要只读"}</span>}
      </td>}
      {show("status") ? (
        <td data-label="状态" className="whitespace-nowrap">
          <span className={`badge ${MOCKUP_STATUS_BADGE[m.status]}`}>
            <span className="bdot" />
            {detail?.archiving ? "归档中" : matterStatusLabel[m.status]}
          </span>
        </td>
      ) : null}
    </tr>
  );
}
