"use client";

/**
 * 工作区「冲突预检」（2026-09-14 用户确认）：
 * 律师在收案前自行检索本所系统中是否有相关记录，只为了解情况——不经审批、不出检索结论，
 * 也不能被收案引用。正式冲突检索在收案时自动进行，由收案详情出结论、收案审批核查。
 *
 * 页面职责是「全面展示」：按检索主体分组，逐个列出命中的历史案件与在办收案、命中方式
 * （名称相同 / 名称相似 / 证件一致）、对方在该案中的角色与风险提示；未命中主体单列并声明不等于无冲突。
 * 最小披露：案件只显示编号、名称、主办、状态、角色；在办收案只显示名称、原主办、送审时间、状态、角色。
 */
import { useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Briefcase, FileClock, Info, Loader2, Plus, Search, ShieldAlert, ShieldCheck, TriangleAlert, Users, X } from "lucide-react";
import type { ConflictSeverity, MatterCategory, MatterStatus, PartyRole, LitigationStanding } from "@prisma/client";
import { runCheckAndSave } from "@/server/conflicts/actions";
import { matterHref } from "@/lib/matters/route";
import { intakeStatusLabel, litigationStandingLabel, matterCategoryLabel, matterStatusLabel } from "@/lib/enums";
import { PageHeader } from "@/components/patterns/moan";
import { cn, formatDate, formatDateTime } from "@/lib/utils";
import { shMonthDayTime } from "@/lib/ui/sh-time";
import { actionErrorMessage } from "@/lib/action-error";
import { CONFLICT_SELF_CHECK_NOTICE } from "@/lib/conflicts/self-check";

type QueryRole = PartyRole;
type QueryRow = { key: string; role: QueryRole; name: string; idNumber: string; formerNamesText: string; editing: boolean };

type HitResult = {
  queryIndex: number;
  targetRef: number;
  coordinationRequired?: boolean;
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
  matterInfo: {
    matterId?: string;
    summary?: Omit<import("@/server/matters/summary").MatterSummary, "id">;
    restricted?: boolean; canViewMatter: boolean;
    internalCode: string;
    title: string;
    category: MatterCategory;
    status: MatterStatus;
    intakeDate: string | null;
    causeText: string | null;
    ownerName: string | null;
    partyRole: PartyRole;
    partyStanding: LitigationStanding | null;
  } | null;
  intakeInfo: {
    title: string;
    status: keyof typeof intakeStatusLabel;
    receivedAt: string;
    submittedAt?: string | null;
    registrantName: string | null;
    partyRole: PartyRole;
    partyStanding: LitigationStanding | null;
  } | null;
};

const ROLE_OPTS: { value: QueryRole; label: string; badge: string; logo: string }[] = [
  { value: "CLIENT_PARTY", label: "拟委托方", badge: "b-teal", logo: "var(--navy)" },
  { value: "OPPOSING_PARTY", label: "对方", badge: "b-slate", logo: "var(--slate)" },
  { value: "THIRD_PARTY", label: "第三人", badge: "b-slate", logo: "#33989B" }
];
const roleMeta = (role: QueryRole) => ROLE_OPTS.find((o) => o.value === role) ?? ROLE_OPTS[1];

const HIT_ROLE: Record<string, string> = {
  CLIENT_PARTY: "委托方", OPPOSING_PARTY: "对方当事人", THIRD_PARTY: "第三人",
  CO_LITIGANT: "共同诉讼人", AGENT: "代理人", WITNESS: "证人", OTHER: "其他"
};

/** 风险提示用业务语言表达，只是系统按角色组合给出的关注程度，不是结论 */
const SEVERITY_META: Record<ConflictSeverity, { label: string; badge: string; rank: number }> = {
  BLOCKING: { label: "重点关注", badge: "b-red", rank: 3 },
  HIGH: { label: "高风险提示", badge: "b-red", rank: 2 },
  MEDIUM: { label: "需核实", badge: "b-amber", rank: 1 },
  LOW: { label: "一般提示", badge: "b-slate", rank: 0 }
};

const matchKind = (h: HitResult) => (h.matchedField === "idNumber" ? "证件一致" : h.matchedRatio !== null && h.matchedRatio < 1 ? "名称相似" : "名称相同");
let seq = 0;
const newKey = () => `q${++seq}`;
const emptyRow = (role: QueryRole, name = ""): QueryRow => ({ key: newKey(), role, name, idNumber: "", formerNamesText: "", editing: true });
const splitFormerNames = (raw: string, currentName: string): string[] => {
  const cur = currentName.trim();
  return [...new Set(raw.split(/[、，,;；/\n]+/).map((s) => s.trim()).filter((s) => s.length > 0 && s !== cur))];
};

type TargetGroup = { key: string; hits: HitResult[]; top: HitResult };
type SubjectResult = { query: QueryRow; targets: TargetGroup[] };

type ClientOwnershipNote = { pending?:boolean; clientName: string; matchedField: "name" | "idNumber"; ownerNames: string[]; note: string };
type FirmMemberNote = { memberName: string; matchedField: "name" | "idNumber"; queryRole: string; note: string };

/** 查询行和目标编号仅在本次预检内有效，姓名、曾用名和标题都可能重复。 */
function groupBySubject(queries: QueryRow[], hits: HitResult[]): SubjectResult[] {
  return queries.map((q, index) => {
    const own = hits.filter(h=>h.queryIndex===index);
    const byTarget = new Map<string, HitResult[]>();
    for (const h of own) {
      const key = `${h.targetType}:${h.targetRef}:${h.matchedName}`;
      byTarget.set(key, [...(byTarget.get(key) ?? []), h]);
    }
    const targets = [...byTarget.entries()]
      .map(([key, list]) => ({ key, hits: list, top: [...list].sort((a, b) => SEVERITY_META[b.severity].rank - SEVERITY_META[a.severity].rank)[0] }))
      .sort((a, b) => SEVERITY_META[b.top.severity].rank - SEVERITY_META[a.top.severity].rank);
    return { query: q, targets };
  });
}

export function ConflictsViewV4({ prefillName = "" }: { prefillName?: string }) {
  const router = useRouter();
  const [queries, setQueries] = useState<QueryRow[]>(() => [emptyRow("CLIENT_PARTY", prefillName), emptyRow("OPPOSING_PARTY")]);
  const [results, setResults] = useState<HitResult[] | null>(null);
  const [ownershipNotes, setOwnershipNotes] = useState<ClientOwnershipNote[]>([]);
  const [memberNotes, setMemberNotes] = useState<FirmMemberNote[]>([]);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const [searchedQueries, setSearchedQueries] = useState<QueryRow[]>([]);
  const [pending, startTransition] = useTransition();

  const hits = useMemo(() => results ?? [], [results]);
  const subjects = useMemo(() => groupBySubject(searchedQueries, hits), [searchedQueries, hits]);
  const hitSubjects = subjects.filter((s) => s.targets.length > 0);
  const noHitSubjects = subjects.filter((s) => s.targets.length === 0);
  const matterCount = new Set(hits.filter((h) => h.targetType === "Matter").map((h) => h.targetRef)).size;
  const intakeCount = new Set(hits.filter((h) => h.targetType === "Intake").map((h) => h.targetRef)).size;
  const attention = hits.filter((h) => h.coordinationRequired || h.severity === "BLOCKING" || h.severity === "HIGH").length;

  const version = useRef(0);
  const [changed,setChanged] = useState(false);
  function invalidate(){
    version.current++;
    if (results !== null || pending) setChanged(true);
    setResults(null);
    setOwnershipNotes([]);
    setMemberNotes([]);
    setSearchedQueries([]);
    setCheckedAt(null);
  }
  function update(key: string, patch: Partial<QueryRow>) {
    if (patch.name!==undefined || patch.role!==undefined || patch.idNumber!==undefined || patch.formerNamesText!==undefined) invalidate();
    setQueries((qs) => qs.map((q) => (q.key === key ? { ...q, ...patch } : q)));
  }

  function reset() {
    version.current++;
    setChanged(false);
    setQueries([emptyRow("CLIENT_PARTY"), emptyRow("OPPOSING_PARTY")]);
    setResults(null);
    setOwnershipNotes([]);
    setMemberNotes([]);
    setSearchedQueries([]);
    setCheckedAt(null);
  }

  function run() {
    const valid = queries.filter((q) => q.name.trim() || q.idNumber.trim() || splitFormerNames(q.formerNamesText, q.name).length > 0);
    if (valid.length === 0) {
      toast.warning("请至少填写一个主体的名称或证件号");
      return;
    }
    const submitted=++version.current;
    startTransition(async () => {
      try {
        const res = await runCheckAndSave({
          queries: valid.map((q) => {
            const formerNames = splitFormerNames(q.formerNamesText, q.name);
            return {
              role: q.role,
              name: q.name.trim() || formerNames[0] || "",
              idNumber: q.idNumber.trim() || undefined,
              ...(formerNames.length > 0 ? { formerNames } : {})
            };
          })
        });
        if (submitted!==version.current) return;
        setChanged(false);
        const list = (res?.hits ?? []) as unknown as HitResult[];
        setResults(list);
        setOwnershipNotes((res?.clientOwnershipNotes ?? []) as ClientOwnershipNote[]);
        setMemberNotes((res?.firmMemberNotes ?? []) as FirmMemberNote[]);
        setCheckedAt(new Date());
        setSearchedQueries(valid.map((q) => ({ ...q, editing: false })));
        setQueries((qs) => qs.map((q) => ({ ...q, editing: false })));
        toast.success(list.length ? `预检完成，共 ${list.length} 条相关记录` : "预检完成，系统中未发现相关记录");
        router.refresh();
      } catch (err) {
        if (submitted!==version.current) return;
        toast.error("检索失败", { description: actionErrorMessage(err) });
      }
    });
  }

  const hasRun = results !== null;

  return (
    <div className="mo-conflict">
      <PageHeader
        title="冲突预检"
        sub={
          <>
            收案前先查一查本所系统里有没有相关记录，仅供自己了解情况：<b style={{ fontFamily: "inherit", color: "var(--t-primary)" }}>不需要审批，也不出检索结论。</b>
            正式的利益冲突检索在登记收案时自动进行，并随收案审批核查。
          </>
        }
      />

      {/* 检索主体 */}
      <div className="card" style={{ marginBottom: 16 }}>
        <div className="panel-head">
          <div className="panel-title">
            <Search className="ic" />
            检索主体 <span className="badge b-white" style={{ marginLeft: 2 }}>{queries.length}</span>
          </div>
        </div>

        {queries.map((q) => {
          const meta = roleMeta(q.role);
          return (
            <div key={q.key} className="subject">
              <div className="sub-logo" style={{ background: meta.logo }}>{(q.name || "?").trim().charAt(0) || "?"}</div>
              <div style={{ flex: 1, minWidth: 0 }}>
                {q.editing ? (
                  <div className="space-y-2">
                    <div className="grid gap-2.5 md:grid-cols-[auto_1fr_1fr]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {ROLE_OPTS.map((o) => (
                          <button key={o.value} type="button" aria-pressed={q.role === o.value} onClick={() => update(q.key, { role: o.value })} className={cn("badge cursor-pointer", q.role === o.value ? o.badge : "b-white")} style={{ height: 26, padding: "0 10px" }}>
                            {o.label}
                          </button>
                        ))}
                      </div>
                      <input value={q.name} onChange={(e) => update(q.key, { name: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") run(); }} placeholder={q.role === "CLIENT_PARTY" ? "拟委托方姓名 / 单位现名" : "对方或相关方姓名 / 单位现名"} aria-label="主体名称" className="input" style={{ height: 32 }} />
                      <input value={q.idNumber} onChange={(e) => update(q.key, { idNumber: e.target.value.toUpperCase().replace(/\s+/g, "") })} onKeyDown={(e) => { if (e.key === "Enter") run(); }} placeholder="身份证 / 统一社会信用代码（选填，同码自动串联更名记录）" aria-label="证件号码" className="input font-mono" style={{ height: 32 }} />
                    </div>
                    <input value={q.formerNamesText} onChange={(e) => update(q.key, { formerNamesText: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") run(); }} placeholder="企业曾用名（选填，多个曾用名用顿号「、」或逗号分隔）" aria-label="企业曾用名" className="input text-xs" style={{ height: 30 }} />
                  </div>
                ) : (
                  <>
                    <div className="sub-name">
                      {q.name || <span className="t-faint">未填写名称</span>}
                      <span className={cn("badge", meta.badge)}>{meta.label}</span>
                    </div>
                    <div className="sub-fields">
                      <div className="sub-field">
                        <span className="k">证件 / 信用代码</span>
                        {q.idNumber ? (
                          <span className="v">{q.idNumber}</span>
                        ) : (
                          <span className="t-xs t-faint">未填写 · 仅按名称检索，补充证件可精确比对</span>
                        )}
                      </div>
                      {splitFormerNames(q.formerNamesText, q.name).length > 0 ? (
                        <div className="sub-field">
                          <span className="k">曾用名</span>
                          <span className="v">{splitFormerNames(q.formerNamesText, q.name).join("、")}</span>
                        </div>
                      ) : null}
                    </div>
                  </>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => update(q.key, { editing: !q.editing })}>
                  {q.editing ? "完成" : "修改"}
                </button>
                {queries.length > 1 ? (
                  <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label="移除该主体" onClick={() => {invalidate();setQueries((qs) => qs.filter((x) => x.key !== q.key));}}>
                    <X />
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}

        <div className="subject" style={{ borderTop: "1px dashed var(--bd-subtle)" }}>
          <button type="button" className="btn btn-ghost btn-sm" style={{ border: "1px dashed var(--bd-default)", width: "100%", justifyContent: "center", height: 38 }} onClick={() => {invalidate();setQueries((qs) => [...qs, emptyRow("OPPOSING_PARTY")]);}}>
            <Plus />
            添加检索主体（自然人 / 机构）
          </button>
        </div>

        <div className="run-bar" style={{ padding: "0 16px 16px" }}>
          <button type="button" className="btn btn-primary" onClick={run} disabled={pending}>
            {pending ? <Loader2 className="animate-spin" /> : <Search />}
            {hasRun ? "重新预检" : "开始预检"}
          </button>
          <button type="button" className="btn btn-secondary" onClick={reset}>清空重填</button>
          <span className="run-note">
            <Info className="h-3.5 w-3.5" />
            检索范围：历史案件当事人 · 客户档案关联案件 · 已送审且仍待审批的收案
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="min-w-0">
          {!hasRun ? (
            <div className="card">
              <div className="empty">
                <div className="empty-ic"><ShieldCheck /></div>
                <div className="mo-empty-title">{changed?"检索条件已变化，请重新预检":"填写主体后开始预检"}</div>
                <div className="mo-empty-desc">按名称与证件号码比对本所的历史案件、客户档案和在办收案，按主体逐个列出相关记录，方便在收案前掌握情况。</div>
              </div>
            </div>
          ) : (
            <>
              <div className="risk-strip" style={{ marginTop: 0 }}>
                <div className="card risk-cell">
                  <div className="risk-ic" style={{ background: "var(--teal-soft)", color: "var(--teal-deep)" }}><Users /></div>
                  <div><div className="rn">{hitSubjects.length}<span className="t-xs t-mute" style={{ fontFamily: "inherit", fontWeight: 500 }}> / {subjects.length}</span></div><div className="rl">有相关记录的主体</div></div>
                </div>
                <div className="card risk-cell">
                  <div className="risk-ic" style={{ background: "var(--slate-bg)", color: "var(--slate)" }}><Briefcase /></div>
                  <div><div className="rn" style={{ color: matterCount ? undefined : "var(--t-faint)" }}>{matterCount}</div><div className="rl">涉及历史案件</div></div>
                </div>
                <div className="card risk-cell">
                  <div className="risk-ic" style={{ background: "var(--amber-bg)", color: "var(--amber)" }}><FileClock /></div>
                  <div><div className="rn" style={{ color: intakeCount ? "var(--amber)" : "var(--t-faint)" }}>{intakeCount}</div><div className="rl">涉及待审批收案</div></div>
                </div>
                <div className="card risk-cell" style={attention ? { borderColor: "var(--red-line)" } : undefined}>
                  <div className="risk-ic" style={{ background: "var(--red-bg)", color: "var(--red)" }}><TriangleAlert /></div>
                  <div><div className="rn" style={{ color: attention ? "var(--red)" : "var(--t-faint)" }}>{attention}</div><div className="rl">需协调或重点复核</div></div>
                </div>
              </div>

              {hasRun && (
                <div className="card" style={{ marginBottom: 16 }}>
                  <div className="panel-head">
                    <div className="panel-title" style={{ fontSize: 13 }}>
                      <ShieldAlert className="ic" />
                      所内提示 <span className="t-xs t-mute" style={{ fontWeight: 500 }}>按拟主办及双方立场核对</span>
                    </div>
                  </div>
                  <div className="panel-body space-y-2" style={{ paddingTop: 10 }}>
                    <p className="text-[11.5px] text-[var(--t-secondary)]">{CONFLICT_SELF_CHECK_NOTICE}</p>
                    {memberNotes.length > 0 && (
                      <div className="rounded-md border border-[var(--amber-line)] bg-[var(--amber-bg)] p-2.5 text-[12px]">
                        <div className="flex items-center gap-1.5 font-medium text-[var(--amber)]">
                          <TriangleAlert className="h-3.5 w-3.5" />
                          检索主体疑似本所成员本人（{memberNotes.length} 项），须核对是否本人利害关系
                        </div>
                        <div className="mt-1.5 space-y-1">
                          {memberNotes.map((n, i) => (
                            <p key={i} className="text-[11.5px] text-[var(--t-secondary)]">
                              {n.note}
                              <span className="ml-1 t-faint">（{n.matchedField === "idNumber" ? "证件号一致" : "同名，需核对"}）</span>
                            </p>
                          ))}
                        </div>
                      </div>
                    )}
                    {ownershipNotes.length > 0 && (
                      <div className={cn("rounded-md border p-3 text-sm",ownershipNotes.some(n=>n.pending)?"border-[var(--amber-line)] bg-[var(--amber-bg)]":"border-border")}>
                        <div className="flex items-center gap-1.5 font-medium text-foreground">
                          <Users className="h-3.5 w-3.5" />
                          承办关系 · {ownershipNotes.filter(n=>n.pending).length} 项需协调
                        </div>
                        <div className="mt-1.5 space-y-1">
                          {ownershipNotes.map((n, i) => (
                            <p key={i} className="text-[13px] text-foreground">{n.note}</p>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {hitSubjects.map((s) => (
                <SubjectCard key={s.query.key} subject={s} />
              ))}

              <div className="card">
                <div className="panel-head">
                  <div className="panel-title" style={{ fontSize: 13 }}>
                    未发现相关记录的主体 <span className="t-xs t-mute" style={{ fontWeight: 500 }}>{noHitSubjects.length}</span>
                  </div>
                </div>
                {noHitSubjects.length === 0 ? (
                  <div className="nomatch-row t-xs t-mute">每个检索主体都有相关记录，详见上方。</div>
                ) : (
                  noHitSubjects.map(({ query: q }) => (
                    <div key={q.key} className="nomatch-row">
                      <span className="dot dot-slate" />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="truncate" style={{ fontSize: 12.5, fontWeight: 600 }}>
                          {q.name || q.idNumber}（{roleMeta(q.role).label}）
                        </div>
                        <div className="t-xs t-mute" style={{ marginTop: 1 }}>历史案件、客户档案与在办收案中均未发现</div>
                      </div>
                      <span className="badge b-white">未发现</span>
                    </div>
                  ))
                )}
                <div className="disclaimer">
                  <Info className="h-3.5 w-3.5 shrink-0" style={{ marginTop: 2 }} />
                  <span>未发现仅表示系统登记的记录里没有匹配，<b>不等于确认无冲突</b>：别名、关联公司、未录入系统的代理关系仍需自行核实。正式收案时系统会重新检索，并由审批人核查。</span>
                </div>
              </div>
            </>
          )}
        </div>

        <div className="flex flex-col gap-3.5">
          <div className="card">
            <div className="panel-head">
              <div className="panel-title" style={{ fontSize: 13 }}>本次预检</div>
              {checkedAt ? <span className="badge b-teal" style={{ fontSize: 10 }}>{shMonthDayTime(checkedAt)}</span> : <span className="badge b-white" style={{ fontSize: 10 }}>未开始</span>}
            </div>
            <div className="panel-body space-y-1.5 text-[12px]" style={{ paddingTop: 10 }}>
              <div className="flex justify-between"><span className="t-mute">检索主体</span><span>{hasRun ? searchedQueries.length : queries.filter((q) => q.name.trim() || q.idNumber.trim()).length} 个</span></div>
              <div className="flex justify-between"><span className="t-mute">填写证件</span><span>{(hasRun ? searchedQueries : queries).filter((q) => q.idNumber.trim()).length} 个</span></div>
              <div className="flex justify-between"><span className="t-mute">相关记录</span><span>{hasRun ? `${hits.length} 条` : "—"}</span></div>
            </div>
          </div>

          <div className="side-note">
            <ShieldAlert />
            <span>
              预检最小披露：案件只显示<b>编号、名称、主办、状态、角色</b>；在办收案只显示<b>名称、原主办、送审时间、状态、角色</b>。案件正文与材料不因预检开放。每次预检写入审计日志。
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

function SubjectCard({ subject }: { subject: SubjectResult }) {
  const { query: q, targets } = subject;
  const meta = roleMeta(q.role);
  const worst = targets[0]?.top.severity;
  return (
    <div className={cn("card hit-card", worst === "BLOCKING" || worst === "HIGH" ? "blocking" : worst === "MEDIUM" ? "medium" : undefined)}>
      <div className="hit-head">
        <div className="sub-logo" style={{ background: meta.logo, width: 30, height: 30, fontSize: 13 }}>{q.name.trim().charAt(0) || "?"}</div>
        <div className="min-w-0 flex-1">
          <div className="hit-title flex flex-wrap items-center gap-2">
            <span className="truncate">{q.name || q.idNumber}</span>
            <span className={cn("badge", meta.badge)}>{meta.label}</span>
          </div>
          <div className="hit-meta">相关记录 {targets.length} 处 · {[...new Set(targets.flatMap((t) => t.hits.map(matchKind)))].join(" / ")}</div>
        </div>
      </div>
      {targets.map((t) => (
        <TargetRow key={t.key} target={t} />
      ))}
    </div>
  );
}

function TargetRow({ target }: { target: TargetGroup }) {
  const { top, hits } = target;
  const sev = hits.some(h=>h.coordinationRequired) && top.severity==="LOW" ? {label:"所内业务冲突",badge:"b-amber"} : SEVERITY_META[top.severity];
  // 本所成员证件级命中（targetType=User）：正式 BLOCKING 冲突，无案件/收案档案可展示
  if (top.targetType === "User") {
    return (
      <div className="hit-match" style={{ borderBottom: "none", display: "block" }}>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="badge shrink-0 b-red">本所成员</span>
          <span className="min-w-0 truncate text-[13px] font-semibold">{top.matchedName}</span>
          <span className={cn("badge ml-auto shrink-0", sev.badge)}><span className="bdot" />{sev.label}</span>
        </div>
        <div className="mt-1.5 text-[12px]">{top.reason}</div>
        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] t-faint">
          <span className="inline-flex items-center gap-1"><Info className="h-3 w-3" />本所成员为当事人构成不能代理冲突，须人工复核决定，未排除冲突前不能转正式案件</span>
        </div>
      </div>
    );
  }
  const m = top.matterInfo;
  const it = top.intakeInfo;
  const role = m ?? it;
  const roleText = role ? (role.partyStanding ? `${HIT_ROLE[role.partyRole] ?? "当事人"} · ${litigationStandingLabel[role.partyStanding]}` : HIT_ROLE[role.partyRole] ?? "当事人") : null;
  const href = m?.canViewMatter && m.matterId ? matterHref({ id: m.matterId, internalCode: m.internalCode }) : null;
  const idHit = hits.find((h) => h.matchedField === "idNumber");
  return (
    <div className="hit-match" style={{ borderBottom: "none", display: "block" }}>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={cn("badge shrink-0", m ? "b-white" : "b-amber")}>{m ? "历史案件" : "在办收案"}</span>
        {m?.restricted && <span className="badge b-slate">受限</span>}
        <span className="min-w-0 truncate text-[13px] font-semibold">{m ? `${m.internalCode} · ${m.title}` : it?.title ?? top.matchedName}</span>
        <span className={cn("badge ml-auto shrink-0", sev.badge)}><span className="bdot" />{sev.label}</span>
      </div>
      <div className="mt-1.5 grid grid-cols-1 gap-x-4 gap-y-1 text-[12px] sm:grid-cols-2">
        <div><span className="t-mute">命中方式　</span>{[...new Set(hits.map(matchKind))].join("、")}{idHit ? <span className="ml-1 font-mono text-[11px] t-mute">{idHit.matchedValue}</span> : null}</div>
        <div><span className="t-mute">命中主体　</span>「{top.matchedName}」在该{m ? "案" : "收案"}中为 <b>{roleText}</b></div>
        {m ? (
          <>
            {m.summary && <>
              <div>所案号　{m.summary.firmCaseNo}</div><div>法院案号　{m.summary.caseNumbers.join("、") || "—"}</div>
              <div>经办律师　{m.summary.lawyers.join("、") || "—"}</div><div>团队　{m.summary.teams.join("、") || "—"}</div>
              <div>客户　{m.summary.clients.join("、") || "—"}</div><div>对方　{m.summary.opponents.join("、") || "—"}</div>
            </>}
            <div><span className="t-mute">主办律师　</span>{m.ownerName ?? "—"}</div>
            <div><span className="t-mute">案件状态　</span>{matterStatusLabel[m.status]}{m.intakeDate ? ` · 收案 ${formatDate(m.intakeDate)}` : ""}</div>
            <div className="sm:col-span-2"><span className="t-mute">案由 / 类别　</span>{m.causeText ?? matterCategoryLabel[m.category]}</div>
          </>
        ) : it ? (
          <>
            <div><span className="t-mute">原主办　　</span>{it.registrantName ?? "—"}</div>
            <div><span className="t-mute">收案状态　</span>{intakeStatusLabel[it.status]} · {it.submittedAt ? formatDateTime(it.submittedAt)+" 送审" : "送审时间未记录"}</div>
          </>
        ) : null}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] t-faint">
        {href ? (
          <Link href={href} className="btn btn-ghost btn-sm">查看案件</Link>
        ) : (
          <span className="inline-flex items-center gap-1"><Info className="h-3 w-3" />{m ? "你不是该案成员，如需了解请联系主办律师" : "收案内容不因预检开放，如需了解请联系登记人"}</span>
        )}
      </div>
    </div>
  );
}

