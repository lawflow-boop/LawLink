import { coordinationQueue } from "@/server/conflicts/coordination-queue";
import { CoordinationQueue } from "./_components/coordination-queue";
import Link from "next/link";
import { notFound } from "next/navigation";
import { hasCustomPermission } from "@/lib/roles/catalog";
import { canReadMatterDetail, hasMatterBusinessAccess, matterAssociationFilter } from "@/lib/permissions";
import { matterHref } from "@/lib/matters/route";
import { readMatterReview } from "@/server/conflicts/matter-review";
import { MatterConflictReview } from "../matters/[id]/_components/conflict-review";
import { isConflictReviewer, readSignBlock } from "@/server/conflicts/waiver-authority";
import { getSession } from "@/lib/auth/session";
import { prisma } from "@/lib/prisma";
import { readConflictReviewQueue } from "@/server/conflicts/review-queue";
import { ConflictsViewV4 } from "./_components/conflicts-view-v4";
import { ConflictReviewQueue } from "./_components/conflict-review-queue";

/**
 * 工作区「冲突预检」：只做自查，不挂收案、不出结论。
 * 收案的正式检索在收案向导 / 收案详情中进行（2026-09-14 用户确认，原 ?intakeId= 入口取消）。
 *
 * 2026-12-24：律所指定的冲突放行复核人（系统超级管理员默认具备）在此页顶部看到全所待放行复核队列。
 */
export default async function ConflictsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const prefillName = typeof params.name === "string" ? params.name.slice(0, 100) : "";
  const session = await getSession();
  // 案件复核独立于预检。与案件业务视图相同，概要权、团队只读或借阅均不足以进入。
  if (typeof params.matterId === "string" && params.matterId) {
    if (!session?.user) notFound();
    const { user } = session;
    const id = params.matterId;
    if (!(await canReadMatterDetail(user.id, user.role, id, user.rolePermissions)) ||
        !(await hasMatterBusinessAccess(user.id, user.role, id, user.rolePermissions))) notFound();
    const matter = await prisma.matter.findFirst({
      where: { id, deletedAt: null },
      select: { id: true, internalCode: true, title: true, status: true }
    });
    if (!matter) notFound();
    const canWrite = matter.status !== "ARCHIVED" && hasCustomPermission(user, "matters.write") &&
      Boolean(await prisma.matter.count({ where: { id, ...matterAssociationFilter(user.id) } }));
    const data = await readMatterReview(prisma, id);
    const sign = await isConflictReviewer(prisma, user.id)
      ? await readSignBlock(prisma, user.id, { matterId: id })
      : null;
    const canSignWaiver = !!sign && !sign.blocked;
    const cannotSignWaiverReason = sign?.blocked
      ? "你是本案承办人，不能自行签核利益冲突放行。请由律所其他指定的冲突放行复核人处理。"
      : null;
    const documents = data?.checks[0]?.hasHighRisk && hasCustomPermission(user, "documents.read")
      ? await prisma.document.findMany({ where: { matterId: id, deletedAt: null }, select: { id: true, name: true } })
      : [];
    return (
      <main className="mo-dossier mx-auto max-w-3xl space-y-3">
        <Link className="link-inline" href={matterHref(matter)}>返回案件</Link>
        <h1 className="text-lg font-semibold">{matter.title}</h1>
        {data?.needsReview || data?.waiverGate ? (
          <MatterConflictReview canUpload={canWrite && hasCustomPermission(user, "documents.write")} matterId={id} data={data} canWrite={canWrite} canWaive={canSignWaiver}
            selfSign={sign?.selfSign ?? false} cannotSignReason={cannotSignWaiverReason} documents={documents} />
        ) : <p className="card p-4">当前没有待处理的复核事项。</p>}
      </main>
    );
  }
  const canPrecheck = !!session && hasCustomPermission(session.user,"intakes.create");
  const coordination = session ? await coordinationQueue(prisma,session.user.id) : [];
  const page = typeof params.reviewPage === "string" && /^[1-9]\d{0,6}$/.test(params.reviewPage) ? Number(params.reviewPage) : 1;
  const size = 50;
  const queue = session ? await readConflictReviewQueue(prisma, session.user.id, {skip:(page-1)*size,take:size+1}) : null;
  const pageHref = (n:number) => "/conflicts?" + new URLSearchParams({reviewPage:String(n), ...(prefillName?{name:prefillName}:{})});
  return (
    <>
      <CoordinationQueue items={coordination}/>
      {queue && queue.length > 0 && <ConflictReviewQueue items={queue.slice(0,size)} />}
      {queue && (page > 1 || queue.length > size) && (
        <nav aria-label="放行复核分页" className="mb-4 flex items-center justify-end gap-3 text-sm">
          {page > 1 && <Link className="btn btn-secondary btn-sm" href={pageHref(page-1)}>上一页</Link>}
          <span>待放行复核 · 第 {page} 页{!queue.length ? "（本页已无待办）" : ""}</span>
          {queue.length > size && <Link className="btn btn-secondary btn-sm" href={pageHref(page+1)}>下一页</Link>}
        </nav>
      )}
      {canPrecheck ? <ConflictsViewV4 prefillName={prefillName} /> : (
        <section className="card p-4 text-sm">当前岗位没有收案登记权限，无法发起冲突预检。</section>
      )}
    </>
  );
}
