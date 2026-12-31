import { triageDesk } from "@/server/sms/triage";
import { noticeOversight } from "@/server/sms/oversight";
import { TriageDesk } from "./_components/triage-desk";
import Link from "next/link";
import { scopeFor,hasCustomPermission } from "@/lib/roles/catalog";
import { sourceProgress } from "@/server/events/source-progress";
import { listSmsMessages } from "@/server/sms/actions";
import { getSession } from "@/lib/auth/session";
import { prisma } from "@/lib/prisma";
import { matterAssociationFilter } from "@/lib/permissions";
import { InboxView } from "./_components/inbox-view";

export default async function InboxPage() {
  const session = await getSession();
  if (!session?.user) return null;

  const desk=session.user.role==="CUSTOM"&&scopeFor(session.user,"sms.triage")==="OWN"?await triageDesk():null;
  if(!hasCustomPermission(session.user,"matters.write"))return desk?<TriageDesk data={desk}/>:<p>当前岗位未获法院来件办理权限。</p>;
  const [unprocessed, processed, needsManual, needsMatch, recentMatters] = await Promise.all([
    listSmsMessages({ scope: "mine", processed: "unprocessed" }),
    listSmsMessages({ scope: "mine", processed: "processed" }),
    listSmsMessages({ scope: "mine", processed: "unprocessed", needsManual: true }),
    // B1 小项：私有来件区——已取件、未匹配案件的来件单独成组（先取件后匹配的入口）
    // 2026-09-20 第五轮审计 P2-6 修复：此前缺 suggestions include 与文件阅读状态字段
    // （as never 掩盖类型检查）——MATTER_MATCH 归属建议在最需要它的「待匹配」页签不可见。
    prisma.smsMessage.findMany({
      where: { receivedById: session.user.id, processingState: "NEEDS_MATCH", matchedMatterId: null, processed: false },
      orderBy: { receivedAt: "desc" },
      include: {
        receivedBy: { select: { id: true, name: true } },
        matchedMatter: { select: { id: true, internalCode: true, title: true, procedures: { where: { engagement: "ENGAGED",status:{not:"CONCLUDED"} }, orderBy: { order: "asc" }, select: { id: true, type: true, customLabel: true, caseNumber: true } } } },
        inboundFiles: { orderBy: { downloadedAt: "asc" }, select: { id: true, originalName: true, displayName: true, mimeType: true, size: true, state: true, uploadSource: true, downloadedAt: true, documentId: true, sourceUrl: true, analysisState: true, docType: true, analysisError: true } },
        suggestions: { orderBy: { createdAt: "asc" }, select: { id: true, kind: true, fieldKey: true, currentValue: true, suggestedValue: true, sourcePage: true, sourceExcerpt: true, status: true, fileId: true, payload: true } }
      }
    }),
    prisma.matter.findMany({
      where: {
        deletedAt: null,
        ...matterAssociationFilter(session.user.id)
      },
      orderBy: { updatedAt: "desc" },
      take: 200,
      select: {
        id: true,
        internalCode: true,
        title: true,
        procedures: {
          where: { engagement: "ENGAGED",status:{not:"CONCLUDED"} },
          orderBy: { order: "asc" },
          select: { id: true, type: true, customLabel: true, caseNumber: true }
        }
      }
    })
  ]);

  const progress = await sourceProgress(session.user, "SMS", [...unprocessed,...processed].map(s=>({
    id:s.id, matterId:s.matchedMatterId, generatedDeadlineId:s.generatedDeadlineId
  })));
  const withProgress = (s: (typeof unprocessed)[number]) => ({...s,progress:progress.get(s.id)});
  const flags=await noticeOversight(session.user);
  return (<>
    {desk&&<details className="card mb-2 p-3"><summary className="cursor-pointer">代收与转交</summary><TriageDesk data={desk}/></details>}
    {flags.length>0&&<details className="card mb-2 p-3 text-sm">
      <summary className="cursor-pointer font-semibold">来件与送达跟进　{flags.filter(r=>r.reason!=="办理中").length} 项待核对 · 本人提醒记录</summary>
      <p className="my-2 text-xs text-muted-foreground">只读核查。历史差异可能源于已办理的改期，请对照原文。发送状态不代表已读。</p>
      <div className="max-h-64 divide-y overflow-y-auto">{flags.map((f,i)=><Link href={f.href} key={i} className="flex flex-wrap items-center gap-2 py-2">
        <span className="font-medium">{f.title}</span><span>{f.owner}</span>
        <span className="text-amber-700">{f.history?"历史 · ":""}{f.reason}</span>
        <span className="ml-auto text-xs">{f.delivery}</span></Link>)}</div>
    </details>}
    <InboxView canSchedule={hasCustomPermission(session.user,"schedule.write")}
      needsManual={needsManual.map(withProgress)}
      unprocessed={unprocessed.map(withProgress)}
      processed={processed.map(withProgress)}
      needsMatch={needsMatch}
      matters={recentMatters}
    />
  </>);
}
