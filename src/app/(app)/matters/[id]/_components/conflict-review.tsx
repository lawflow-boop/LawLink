'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ShieldAlert } from 'lucide-react';
import { runMatterReview, decideMatterReview } from '@/server/conflicts/matter-actions';
import type { readMatterReview } from '@/server/conflicts/matter-review';
import { conflictConclusionLabel } from '@/lib/enums';
import { formatDateTime } from '@/lib/utils';
import { Textarea } from '@/components/ui/textarea';
import { actionErrorMessage } from "@/lib/action-error";
import { CONFLICT_SELF_CHECK_NOTICE } from '@/lib/conflicts/self-check';
import { ConflictWaiverPanel } from '@/components/conflict-waiver-panel';

/** 冲突页的案件复核区域，仅在待复核时渲染。
 *  是新增程序、委托合同、补充协议生效三处写路径门禁（assertMatterReviewCurrent）的操作出口。 */
export function MatterConflictReview({ compact = false, matterId, data, canWrite, canUpload = false, canWaive = false, cannotSignReason = null, selfSign = false, documents = [] }: { compact?: boolean; matterId: string; data: Awaited<ReturnType<typeof readMatterReview>>; canWrite: boolean; canUpload?: boolean; canWaive?: boolean; cannotSignReason?: string | null; selfSign?: boolean; documents?: { id: string; name: string }[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  // 待复核时渲染；结论已通过但仍有未处理的高风险命中（waiverGate）时也渲染——否则承接门禁拦截却无入口处理
  if (!data || (!data.needsReview && !data.waiverGate)) return null;

  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    try {
      await work();
      setNote("");
      router.refresh();
      toast.success('冲突核查已保存');
    } catch (e) {
      toast.error(e instanceof Error ? actionErrorMessage(e) : '核查失败');
    } finally {
      setBusy(false);
    }
  }

  const latest = data.checks[0];
  const waiverOnly = !data.needsReview && data.waiverGate;
  return (
    <div id="conflict-review" className="card scroll-mt-24" aria-label="利益冲突复核">
      <div className="rail-sec-head">
        <ShieldAlert className="h-[15px] w-[15px] text-[var(--amber)]" strokeWidth={1.8} />
        利益冲突复核
        <span className="badge b-amber" style={{ fontSize: 10 }}>{waiverOnly ? '待放行复核' : '待复核'}</span>
      </div>
      <div className="panel-body space-y-2">
        <p className="t-xs t-mute">{waiverOnly
          ? '本案仍有未处理的高风险或阻塞命中（豁免失效、复核人失去资格，或尚无有效豁免 / 非同一主体认定）。处理完毕前，新增程序、委托合同与补充协议无法办理。'
          : data.changedRisk ? "上次检索后新增命中或风险上升，请先重新检索，再处理本次结果。"
          : !latest ? "本案尚未完成首次冲突检索。"
          : !latest.current ? "主体或代理范围已变化，请按当前范围重新检索。"
          : "请核对本次命中、填写处理依据并给出复核结论。未通过前不能新增程序或确认委托范围。"}</p>
        {data.subjectNames?.length>0 && <p className="t-xs break-words">本次核对主体 · {data.subjectNames.join("、")}</p>}
        {compact ? (
          <details className="preview-notice">
            <summary>请自查近亲属及其他利害关系</summary>
            <p>{CONFLICT_SELF_CHECK_NOTICE}</p>
          </details>
        ) : <p className="t-xs t-mute">{CONFLICT_SELF_CHECK_NOTICE}</p>}
        {latest?.coordinationPending && <button type="button" className="btn btn-secondary btn-sm" onClick={()=>router.refresh()}>刷新协调进度</button>}
        {canWrite && !waiverOnly ? (
          <button disabled={busy} className="btn btn-secondary btn-sm w-full" onClick={() => void run(() => runMatterReview(matterId))}>
            按当前主体重新检索
          </button>
        ) : null}
        {data.checks.slice(0,1).map((c) => (
          <article key={c.id} className="border-t pt-2 text-xs">
            <b>{formatDateTime(c.checkedAt)} · {data.changedRisk || !c.current ? "上次结果已失效" : conflictConclusionLabel[c.conclusion]}</b>
            <p className="t-mute">{c.note} {c.decidedBy}</p>
            {c.hits.map((h) => (
              <p key={h.id} className="t-mute">{h.reason} · {h.matchedValue}</p>
            ))}
            {c.firmMemberNotes.map((n, i) => (
              <p key={`m${i}`} className="text-[var(--amber)]">{n.note}</p>
            ))}
            {c.clientOwnershipNotes.map((n, i) => (
              <p key={`o${i}`} className={c.coordinationPending?"text-[var(--amber)]":"t-mute"}>{n.note}</p>
            ))}
          </article>
        ))}
        {/* 豁免只对当前主体/范围的检索记录有意义；旧记录先重新检索，签了也用不上 */}
        {!data.changedRisk && latest?.current && latest.hasHighRisk ? (
          <ConflictWaiverPanel checkId={latest.id} highRisk waivers={latest.waivers} canWaive={canWaive} selfSign={selfSign} cannotSignReason={cannotSignReason} pendingHits={latest.pendingHits} satisfied={latest.waiverSatisfied} documents={documents} uploadTarget={canUpload ? { matterId } : undefined} />
        ) : null}
        {canWrite && !data.changedRisk && !waiverOnly && latest?.current ? (
          <div className="space-y-2 border-t pt-2">
            <Textarea aria-label="冲突复核理由" placeholder="排除冲突的依据，或存在冲突后的处理措施" value={note} onChange={(e) => setNote(e.target.value)} rows={3} />
            <div className="flex flex-wrap gap-2">
              {(['DIFFERENT', 'SAME_SUBJECT', 'NEED_INFO'] as const).map((conclusion) => (
                <button key={conclusion} disabled={busy || !note.trim() || (conclusion==="DIFFERENT" && (latest.coordinationPending || (latest.hasHighRisk && !latest.waiverSatisfied)))} className="btn btn-secondary btn-sm" onClick={() => void run(() => decideMatterReview({ matterId, checkId: latest.id, conclusion, note }))}>
                  {conflictConclusionLabel[conclusion]}
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
