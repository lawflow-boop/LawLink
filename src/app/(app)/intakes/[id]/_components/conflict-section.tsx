"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { toast } from "sonner";
import {
  AlertTriangle,
  ShieldCheck,
  Loader2,
  Search,
  ExternalLink,
  CheckCircle2,
  HelpCircle,
  Info,
  Briefcase
} from "lucide-react";
import type {
  ConflictSeverity,
  ConflictConclusion,
  MatterCategory,
  MatterStatus,
  PartyRole,
  LitigationStanding
} from "@prisma/client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { runCheckAndSave, setConflictConclusion } from "@/server/conflicts/actions";
import { ConflictWaiverPanel, type ConflictPendingHit, type ConflictWaiverView } from "@/components/conflict-waiver-panel";
import { conflictConclusionLabel, litigationStandingLabel, matterCategoryLabel, matterStatusLabel } from "@/lib/enums";
import type { buildIntakeConflictQueries } from "@/lib/approvals/intake-detail";
import { cn, formatDate as fmtDate, formatDateTime } from "@/lib/utils";
import { matterHref } from "@/lib/matters/route";
import { actionErrorMessage } from "@/lib/action-error";
import { CONFLICT_SELF_CHECK_NOTICE } from "@/lib/conflicts/self-check";

type Hit = {
  id: string;
  hitType: string;
  targetType: string;
  targetId: string;
  matchedName: string;
  matchedField: string;
  matchedValue: string;
  matchedRatio: number | null;
  severity: ConflictSeverity;
  reason: string;
  matter: {
    id: string;
    code: string;
    title: string;
    category: MatterCategory;
    status: MatterStatus;
    intakeDate: Date | null;
    canViewMatter: boolean;
    causeText: string | null;
    ownerName: string | null;
    partyRole: PartyRole | null;
    partyStanding: LitigationStanding | null;
  } | null;
};

type SameNameClient = { clientId: string; name: string };
type IdMatchedClient = { clientId: string; name: string; idNumber: string };
type ClientOwnershipNote = { pending?:boolean; clientName: string; matchedField: "name" | "idNumber"; ownerNames: string[]; note: string };
type FirmMemberNote = { memberName: string; matchedField: "name" | "idNumber"; queryRole: string; note: string };

type LatestCheck = {
  id: string;
  conclusion: ConflictConclusion;
  hits: Hit[];
  withdrawnHitCount?: number;
  decidedBy: { id: string; name: string } | null;
  decidedAt: Date | null;
  note: string | null;
  checkedAt: Date;
  sameNameClients: SameNameClient[];
  idMatchedClients: IdMatchedClient[];
  clientOwnershipNotes: ClientOwnershipNote[];
  firmMemberNotes: FirmMemberNote[];
};

type Props = {
  intakeId: string;
  queries: ReturnType<typeof buildIntakeConflictQueries>;
  latestCheck: LatestCheck | null;
  canEditConclusion: boolean;
  canRunCheck?: boolean;
  canUploadWaiver?: boolean;
  canWaive?: boolean;
  /** 具备复核资格但不能签核的原因（如本人是本案承办人） */
  cannotSignReason?: string | null;
  /** 当前用户是本案承办人且为超级管理员：可自签，签核时留痕 */
  selfSign?: boolean;
  waivers?: ConflictWaiverView[];
  waiverDocuments?: { id: string; name: string }[];
  /** 放行门禁状态（与门禁同口径）：须复核的命中、未处理的命中、是否已满足 */
  waiverGate?: { hits: ConflictPendingHit[]; pending: ConflictPendingHit[]; satisfied: boolean } | null;
};

const severityStyle: Record<ConflictSeverity, { color: string; bg: string; label: string }> = {
  BLOCKING: { color: "#B42318", bg: "rgba(220,38,38,0.10)", label: "阻塞" },
  HIGH: { color: "var(--amber)", bg: "var(--amber-bg)", label: "高" },
  MEDIUM: { color: "#96650B", bg: "rgba(217,119,6,0.10)", label: "中" },
  LOW: { color: "#1A7F45", bg: "rgba(101,163,13,0.10)", label: "低" }
};

const partyRoleLabel: Record<PartyRole, string> = {
  CLIENT_PARTY: "委托方",
  OPPOSING_PARTY: "对方",
  THIRD_PARTY: "第三人",
  CO_LITIGANT: "共同诉讼人",
  AGENT: "代理人",
  WITNESS: "证人",
  OTHER: "其他"
};

export function ConflictSection({
  intakeId,
  queries,
  latestCheck,
  canEditConclusion,
  canRunCheck=true,
  canUploadWaiver=false,
  canWaive=false,
  cannotSignReason=null,
  selfSign=false,
  waivers=[],
  waiverDocuments=[],
  waiverGate=null
}: Props) {
  const router = useRouter();
  const awaiting = latestCheck?.clientOwnershipNotes.some(n=>n.pending);
  const [isPending, startTransition] = useTransition();
  const [conclusionNote, setConclusionNote] = useState(latestCheck?.note ?? "");
  const needsHighRiskNote =
    latestCheck?.hits.some((h) => h.severity === "HIGH" || h.severity === "BLOCKING") ?? false;

  function handleRunCheck() {
    if (queries.length === 0) {
      toast.warning("没有可检索的当事人", { description: "请先在收案中添加委托方或对方" });
      return;
    }

    startTransition(async () => {
      try {
        const res = await runCheckAndSave({ intakeId, queries });
        toast.success("冲突检索完成", {
          description: `命中 ${res.hits.length} 条，请逐条核查`
        });
      } catch (err) {
        toast.error("检索失败", {
          description: actionErrorMessage(err)
        });
      }
    });
  }

  function handleSetConclusion(conclusion: ConflictConclusion) {
    if (!latestCheck) return;
    if (conclusion === "DIFFERENT" && needsHighRiskNote && !conclusionNote.trim()) {
      toast.warning("请先补充承接理由", {
        description: "存在高风险或阻塞命中时，需要写明排除理由或书面同意留痕"
      });
      return;
    }
    startTransition(async () => {
      try {
        await setConflictConclusion({
          checkId: latestCheck.id,
          conclusion,
          note: conclusionNote
        });
        toast.success("结论已保存");
      } catch (err) {
        toast.error("保存失败", {
          description: actionErrorMessage(err)
        });
      }
    });
  }

  return (
    <section className="card">
      <div className="panel-head flex-wrap gap-2">
        <div className="min-w-0">
          <div className="panel-title">
            <ShieldCheck className="ic" />
            利益冲突检索
          </div>
          <p className="t-xs t-mute" style={{ marginTop: 2 }}>
            核对正式案件与已送审的待审批收案。草稿、退回补正和拒绝收案不计入当前命中。
          </p>
        </div>

        {canRunCheck && (
          <Button
            onClick={handleRunCheck}
            disabled={isPending}
            size="sm"
            variant={latestCheck ? "secondary" : "default"}
          >
            {isPending ? <Loader2 className="animate-spin" /> : <Search />}
            {latestCheck ? "重新检索" : "运行冲突检索"}
          </Button>
        )}
      </div>
      <div className="panel-body">
      {!latestCheck ? (
        <div className="rounded-md border border-dashed border-border py-8 text-center text-sm text-muted-foreground">
          还未运行冲突检索
        </div>
      ) : (
        <div className="space-y-3">
          {/* 概览 */}
          <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/20 p-2.5 text-[12px]">
            <span className="font-mono text-[11px] text-muted-foreground">
              {formatDateTime(new Date(latestCheck.checkedAt))}
            </span>
            <span className="text-muted-foreground">·</span>
            <span>
              冲突命中{" "}
              <span className="font-mono text-foreground">{latestCheck.hits.length}</span>
            </span>
            <Badge
              variant="outline"
              className={cn(
                "ml-1 text-[10px]",
                latestCheck.conclusion === "SAME_SUBJECT" && "border-destructive/40 text-destructive",
                latestCheck.conclusion === "DIFFERENT" && "border-[#1A7F45]/40 text-[#1A7F45]",
                latestCheck.conclusion === "NEED_INFO" && "border-[var(--amber-line)] text-[var(--amber)]"
              )}
            >
              {latestCheck.note?.startsWith("系统自动标记：")?"未命中（系统自动提示）":conflictConclusionLabel[latestCheck.conclusion]}
            </Badge>
            {latestCheck.decidedBy && !latestCheck.note?.startsWith("系统自动标记：") && (
              <span className="ml-auto text-[11px] text-muted-foreground">
                {latestCheck.decidedBy.name} ·{" "}
                {latestCheck.decidedAt
                  ? formatDate(new Date(latestCheck.decidedAt))
                  : ""}
              </span>
            )}
          </div>

          {/* 客户库同名提示（非冲突） */}
          {latestCheck.sameNameClients.length > 0 && (
            <InfoBar
              icon={<Info className="h-3.5 w-3.5" />}
              tone="info"
              text={`客户库已有 ${latestCheck.sameNameClients.length} 个同名记录（仅提示，非冲突）`}
            >
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {latestCheck.sameNameClients.map((c) => (
                  <Link
                    key={c.clientId}
                    href={`/clients/${c.clientId}`}
                    className="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-0.5 text-[11px] hover:border-primary/40 hover:text-primary"
                  >
                    {c.name}
                    <ExternalLink className="h-2.5 w-2.5" />
                  </Link>
                ))}
              </div>
            </InfoBar>
          )}

          {/* 身份证号一致客户提示（强提示） */}
          {latestCheck.idMatchedClients.length > 0 && (
            <InfoBar
              icon={<AlertTriangle className="h-3.5 w-3.5" />}
              tone="warn"
              text={`身份证 / 信用代码与客户库 ${latestCheck.idMatchedClients.length} 条记录精确匹配，请人工核对是否为同一主体`}
            >
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {latestCheck.idMatchedClients.map((c) => (
                  <Link
                    key={c.clientId}
                    href={`/clients/${c.clientId}`}
                    className="inline-flex items-center gap-1 rounded border border-[var(--amber-line)] bg-[var(--amber-bg)] px-2 py-0.5 text-[11px] text-[var(--amber)] hover:bg-[var(--amber-bg)]"
                  >
                    {c.name} <span className="font-mono opacity-60">{c.idNumber}</span>
                    <ExternalLink className="h-2.5 w-2.5" />
                  </Link>
                ))}
              </div>
            </InfoBar>
          )}

          {/* 本所成员同名提示（非阻断，须核对是否同一人；证件级命中已列为上方冲突） */}
          {latestCheck.firmMemberNotes.length > 0 && (
            <InfoBar
              icon={<AlertTriangle className="h-3.5 w-3.5" />}
              tone="warn"
              text={`检索主体与本所成员同名（${latestCheck.firmMemberNotes.length} 项），须核对是否同一人，非自动阻断`}
            >
              <div className="mt-1.5 space-y-1">
                {latestCheck.firmMemberNotes.map((n, i) => (
                  <p key={i} className="text-[11px] text-foreground/85">
                    {n.note}
                  </p>
                ))}
              </div>
            </InfoBar>
          )}

          {/* 所内业务协调 */}
          {latestCheck.clientOwnershipNotes.length > 0 && (
            <InfoBar
              icon={<Info className="h-3.5 w-3.5" />}
              tone={awaiting?"warn":"info"}
              text={`所内承办关系（${latestCheck.clientOwnershipNotes.length} 项）`}
            >
              <div className="mt-1.5 space-y-1">
                {awaiting && <button type="button" className="btn btn-secondary btn-sm" onClick={()=>router.refresh()}>刷新协调进度</button>}
                {latestCheck.clientOwnershipNotes.map((n, i) => (
                  <p key={i} className="text-[11px] text-foreground/85">{n.note}</p>
                ))}
              </div>
            </InfoBar>
          )}

          {/* 近亲属 / 利害关系自查固定提醒（纯静态，非阻断） */}
          <InfoBar
            icon={<Info className="h-3.5 w-3.5" />}
            tone="info"
            text={CONFLICT_SELF_CHECK_NOTICE}
          />

          {!!latestCheck.withdrawnHitCount && (
            <p className="text-xs text-muted-foreground">原检索中有 {latestCheck.withdrawnHitCount} 条收案命中已不在原送审轮次。转为正式案件的，送审时按案件重新核对。</p>
          )}
          {/* 冲突命中列表 */}
          {latestCheck.hits.length === 0 ? (
            <div className="rounded-md border border-[#1A7F45]/30 bg-[#1A7F45]/10 p-3 text-sm">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-[#1A7F45]" />
                <span className="text-foreground">当前无有效命中，仍须结合实际主体关系核查</span>
              </div>
            </div>
          ) : (
            <ul className="space-y-2">
              {latestCheck.hits.map((h) => (
                <HitCard key={h.id} hit={h} />
              ))}
            </ul>
          )}

          {/* 冲突放行复核：门禁口径的须复核命中（已结案 / 归档满一年的案件命中除外） */}
          {latestCheck && (waiverGate ? waiverGate.hits.length > 0 : needsHighRiskNote) && (
            <ConflictWaiverPanel
              checkId={latestCheck.id}
              highRisk
              waivers={waivers}
              canWaive={canWaive}
              selfSign={selfSign}
              cannotSignReason={cannotSignReason}
              pendingHits={waiverGate?.pending}
              satisfied={waiverGate?.satisfied}
              documents={waiverDocuments}
              uploadTarget={canUploadWaiver ? { intakeId } : undefined}
            />
          )}

          {/* 结论 */}
          {canEditConclusion && (
            <div className="rounded-md border border-border bg-background p-3">
              <div className="mb-2 flex items-center gap-2">
                <HelpCircle className="h-3.5 w-3.5 text-muted-foreground" />
                <h3 className="text-[13px] font-medium">标记结论</h3>
              </div>
              <Textarea
                value={conclusionNote}
                onChange={(e) => setConclusionNote(e.target.value)}
                placeholder="补充说明（如：经核对确认非同一主体；或已披露风险并取得书面同意）"
                rows={2}
                className="mb-2 text-[12px]"
              />
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleSetConclusion("SAME_SUBJECT")}
                  disabled={isPending}
                  className="text-destructive border-destructive/40 hover:bg-destructive/10"
                >
                  有冲突（不承接）
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleSetConclusion("DIFFERENT")}
                  disabled={isPending || awaiting}
                  className="border-[#1A7F45]/40 text-[#1A7F45] hover:bg-[#1A7F45]/10"
                >
                  可承接
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleSetConclusion("NEED_INFO")}
                  disabled={isPending}
                >
                  信息不足，待补充
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
      </div>
    </section>
  );
}

function InfoBar({
  icon,
  tone,
  text,
  children
}: {
  icon: React.ReactNode;
  tone: "info" | "warn";
  text: string;
  children?: React.ReactNode;
}) {
  const colors =
    tone === "warn"
      ? { border: "border-[var(--amber-line)]", bg: "bg-[var(--amber-bg)]", text: "text-[var(--amber)]" }
      : { border: "border-[var(--blue-line)]", bg: "bg-[var(--blue-bg)]", text: "text-[var(--blue)]" };
  return (
    <div className={cn("rounded-md border p-2.5 text-[12px]", colors.border, colors.bg)}>
      <div className={cn("flex items-center gap-1.5 font-medium", colors.text)}>
        {icon}
        {text}
      </div>
      {children}
    </div>
  );
}

function HitCard({ hit }: { hit: Hit }) {
  const style = severityStyle[hit.severity];
  const m = hit.matter;
  const causeOrCategory = m ? (m.causeText ?? matterCategoryLabel[m.category]) : "—";
  const matterContent = m ? (
    <>
      <div className="flex items-center gap-2 text-[12px]">
        <Briefcase className="h-3.5 w-3.5 text-muted-foreground" />
        <span className="font-mono text-[11px] text-muted-foreground">{m.code}</span>
        <span className="truncate font-medium">{m.title}</span>
        {m.canViewMatter && (
          <ExternalLink className="ml-auto h-3 w-3 text-muted-foreground transition-colors group-hover:text-primary" />
        )}
      </div>
      <div className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        <Field label="系统收案">{formatDate(m.intakeDate)}</Field>
        <Field label="当前状态">{matterStatusLabel[m.status]}</Field>
        <Field label="案由/类型">{causeOrCategory}</Field>
        <Field label="主办律师">{m.ownerName ?? "—"}</Field>
        <Field label="命中当事人">
          {hit.matchedName}{" "}
          <span className="text-foreground/70">
            ({m.partyRole ? partyRoleLabel[m.partyRole] : "—"}
            {m.partyStanding ? ` · ${litigationStandingLabel[m.partyStanding]}` : ""})
          </span>
        </Field>
        <Field label="证件号">
          {hit.matchedField === "idNumber" ? (
            <span className="font-mono">{hit.matchedValue}</span>
          ) : (
            "—"
          )}
        </Field>
      </div>
    </>
  ) : null;
  return (
    <li
      className="rounded-md border p-3"
      style={{
        borderColor: `${style.color}40`,
        backgroundColor: style.bg
      }}
    >
      {/* 头：严重度 + 命中字段 */}
      <div className="flex items-center gap-2 text-[11px]">
        <span
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium"
          style={{ color: style.color, background: `${style.color}1A` }}
        >
          <AlertTriangle className="h-3 w-3" />
          {style.label}
        </span>
        <span className="text-muted-foreground">
          {hit.hitType === "FIRM_MEMBER" ? "本所成员 · 证件级命中" : hit.matchedField === "idNumber" ? "证件号一致" : hit.matchedRatio === 1 ? "姓名一致" : "姓名相似"}
        </span>
        {hit.matchedRatio !== null && hit.matchedRatio < 1 && (
          <span className="font-mono text-[10px] text-muted-foreground">
            {(hit.matchedRatio * 100).toFixed(0)}%
          </span>
        )}
      </div>

      {/* 主：案件信息 */}
      {m ? (
        m.canViewMatter ? (
          <Link
            href={matterHref({ id: m.id, internalCode: m.code })}
            className="group mt-2 block rounded p-1 -mx-1 transition-colors hover:bg-black/[0.035]"
          >
            {matterContent}
          </Link>
        ) : (
          <div className="mt-2 px-1">
            {matterContent}
          </div>
        )
      ) : (
        <p className="mt-2 text-[12px] text-muted-foreground">{hit.reason}</p>
      )}
    </li>
  );
}

function formatDate(value: Date | string | null) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return fmtDate(date);
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-1.5">
      <span className="shrink-0 text-muted-foreground/70">{label}：</span>
      <span className="truncate text-foreground/85">{children}</span>
    </div>
  );
}

