"use client";

/**
 * 利益冲突放行复核面板（2026-12-24；同日修订：律所指定复核人 + 取消自签 + 非同一主体认定）。
 * 跨页面复用：收案详情冲突区、案件动态复核卡、冲突预检页的待复核队列。
 *
 * 高风险 / 阻塞命中有两条处理路径：
 *   - 仅名称命中的：复核人核验身份后「认定为非同一主体」（记录依据，不需附件），或转书面豁免；
 *   - 证件 / 信用代码一致的：身份已确认，只能签核书面豁免（附当事人知情同意书等附件）。
 * 复核人＝系统超级管理员或律所指定人员，且不得是本案承办人。逐条记录标注有效性（与门禁同口径）。
 */
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ShieldAlert, Loader2, FileCheck2, Upload, TriangleAlert, UserRoundX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { approveConflictWaiver, markNotSameSubject } from "@/server/conflicts/actions";
import { uploadDocument } from "@/server/documents/actions";
import { actionErrorMessage } from "@/lib/action-error";
import { formatDateTime } from "@/lib/utils";

export type ConflictWaiverView = {
  id: string;
  /** WAIVER 书面豁免；NOT_SAME_SUBJECT 非同一主体认定。缺省视为书面豁免 */
  kind?: "WAIVER" | "NOT_SAME_SUBJECT";
  approverName: string;
  documentName: string | null;
  secondaryDocumentName?: string | null;
  verifiedSeparateMatter?: boolean;
  /** 指向的命中名称 */
  matchedName?: string | null;
  reason: string;
  createdAt: Date | string;
  /** 当前是否有效（与放行门禁同口径）；缺省视为有效以兼容旧调用方 */
  valid?: boolean;
  invalidReason?: string | null;
};

export type ConflictPendingHit = {
  id: string;
  matchedName: string;
  reason: string;
  severity: string;
  /** 证件 / 信用代码一致：身份已确认，只能书面豁免 */
  identityConfirmed: boolean;
  /** 豁免合规策略：FORBIDDEN 法定绝对禁止不可豁免；CONDITIONAL_VERIFY 须核实排除同案；WAIVABLE 相对冲突可豁免 */
  waiverPolicy?: "FORBIDDEN" | "CONDITIONAL_VERIFY" | "WAIVABLE";
  /** 命中在办或未满一年委托方阻塞冲突时，要求双边知情同意材料或合署确认 */
  requiresBilateralConsent?: boolean;
  /** 检索方登记的证件号（脱敏，前 4 后 4）；仅待复核队列提供 */
  queryIdMasked?: string | null;
  /** 命中方登记的证件号（脱敏，前 4 后 4）；仅待复核队列提供 */
  targetIdMasked?: string | null;
};

type Props = {
  checkId: string;
  /** 是否存在须复核的高风险命中（无则不渲染本面板） */
  highRisk: boolean;
  waivers: ConflictWaiverView[];
  /** 当前用户能否签核：具备复核资格且不是本案承办人 */
  canWaive: boolean;
  /** 具备复核资格但不能签核的原因（如本人是本案承办人） */
  cannotSignReason?: string | null;
  /** 当前用户是本案承办人且为超级管理员：可自签，签核时留痕 */
  selfSign?: boolean;
  /** 尚未处理的高风险命中 */
  pendingHits?: ConflictPendingHit[];
  /** 门禁是否已满足（全部高风险命中已处理）；缺省按「无待处理命中且有有效书面豁免」推定 */
  satisfied?: boolean;
  /** 本案（收案/案件）已上传材料，供选择书面豁免附件 */
  documents: { id: string; name: string }[];
  /** 附件上传归属（收案或案件）；两者皆无时不显示上传入口 */
  uploadTarget?: { intakeId?: string; matterId?: string };
};

export function ConflictWaiverPanel(props: Props) {
  const scope = JSON.stringify([props.checkId, props.pendingHits?.map((h) => h.id)]);
  return <WaiverForm key={scope} {...props} />;
}

function WaiverForm({
  checkId,
  highRisk,
  waivers,
  canWaive,
  cannotSignReason,
  selfSign = false,
  pendingHits = [],
  satisfied,
  documents,
  uploadTarget
}: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [documentId, setDocumentId] = useState("");
  const [secondaryDocumentId, setSecondaryDocumentId] = useState("");
  const [jointConsentConfirmed, setJointConsentConfirmed] = useState(false);
  const [verifiedSeparateMatter, setVerifiedSeparateMatter] = useState(false);
  const [verifiedDecisions, setVerifiedDecisions] = useState<string[]>([]);
  const [pickedHitIds, setPickedHitIds] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const [decisionReason, setDecisionReason] = useState("");
  if (!highRisk) return null;

  const validWaivers = waivers.filter((w) => (w.kind ?? "WAIVER") === "WAIVER" && w.valid !== false);
  const validDecisions = waivers.filter((w) => w.kind === "NOT_SAME_SUBJECT" && w.valid !== false);
  const resolved = satisfied ?? (pendingHits.length === 0 && validWaivers.length > 0);
  const waivablePending = pendingHits.filter((h) => h.waiverPolicy !== "FORBIDDEN");
  const forbiddenPending = pendingHits.filter((h) => h.waiverPolicy === "FORBIDDEN");
  const nameOnlyPending = waivablePending.filter((h) => !h.identityConfirmed);
  const conditionalPendingIds = new Set(
    pendingHits.filter((h) => h.waiverPolicy === "CONDITIONAL_VERIFY").map((h) => h.id)
  );
  const missingDeclaration = (id: string) => conditionalPendingIds.has(id) && !verifiedDecisions.includes(id);

  const effectiveHitIds =
    waivablePending.length === 1
      ? [waivablePending[0].id]
      : pickedHitIds.filter((id) => waivablePending.some((h) => h.id === id));
  const selectedHits = waivablePending.filter((h) => effectiveHitIds.includes(h.id));
  const needsConditionalVerify = selectedHits.some((h) => h.waiverPolicy === "CONDITIONAL_VERIFY");
  const needsBilateralConsent = selectedHits.some((h) => h.requiresBilateralConsent);

  function toggleHit(id: string) {
    setVerifiedSeparateMatter(false);
    setJointConsentConfirmed(false);
    setPickedHitIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function handleSign() {
    if (waivablePending.length > 1 && effectiveHitIds.length === 0) {
      toast.warning("请勾选本次书面豁免覆盖的冲突命中", { description: "多条高风险命中须逐条确认，不得跨主体一签全免" });
      return;
    }
    if (!documentId) {
      toast.warning("请选择书面豁免附件", { description: "先上传或选择当事人知情同意书等附件，再签核" });
      return;
    }
    if (needsConditionalVerify && !verifiedSeparateMatter) {
      toast.warning("请先核对并勾选排除法定绝对禁止情形声明");
      return;
    }
    if (needsBilateralConsent && !secondaryDocumentId && !jointConsentConfirmed) {
      toast.warning("请关联冲突客户豁免函，或勾选合署文件已含各方签章");
      return;
    }
    if (!reason.trim()) {
      toast.warning("请填写豁免理由");
      return;
    }
    startTransition(async () => {
      try {
        const result = await approveConflictWaiver({
          checkId,
          ...(effectiveHitIds.length > 0 ? { hitIds: effectiveHitIds } : {}),
          documentId,
          ...(secondaryDocumentId ? { secondaryDocumentId } : {}),
          ...(jointConsentConfirmed ? { jointConsentConfirmed: true } : {}),
          ...(verifiedSeparateMatter ? { verifiedSeparateMatter: true } : {}),
          reason: reason.trim()
        });
        if (result?.ok === false) {
          toast.warning(result.message);
          router.refresh();
          return;
        }
        toast.success("书面豁免已签核");
        setDocumentId("");
        setSecondaryDocumentId("");
        setJointConsentConfirmed(false);
        setVerifiedSeparateMatter(false);
        setPickedHitIds([]);
        setReason("");
        router.refresh();
      } catch (err) {
        toast.error("签核失败", { description: actionErrorMessage(err) });
      }
    });
  }

  function handleNotSameSubject(hitIds: string[]) {
    if (!decisionReason.trim()) {
      toast.warning("请填写认定依据", { description: "写明核验了什么（如双方证件号不同）" });
      return;
    }
    const needsConditionalDeclaration = hitIds.some((id) => conditionalPendingIds.has(id));
    if (hitIds.some(missingDeclaration)) {
      toast.warning("请先核对并勾选排除法定绝对禁止情形声明");
      return;
    }
    startTransition(async () => {
      try {
        const result = await markNotSameSubject({
          checkId,
          hitIds,
          reason: decisionReason.trim(),
          ...(needsConditionalDeclaration ? { verifiedSeparateMatter: true } : {})
        });
        if (result?.ok === false) {
          toast.warning(result.message);
          router.refresh();
          return;
        }
        toast.success("已认定为非同一主体");
        setDecisionReason("");
        setVerifiedDecisions([]);
        router.refresh();
      } catch (err) {
        toast.error("认定失败", { description: actionErrorMessage(err) });
      }
    });
  }

  async function handleUpload(file: File | undefined) {
    if (!file || !uploadTarget) return;
    setUploading(true);
    try {
      const fd = new FormData();
      fd.set("file", file);
      fd.set("name", file.name);
      fd.set("category", "OTHER");
      fd.set("tags", "冲突豁免");
      fd.set("encrypted", "true");
      if (uploadTarget.intakeId) fd.set("intakeId", uploadTarget.intakeId);
      if (uploadTarget.matterId) fd.set("matterId", uploadTarget.matterId);
      const res = await uploadDocument(fd);
      setJointConsentConfirmed(false);
      if (!documentId) setDocumentId(res.id);
      else if (needsBilateralConsent && !secondaryDocumentId) setSecondaryDocumentId(res.id);
      else setDocumentId(res.id);
      toast.success("书面豁免附件已上传", { description: canWaive ? "已选中该附件，请填写理由后点击「签核豁免」" : "请通知指定复核人核对附件并签核" });
      router.refresh();
    } catch (err) {
      toast.error("上传失败", { description: actionErrorMessage(err) });
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  const uploadControl = uploadTarget && (
    <div>
      <input
        ref={fileInputRef}
        type="file"
        className="sr-only"
        aria-label="选择要上传的书面豁免附件"
        onChange={(e) => void handleUpload(e.target.files?.[0])}
      />
      <Button type="button" size="sm" variant="outline" disabled={uploading || isPending} onClick={() => fileInputRef.current?.click()}>
        {uploading ? <Loader2 className="animate-spin" /> : <Upload />}
        上传附件
      </Button>
    </div>
  );

  const headerText = resolved
    ? `高风险命中已全部处理（有效书面豁免 ${validWaivers.length} 份 · 有效非同一主体认定 ${validDecisions.length} 项）`
    : waivers.length > 0
      ? `已有复核记录 ${waivers.length} 份，仍有 ${pendingHits.length} 条高风险命中未处理`
      : "需放行复核";

  const showWaiverForm = pendingHits.length === 0 || waivablePending.length > 0;

  return (
    <div
      className={`rounded-md border p-3 text-[12px] ${resolved ? "border-[#1A7F45]/40 bg-[#1A7F45]/5" : "border-[var(--red-line)] bg-[var(--red-bg)]"}`}
      aria-label="利益冲突放行豁免"
    >
      <div className={`flex items-center gap-2 font-medium ${resolved ? "text-[#1A7F45]" : "text-[var(--red)]"}`}>
        {resolved ? <FileCheck2 className="h-3.5 w-3.5" /> : <ShieldAlert className="h-3.5 w-3.5" />}
        {headerText}
      </div>
      <p className="mt-1 text-[var(--t-secondary)]">
        高风险或阻塞冲突命中须由律所指定的冲突放行复核人处理（系统超级管理员默认具备），复核人不得是本案承办人（超级管理员可自签并留痕）：
        法定绝对禁止冲突（如本所成员为利害对立方、同一案件双代或后续程序反戈原委托人）依法不得豁免；相对利益冲突须按命中逐条确认并上传各方委托人知情同意书，放行后自动启用受限案件保密隔离。
      </p>

      {waivers.length > 0 && (
        <ul className="mt-2 space-y-1.5">
          {waivers.map((w) => {
            const valid = w.valid !== false;
            const decision = w.kind === "NOT_SAME_SUBJECT";
            return (
              <li key={w.id} className="rounded border border-border bg-background p-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {valid ? <FileCheck2 className="h-3 w-3 text-[#1A7F45]" /> : <TriangleAlert className="h-3 w-3 text-[var(--red)]" />}
                  <span className="font-medium">{w.approverName}</span>
                  <span className="text-muted-foreground">
                    · {decision
                      ? `认定「${w.matchedName ?? "未知主体"}」为非同一主体`
                      : `${w.matchedName ? `豁免「${w.matchedName}」 · ` : ""}${w.documentName ?? "附件不存在"}${w.secondaryDocumentName ? ` + ${w.secondaryDocumentName}` : ""}`}
                  </span>
                  {w.verifiedSeparateMatter ? (
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">已核实非同案</span>
                  ) : null}
                  {!valid && <span className="text-[var(--red)]">· 已失效：{w.invalidReason ?? "复核人资格或附件状态已变化"}</span>}
                  <span className="ml-auto font-mono text-[10px] text-muted-foreground">{formatDateTime(new Date(w.createdAt))}</span>
                </div>
                <p className="mt-0.5 whitespace-pre-wrap break-words text-muted-foreground">{w.reason}</p>
              </li>
            );
          })}
        </ul>
      )}

      {!resolved && pendingHits.length > 0 && (
        <ul className="mt-2 space-y-1" aria-label="待处理的高风险命中">
          {pendingHits.map((h) => {
            const forbidden = h.waiverPolicy === "FORBIDDEN";
            const conditional = h.waiverPolicy === "CONDITIONAL_VERIFY";
            return (
              <li key={h.id} className="rounded border border-border bg-background p-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {canWaive && !forbidden && waivablePending.length > 1 ? (
                    <input
                      type="checkbox"
                      checked={effectiveHitIds.includes(h.id)}
                      onChange={() => toggleHit(h.id)}
                      aria-label={`选择豁免「${h.matchedName}」`}
                      className="h-3.5 w-3.5 accent-[var(--teal)]"
                    />
                  ) : null}
                  <span className={h.severity === "BLOCKING" ? "font-medium text-[#B42318]" : "font-medium text-[var(--amber)]"}>
                    {forbidden ? "法定禁代" : h.severity === "BLOCKING" ? "阻塞" : "高风险"}
                  </span>
                  <span className="font-medium">{h.matchedName}</span>
                  <span className="text-muted-foreground">
                    · {forbidden
                      ? "法定绝对禁止冲突：不可通过书面豁免放行（若证件号有误请修改当事人后重新检索）"
                      : h.identityConfirmed
                        ? "证件 / 信用代码一致，身份已确认：须书面豁免"
                        : "仅名称命中：可核验身份后认定"}
                  </span>
                  {conditional ? (
                    <span className="rounded bg-[var(--amber-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--amber)]">
                      须先排除同案/关联犯罪
                    </span>
                  ) : null}
                </div>
                <p className="mt-0.5 text-muted-foreground">{h.reason}</p>
                {!h.identityConfirmed && (h.queryIdMasked !== undefined || h.targetIdMasked !== undefined) && (
                  <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                    检索方证件 {h.queryIdMasked ?? "未登记"} · 命中方证件 {h.targetIdMasked ?? "未登记"}
                  </p>
                )}
                {canWaive && conditional && !forbidden && !h.identityConfirmed && (
                  <label className="mt-1.5 flex cursor-pointer items-start gap-1.5 rounded border border-[var(--amber-line)] bg-[var(--amber-bg)] p-2 text-[11.5px] text-[var(--t-primary)]">
                    <input
                      type="checkbox"
                      checked={verifiedDecisions.includes(h.id)}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setVerifiedDecisions((ids) => checked ? [...ids, h.id] : ids.filter((id) => id !== h.id));
                      }}
                      className="mt-0.5 h-3.5 w-3.5 accent-[var(--teal)]"
                      aria-label={`已核对排除「${h.matchedName}」同案/关联犯罪法定绝对禁止情形`}
                    />
                    <span>
                      经核对审理案号与基本案件事实，确认本次委托<b>不属于</b>同一案件同时代理双方、同一案件后续审理/执行反戈原委托人或刑事同案/关联犯罪案件（法定绝对禁止情形）
                    </span>
                  </label>
                )}
                {canWaive && !forbidden && !h.identityConfirmed && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="mt-1.5 h-7 text-[12px]"
                    disabled={isPending || uploading || missingDeclaration(h.id)}
                    onClick={() => handleNotSameSubject([h.id])}
                    aria-label={`认定「${h.matchedName}」为非同一主体`}
                  >
                    <UserRoundX />
                    认定为非同一主体
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {!resolved && pendingHits.length > 0 && (
        <p className="mt-1.5 text-[11px] text-muted-foreground">
          证件号只展示前 4 后 4。脱敏后仍相同、或任一方未登记的，请核对原件后再认定，不得仅凭名称不同认定为非同一主体。
        </p>
      )}

      {!resolved && forbiddenPending.length > 0 && waivablePending.length === 0 ? (
        <p className="mt-2 font-medium text-[var(--red)]">
          当前未处理命中属于法定绝对禁止代理的利益冲突（《律师法》第四十二条、《律师执业行为规范》第五十一条），系统已锁定豁免签核入口。
        </p>
      ) : !resolved && canWaive && showWaiverForm ? (
        <div className="mt-2 space-y-2 rounded border border-border bg-background p-2">
          {selfSign && (
            <p className="text-[11px] text-[var(--amber)]">
              你是本案承办人。超级管理员可自行签核，本次签核将记为「自签」留痕。
            </p>
          )}
          {nameOnlyPending.length > 0 && (
            <div className="space-y-2">
              <div className="font-medium">非同一主体认定</div>
              <Textarea
                value={decisionReason}
                onChange={(e) => setDecisionReason(e.target.value)}
                placeholder="认定依据（如：双方证件号不同，经核对非同一主体）"
                rows={2}
                className="text-[12px]"
                aria-label="非同一主体认定依据"
              />
              {nameOnlyPending.length > 1 && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={isPending || uploading || nameOnlyPending.some((h) => missingDeclaration(h.id))}
                  onClick={() => handleNotSameSubject(nameOnlyPending.map((h) => h.id))}
                >
                  <UserRoundX />
                  同名命中全部认定为非同一主体（{nameOnlyPending.length} 条）
                </Button>
              )}
            </div>
          )}
          <div className="font-medium">
            签核书面豁免
            {waivablePending.length > 1 ? (
              <span className="ml-1.5 text-[11px] font-normal text-muted-foreground">
                （已选 {effectiveHitIds.length} / {waivablePending.length} 条可豁免命中）
              </span>
            ) : null}
          </div>
          <div className="flex flex-wrap items-end gap-2">
            {documents.length > 0 && (
              <div className="block min-w-[12rem] flex-1 space-y-1">
                <span className="text-muted-foreground">
                  {needsBilateralConsent ? "本案委托方知情同意书" : "书面豁免附件"}
                </span>
                <Select value={documentId || "__NONE__"} onValueChange={(v) => {
                  setJointConsentConfirmed(false);
                  setDocumentId(v === "__NONE__" ? "" : v);
                }}>
                  <SelectTrigger aria-label="选择书面豁免附件" className="text-[12px]">
                    <SelectValue placeholder="请选择本案已上传的附件…" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__NONE__">请选择本案已上传的附件…</SelectItem>
                    {documents.map((d) => (
                      <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {needsBilateralConsent && documents.length > 0 && !jointConsentConfirmed && (
              <div className="block min-w-[12rem] flex-1 space-y-1">
                <span className="text-muted-foreground">原/关联冲突客户豁免函</span>
                <Select value={secondaryDocumentId || "__NONE__"} onValueChange={(v) => setSecondaryDocumentId(v === "__NONE__" ? "" : v)}>
                  <SelectTrigger aria-label="选择双边豁免第二份附件" className="text-[12px]">
                    <SelectValue placeholder="请选择关联冲突客户豁免函…" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__NONE__">请选择关联冲突客户豁免函…</SelectItem>
                    {documents.filter((d) => d.id !== documentId).map((d) => (
                      <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {uploadControl}
          </div>
          {needsBilateralConsent && (
            <label className="flex cursor-pointer items-center gap-1.5 text-[11.5px] text-muted-foreground">
              <input
                type="checkbox"
                checked={jointConsentConfirmed}
                onChange={(e) => setJointConsentConfirmed(e.target.checked)}
                className="h-3.5 w-3.5 accent-[var(--teal)]"
              />
              已上传单份合署豁免文件，同时包含新委托方与原委托方签章确认
            </label>
          )}
          {needsConditionalVerify && (
            <label className="flex cursor-pointer items-start gap-1.5 rounded border border-[var(--amber-line)] bg-[var(--amber-bg)] p-2 text-[11.5px] text-[var(--t-primary)]">
              <input
                type="checkbox"
                checked={verifiedSeparateMatter}
                onChange={(e) => setVerifiedSeparateMatter(e.target.checked)}
                className="mt-0.5 h-3.5 w-3.5 accent-[var(--teal)]"
              />
              <span>
                经核对审理案号与基本案件事实，确认本次委托<b>不属于</b>同一案件同时代理双方、同一案件后续审理/执行反戈原委托人或刑事同案/关联犯罪案件（法定绝对禁止情形）
              </span>
            </label>
          )}
          {documents.length === 0 && !uploadTarget && (
            <p className="text-muted-foreground">本案尚无已上传材料。书面豁免附件由承办人上传后，再回到此处选择并签核。</p>
          )}
          <Textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="豁免理由（如：已向各方委托人充分披露冲突并取得书面知情同意，经复核同意承接并开启案件受限隔离）"
            rows={2}
            className="text-[12px]"
            aria-label="豁免理由"
          />
          <Button size="sm" onClick={handleSign} disabled={isPending || uploading}>
            {isPending ? <Loader2 className="animate-spin" /> : <FileCheck2 />}
            签核豁免
          </Button>
        </div>
      ) : !resolved ? (
        <div className="mt-2 space-y-2 text-muted-foreground">
          {cannotSignReason ?? "你无冲突放行复核资格。请联系系统管理员或律所指定的冲突放行复核人处理。"}
          {waivablePending.length > 0 && uploadControl && (
            <div className="flex flex-wrap items-center gap-2">
              {uploadControl}
              <span>上传知情同意书等附件后，由指定复核人签核。</span>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
