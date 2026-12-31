import Link from "next/link";
import { Download } from "lucide-react";
import {
  listArchivedMatters
} from "@/server/archive/actions";
import { listArchivePageData } from "@/server/archive/borrow";
import { BorrowPanel } from "./_components/borrow-panel";
import {supplementLabels} from "@/lib/archive/supplement";
import { CLOSED_REASON_CN } from "@/server/archive/schemas";
import { formatDate } from "@/lib/utils";
import { requireSession } from "@/lib/auth/session";
import { isSystemAdmin } from "@/lib/auth/system-role";
import { matterCategoryLabel } from "@/lib/enums";
import { matterHref } from "@/lib/matters/route";
import { MetricCard, PageHeader } from "@/components/patterns/moan";

export default async function ArchivePage({searchParams}: {searchParams: Promise<{borrow?: string}>}) {
  // F-6：页面放开为登录可进——archive.read 持有者可见本人详情范围内的台账，
  // 所有成员经「案卷借阅」面板检索、申请、审批与限时查阅
  const session = await requireSession("personal");
  const page = await listArchivePageData((await searchParams).borrow);
  const canAuditAll = isSystemAdmin(session.user);
  const items = page.canListArchive ? await listArchivedMatters() : [];

  return (
    <div className="space-y-4">
      <PageHeader
        className="!mb-0"
        title="归档管理"
        sub={page.canListArchive ? "按归档日期降序，点击案件名称查看卷宗封皮与目录" : "检索并申请借阅，按审批结果和借阅期限查阅案卷"}
      />

      <div className="card oa-kpis oa-archive-counts">
        {page.canListArchive && <MetricCard label="可见归档记录" value={String(items.length)} />}
        <MetricCard label="我的借阅记录" value={String(page.borrows.mine.length)} />
        <MetricCard label="待我审批" value={String(page.borrows.pending.length)} />
      </div>
      <BorrowPanel mine={page.borrows.mine} pending={page.borrows.pending} canApply />

      {!page.canListArchive ? null : items.length === 0 ? (
        <div className="card">
          <div className="empty">
            <div className="mo-empty-title">暂无已归档案件</div>
            <div className="mo-empty-desc">在案件详情右上角发起归档申请，审批通过后会出现在这里。</div>
          </div>
        </div>
      ) : (
        <div className="card" style={{ overflow: "hidden" }}>
          <div className="mo-scroll-x">
            <table data-stack="" className="mo-table" style={{ minWidth: 1080, tableLayout: "fixed" }}>
              <thead>
                <tr>
                  <th style={{ width: 150, paddingLeft: 20 }}>归档号 / 所内案号</th>
                  <th>案件</th>
                  <th style={{ width: 84 }}>类别</th>
                  <th style={{ width: 120 }}>委托方</th>
                  <th style={{ width: 76 }}>结案方式</th>
                  <th style={{ width: 108 }}>结案日期</th>
                  <th style={{ width: 108 }}>归档日期</th>
                  <th style={{ width: 70 }}>归档人</th>
                  <th style={{ width: 92 }}>材料</th>
                  <th style={{ width: 96 }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {items.map((rec) => (
                  <tr key={rec.id}>
                    <td data-label="归档号 / 所内案号" style={{ paddingLeft: 20 }}>
                      <div className="font-mono text-[12px] font-semibold">{rec.archiveNo}</div>{rec.supplementKind && <div className="text-xs">{supplementLabels[rec.supplementKind]}</div>}
                      <div className="font-mono text-[11px] text-[var(--t-muted)]">{rec.matter.firmCaseNo ?? "—"}</div>
                    </td>
                    <td data-label="案件" className="min-w-0">
                      <Link href={matterHref(rec.matter)} className="block truncate font-semibold hover:text-[var(--teal-deep)]" title={rec.matter.title}>
                        {rec.matter.title}
                      </Link>
                    </td>
                    <td data-label="类别" className="t-sm">{matterCategoryLabel[rec.matter.category as keyof typeof matterCategoryLabel] ?? "类别待核实"}</td>
                    <td data-label="委托方" className="t-sm truncate" title={rec.matter.primaryClient?.name ?? undefined}>{rec.matter.primaryClient?.name ?? "—"}</td>
                    <td data-label="结案方式" className="t-sm">{rec.reasonDetail || (rec.closedReason ? CLOSED_REASON_CN[rec.closedReason] : "—")}</td>
                    <td data-label="结案日期" className="whitespace-nowrap font-mono text-[12px] text-[var(--t-secondary)]">{rec.completedAt ? formatDate(rec.completedAt) : "—"}</td>
                    <td data-label="归档日期" className="whitespace-nowrap font-mono text-[12px] text-[var(--t-secondary)]">{formatDate(rec.archivedAt)}</td>
                    <td data-label="归档人" className="t-sm">{rec.archivedBy}</td>
                    <td data-label="材料">
                      {!rec.materialSnapshotVerified ? (
                        <span className="badge b-amber" title="历史归档记录没有固定获批材料清单">未固定</span>
                      ) : rec.gaps.atApproval ? (
                        <div>
                          <span className={rec.gaps.remaining?"badge b-amber":"badge b-green"}>{rec.gaps.remaining?"待补 "+rec.gaps.remaining+" 项":"已补齐"}</span>
                          <p className="mt-1 text-xs text-muted-foreground">原缺 {rec.gaps.atApproval} 项</p>
                        </div>
                      ) : rec.missingItems.length > 0 ? (
                        <span className="badge b-slate">核准不适用</span>
                      ) : (
                        <span className="badge b-green">齐全</span>
                      )}
                    </td>
                    <td data-label="操作">
                      <div className="flex items-center gap-2 whitespace-nowrap text-[12px]">
                        {canAuditAll || rec.archivedById === session.user.id ? (
                          <Link className="text-[var(--teal-deep)] hover:underline" href={`/approvals?type=ARCHIVE_APPROVE&id=${rec.id}`}>审阅记录</Link>
                        ) : null}
                        {rec.materialSnapshotVerified && rec.canExport ? (
                          <a href={`/api/archive/${rec.matter.id}/export?archiveId=${rec.id}`} className="inline-flex items-center gap-1 text-[var(--teal-deep)] hover:underline" title="导出归档 ZIP">
                            <Download className="h-3 w-3" />
                            ZIP
                          </a>
                        ) : rec.materialSnapshotVerified ? (
                          <span className="text-muted-foreground">无导出权限</span>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
