/**
 * 法定放假安排引擎（F-5，2026-09-21，第六轮体检）。
 *
 * 民诉法第八十五条第三款：期间届满的最后一日是法定休假日的，以休假日后的
 * 第一日为届满日。系统不内置硬编码放假表（每年国务院调整会过期），由管理
 * 后台每年录入；本引擎据此把届满日顺延到下一工作日（调休上班日 WORKDAY
 * 不视为休假日）。
 *
 * 降级约定：Holiday 表未建（迁移未执行）或查询失败时按「未配置」处理——
 * 此时不掌握任何法定节假日安排，仅按周末顺延（周末属民诉法第八十五条第三款
 * 的法定休假日），春节、国庆等假期不会被顺延，既有「请人工核对顺延」提示
 * 因此仍然必要。注意此种情形下仍可能返回 adjusted=true（届满日落在周末）。
 */
import { prisma } from "@/lib/prisma";
import { civilFromKey, civilKey } from "@/lib/ui/sh-time";

export type HolidayMap = Map<string, { name: string; kind: "HOLIDAY" | "WORKDAY" }>;

/** 读取一段日期范围内的放假安排（上海日历日键 → 安排）；表未建/出错返回空表 */
export async function loadHolidayMap(fromKey: string, toKey: string): Promise<HolidayMap> {
  const map: HolidayMap = new Map();
  try {
    const rows = await prisma.holiday.findMany({
      where: { date: { gte: civilFromKey(fromKey), lte: civilFromKey(toKey) } },
      select: { date: true, name: true, kind: true }
    });
    for (const r of rows) {
      map.set(civilKey(r.date), { name: r.name, kind: r.kind === "WORKDAY" ? "WORKDAY" : "HOLIDAY" });
    }
  } catch (err) {
    // 表未建（迁移未执行，P2021）属预期降级；其余错误（连接失败、权限等）
    // 不能静默——期限引擎按「未配置」降级意味着法定节假日不顺延，
    // 必须留痕以免故障被当成正常状态（第七轮体检 P3-2）。
    const code = (err as { code?: string } | null)?.code;
    if (code !== "P2021") {
      console.error("[holidays] 放假安排读取失败，本次按未配置降级（节假日不顺延）：", err);
    }
  }
  return map;
}

/** 是否已配置任意放假安排（供界面决定提示口径） */
export async function hasHolidayConfig(): Promise<boolean> {
  try {
    return (await prisma.holiday.count({ take: 1 })) > 0;
  } catch {
    return false;
  }
}

/**
 * 届满日顺延：届满日落在放假安排的 HOLIDAY 上时，顺延到后续第一个非休假日
 * （周末不在 Holiday 表中——国务院通知的调休安排已用 WORKDAY 表达上班的周末，
 * 未出现在表中的周末仍按休假日顺延，与「法定休假日」的文义一致）。
 */
export function nextWorkdayKey(key: string, map: HolidayMap): string {
  let cur = civilFromKey(key);
  for (let i = 0; i < 30; i++) {
    const k = civilKey(cur);
    const entry = map.get(k);
    const weekend = cur.getDay() === 0 || cur.getDay() === 6;
    const isRest = entry ? entry.kind === "HOLIDAY" : weekend;
    if (!isRest) return k;
    cur = new Date(cur.getTime() + 86_400_000);
  }
  return key; // 超长连休异常兜底：不顺延
}

export type AdjustedDeadline = { key: string; adjusted: boolean; fromKey?: string; reason?: string };

/**
 * 期限届满日按放假安排顺延（服务端重算与确认场景使用）。
 * adjusted=false 表示无需顺延；adjusted=true 表示给出了建议顺延日——
 * 调用方按「提示」口径使用，不得据此自动改写律师填写的 dueAt（第七轮体检 P2-3）。
 */
export async function adjustDeadlineForHolidays(dueKey: string): Promise<AdjustedDeadline> {
  // 只需看届满日起一小段窗口（长假最长约 8 天，取 15 天余量）
  const map = await loadHolidayMap(dueKey, civilKey(new Date(civilFromKey(dueKey).getTime() + 15 * 86_400_000)));
  const adjustedKey = nextWorkdayKey(dueKey, map);
  if (adjustedKey === dueKey) return { key: dueKey, adjusted: false };
  const hit = map.get(dueKey);
  return {
    key: adjustedKey,
    adjusted: true,
    fromKey: dueKey,
    reason: hit ? `${hit.name}（法定休假日）顺延` : "届满日为周末/休假日顺延"
  };
}

// ============ 第4步：顺延策略（DeadlineRule.roll）============

export type RollPolicy = "YES" | "NO" | "CUSTODY";
export type CustodyStatus = "YES" | "NO" | "UNKNOWN";

export type RollOutcome = {
  /** 建议届满日（落 dueAt 的日期） */
  key: string;
  /** 原算日 */
  fromKey: string;
  rolled: boolean;
  reason?: string;
  policy: RollPolicy;
  /** 在押未知而按顺延默认处理：原日仍预警 */
  warnOriginalDate: boolean;
  /** 所查窗口内是否有放假安排（缺年度日历时警示） */
  calendarConfigured: boolean;
  warnings: string[];
};

/**
 * 届满日顺延策略：
 * - YES：届满日落在休假日（周末 / 放假安排 HOLIDAY）时顺延到其后第一日；
 * - NO：不顺延；
 * - CUSTODY：在押期间不顺延（刑诉法(2018修正) 105 但书：期间最后一日为节假日的
 *   应当至期满之日为止，不得因节假日而延长）；在押状态未知时默认按顺延计算并提示
 *   核对，原日仍预警。
 * 缺 roll 值（v49 既有规则）按 YES。调休上班日 WORKDAY 不视为休假日。
 */
export function applyRollPolicy(
  rawKey: string,
  policy: RollPolicy | string | null | undefined,
  custody: CustodyStatus,
  map: HolidayMap
): RollOutcome {
  const resolved: RollPolicy = policy === "NO" || policy === "CUSTODY" ? policy : "YES";
  const calendarConfigured = [...map.keys()].some(day => day.slice(0,4) === rawKey.slice(0,4));
  const warnings: string[] = [];
  if (!calendarConfigured) {
    warnings.push(`未配置 ${rawKey.slice(0, 4)} 年放假安排：顺延仅按周末推算，法定节假日与调休请人工核对`);
  }
  const base: RollOutcome = {
    key: rawKey,
    fromKey: rawKey,
    rolled: false,
    policy: resolved,
    warnOriginalDate: false,
    calendarConfigured,
    warnings
  };
  if (resolved === "NO") return base;
  if (resolved === "CUSTODY") {
    if (custody === "YES") {
      warnings.push("主体在押：期间最后一日为节假日的至期满之日为止，不因节假日延长（刑诉法(2018修正) 105 但书）");
      return base;
    }
    if (custody === "UNKNOWN") {
      warnings.push("在押状态未知：默认按顺延计算，请核对羁押、释放凭证；原届满日仍预警");
    }
  }
  const adjustedKey = nextWorkdayKey(rawKey, map);
  if (adjustedKey === rawKey) return base;
  if (adjustedKey.slice(0,4)!==rawKey.slice(0,4) && ![...map.keys()].some(day=>day.slice(0,4)===adjustedKey.slice(0,4))) {
    base.calendarConfigured=false;
    warnings.push("顺延跨年，下一年放假安排未录入，请人工核对");
  }
  const hit = map.get(rawKey);
  return {
    ...base,
    key: adjustedKey,
    rolled: true,
    reason: hit ? `${hit.name}（法定休假日）顺延` : "届满日为周末/休假日顺延",
    warnOriginalDate: resolved === "CUSTODY" && custody === "UNKNOWN"
  };
}

/** 按年度读取，避免把无假期的普通月份判成全年未配置。 */
export async function loadHolidayMapForDueKey(rawKey: string): Promise<HolidayMap> {
  const end = civilKey(new Date(civilFromKey(rawKey).getTime() + 15 * 86_400_000));
  return loadHolidayMap(rawKey.slice(0,4)+"-01-01", end.slice(0,4)+"-12-31");
}
