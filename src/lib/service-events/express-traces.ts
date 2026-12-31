/**
 * 第4步（阶段二）：快递轨迹线索解析（纯函数，无数据库依赖）。
 *
 * 铁律（设计稿「回执台账与期限」「迁移草案」）：
 * - 取轨迹时间（tracesJson 中的签收 / 揽收时间）及快照，严禁取刷新时间（lastUpdateAt）；
 * - 签收仅作线索（核验状态为未核验，草稿一律 PENDING）；
 * - 退签 / 退回 / 拒收识别：不得按签收或交邮生成期限，刷新变更为退签时触发待复核。
 */
import type { TraceSnapshotItem } from "./vocab";

const MAX_SNAPSHOT_TRACES = 30;
const RETURN_STATE_SET = new Set(["退签", "退回", "拒收", "已退回", "退件", "已拒收"]);
const RETURN_DESC_RE = /退签|退回|拒收|退件|原路返回/;
const SIGNED_DESC_RE = /签收|妥投|已取件|送达成功|已代收/;
function signed(desc: string) {
  return SIGNED_DESC_RE.test(desc) && !/未(?:被|完成|能)?签收|未妥投|未能|未成功|待签收|待取件|请.{0,10}签收|验货后签收|签收失败|签收异常|签收码|拒签|退签|退回|拒收/.test(desc);
}
const PICKUP_DESC_RE = /揽收|揽件|已揽|收寄|已收件|快件已由.*揽/;
const SIGNER_PATTERNS = [
  /签收人[：:\s]*([^\s，,。；;）)\]]{1,40})/,
  /由[【\[（(]?([^\s，,。；;】\]）)]{1,40})[】\]）)]?(?:代为)?签收/
];

/**
 * 解析物流轨迹时间字符串（无时区时按中国大陆 +08:00 解释）。
 * 支持 "YYYY-MM-DD HH:mm:ss"、"YYYY-MM-DD HH:mm"、"YYYY/MM/DD HH:mm(:ss)"、"YYYY-MM-DD" 及带时区 ISO。
 */
export function parseTraceInstant(raw: string | null | undefined): Date | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)) {
    const day = /^(\d{4}-\d{2}-\d{2})[ T]/.exec(s)?.[1];
    if (!day || !parseTraceInstant(day)) return null;
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const normalized = s.replace(/\//g, "-");
  const full = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/.exec(normalized);
  if (!full) return null;
  const [, y, m, d, hh = "00", mm = "00", ss = "00"] = full;
  const mo = Number(m), da = Number(d), h = Number(hh), mi = Number(mm), se = Number(ss);
  if (mo < 1 || mo > 12 || da < 1 || da > 31 || h > 23 || mi > 59 || se > 59) return null;
  const iso = `${y}-${String(mo).padStart(2, "0")}-${String(da).padStart(2, "0")}T${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}:${String(se).padStart(2, "0")}+08:00`;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime()) || new Date(parsed.getTime() + 8 * 3600000).toISOString().slice(0, 10) !== iso.slice(0, 10)) return null;
  return parsed;
}

/** 归一 ExpressTracking.tracesJson 为可落库快照（兼容数组与 { traces / data / items: [...] } 包装结构，最多 30 条） */
export function normalizeExpressTraces(tracesJson: unknown): TraceSnapshotItem[] {
  let rawList: unknown[] | null = null;
  if (Array.isArray(tracesJson)) {
    rawList = tracesJson;
  } else if (tracesJson && typeof tracesJson === "object") {
    const bag = tracesJson as { traces?: unknown; data?: unknown; items?: unknown };
    if (Array.isArray(bag.traces)) rawList = bag.traces;
    else if (Array.isArray(bag.data)) rawList = bag.data;
    else if (Array.isArray(bag.items)) rawList = bag.items;
  }
  if (!rawList) return [];
  const out: TraceSnapshotItem[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const rec = item as {
      time?: unknown;
      desc?: unknown;
      AcceptTime?: unknown;
      AcceptStation?: unknown;
      context?: unknown;
      state?: unknown;
      status?: unknown;
    };
    const time = typeof rec.time === "string" ? rec.time : typeof rec.AcceptTime === "string" ? rec.AcceptTime : "";
    const desc =
      typeof rec.desc === "string"
        ? rec.desc
        : typeof rec.AcceptStation === "string"
          ? rec.AcceptStation
          : typeof rec.context === "string"
            ? rec.context
            : typeof rec.state === "string"
              ? rec.state
              : typeof rec.status === "string"
                ? rec.status
                : "";
    if (!time.trim() && !desc.trim()) continue;
    out.push({ time: time.trim().slice(0, 60), desc: desc.trim().slice(0, 300) });
    if (out.length >= MAX_SNAPSHOT_TRACES) break;
  }
  return out;
}

type DatedTrace = TraceSnapshotItem & { at: Date | null; idx: number };

function sortChronologically(traces: TraceSnapshotItem[]): DatedTrace[] {
  const dated = traces.map((t, idx) => ({ ...t, at: parseTraceInstant(t.time), idx }));
  return dated.sort((a, b) => {
    if (a.at && b.at) return a.at.getTime() - b.at.getTime();
    if (a.at) return -1;
    if (b.at) return 1;
    return a.idx - b.idx;
  });
}

/** 判断快递是否处于退签 / 退回 / 拒收状态（后发重新妥投除外） */
export function isExpressReturned(
  lastState: string | null | undefined,
  traces: TraceSnapshotItem[]
): { returned: boolean; reason: string | null } {
  const state = (lastState ?? "").trim();
  if (RETURN_STATE_SET.has(state)) {
    return { returned: true, reason: `物流状态为「${state}」` };
  }
  const ordered = sortChronologically(traces);
  let lastReturn: DatedTrace | null = null;
  let lastSign: DatedTrace | null = null;
  for (const t of ordered) {
    if (RETURN_DESC_RE.test(t.desc)) lastReturn = t;
    else if (signed(t.desc)) lastSign = t;
  }
  if (lastReturn) {
    const recoveredLater =
      state === "已签收" &&
      lastSign &&
      lastSign.at &&
      lastReturn.at &&
      lastSign.at.getTime() > lastReturn.at.getTime();
    if (!recoveredLater) {
      return { returned: true, reason: `物流轨迹含退签/拒收记录（${lastReturn.desc.slice(0, 60)}）` };
    }
  }
  return { returned: false, reason: null };
}

function extractSignerFromDesc(desc: string): string | null {
  for (const re of SIGNER_PATTERNS) {
    const m = re.exec(desc);
    if (m?.[1]) return m[1].trim().slice(0, 80);
  }
  return null;
}

export type ExpressClue = {
  returned: boolean;
  returnReason: string | null;
  /** INBOUND 签收时刻（取自轨迹时间，绝不取刷新时间） */
  signedAt: Date | null;
  /** OUTBOUND 交邮/揽收时刻（取自轨迹时间，绝不取刷新时间） */
  submittedAt: Date | null;
  signedBy: string | null;
  traceTime: string | null;
  tracesSnapshot: TraceSnapshotItem[];
};

/**
 * 从快递记录提取送达 / 交邮线索。入参刻意不含 lastUpdateAt，从根源杜绝误取刷新时间。
 */
export function extractExpressClue(input: {
  direction: "OUTBOUND" | "INBOUND";
  lastState?: string | null;
  tracesJson: unknown;
  recipient?: string | null;
}): ExpressClue {
  const tracesSnapshot = normalizeExpressTraces(input.tracesJson);
  const { returned, reason: returnReason } = isExpressReturned(input.lastState, tracesSnapshot);
  const ordered = sortChronologically(tracesSnapshot);

  if (returned) {
    const lastReturn = [...ordered].reverse().find((t) => RETURN_DESC_RE.test(t.desc));
    return {
      returned: true,
      returnReason,
      signedAt: null,
      submittedAt: null,
      signedBy: null,
      traceTime: lastReturn?.time || null,
      tracesSnapshot
    };
  }

  if (input.direction === "OUTBOUND") {
    const pickup = ordered.find(t => t.at && PICKUP_DESC_RE.test(t.desc) &&
      !/等待|预约|待揽|未揽|待收寄|未收寄|揽收失败|揽件失败|即将|计划/.test(t.desc));
    return {
      returned: false,
      returnReason: null,
      signedAt: null,
      submittedAt: pickup?.at ?? null,
      signedBy: null,
      traceTime: pickup?.time || null,
      tracesSnapshot
    };
  }

  // 收件人不等于实际签收人，状态更新时间也不能作为签收时刻。
  const signedTrace = [...ordered].reverse().find(t => t.at && signed(t.desc));
  const signedBy = signedTrace ? extractSignerFromDesc(signedTrace.desc) : null;

  return {
    returned: false,
    returnReason: null,
    signedAt: signedTrace?.at ?? null,
    submittedAt: null,
    signedBy,
    traceTime: signedTrace?.time || null,
    tracesSnapshot
  };
}
