/**
 * 队列 worker（P1-1）：领取到期任务并按类型执行。
 *
 * 处理器注册表集中在此；调度器每 2 分钟 tick 一次（生产），手动「立即
 * 扫描」也会在扫描后顺带处理一批（开发环境可验证全链路）。
 * 任务失败走队列自身的退避/死信，不在此处吞错。
 */
import { visibleNotifications } from "@/server/notifications/visibility";
import { resolveRoleUser } from "@/lib/roles/service";
import { sendWebhookText } from "@/server/settings/webhook";
import { prisma } from "@/lib/prisma";
import { isEmailConfigured, sendReminderEmail } from "@/lib/notifications/email";
import { saveWebhookLastResult, type ReminderWebhookLastResult } from "@/server/settings/webhook-last-result";
import { saveEmailLastResult } from "@/server/settings/email-last-result";
import { recordDeliveryOutcome } from "@/server/reminders/ledger";
import { claimDueJobs, completeJob, failJob } from "./queue";
import { shDayKey } from "@/lib/ui/sh-time";
import { ActionError } from "@/lib/action-error";

type JobHandler = (payload: Record<string, unknown>) => Promise<void>;

/** webhook 摘要投递：扫描侧只入队，实际外发与结果落库都在这里（F-1 阶段三起同时落台账行） */
const webhookDigestHandler: JobHandler = async (payload) => {
  const text = "LawLink 有待处理提醒，请登录系统查看。";
  const stats = (payload.stats ?? {}) as Partial<ReminderWebhookLastResult>;
  const result = await sendWebhookText(text);
  await saveWebhookLastResult({
    at: new Date().toISOString(),
    ok: result.ok,
    skipped: result.skipped ?? false,
    skipReason: result.skipped ? "推送未启用或未配置机器人地址" : undefined,
    error: result.error,
    reminderCount: stats.reminderCount ?? 0,
    deadlineScanned: stats.deadlineScanned ?? 0,
    deadlineNotified: stats.deadlineNotified ?? 0,
    hearingScanned: stats.hearingScanned ?? 0,
    hearingNotified: stats.hearingNotified ?? 0,
    preservationScanned: stats.preservationScanned ?? 0,
    preservationNotified: stats.preservationNotified ?? 0,
    preservationExpired: stats.preservationExpired ?? 0,
    suppressed: stats.suppressed ?? 0,
    deadlineOffsets: stats.deadlineOffsets ?? []
  });
  // F-1 阶段三：通道级行（受众全所，userId 空串），重跑更新当日结果
  const dayKey = shDayKey(new Date());
  await recordDeliveryOutcome(
    { objectType: "DIGEST", objectId: dayKey, kind: "DIGEST", offset: 0, channel: "WEBHOOK", dayKey, userId: "" },
    result.ok ? "SENT" : result.skipped ? "SKIPPED" : "FAILED",
    {
      ...(result.error ? { error: result.error } : {}),
      ...(result.skipped ? { detail: { reason: "推送未启用或未配置机器人地址" } } : {})
    }
  );
  if (!result.ok && !result.skipped) {
    throw new Error(result.error ?? "webhook 投递失败");
  }
};

const emailDigestHandler: JobHandler = async () => {
  // 个人邮件摘要：按当日站内通知按人聚合外发。
  // 第六轮体检 P1-4：跳过也写台账——未配置 SMTP 时以「跳过」完结并在提醒
  // 维护页可见，不再静默 return；重试退避与死信由队列兜底（提醒失败不可静默）。
  const dayKey = shDayKey(new Date());
  if (!isEmailConfigured()) {
    await saveEmailLastResult({
      at: new Date().toISOString(),
      configured: false,
      skipped: true,
      skipReason: "SMTP 未配置，邮件渠道停用（站内通知不受影响）",
      sentCount: 0,
      userCount: 0
    });
    await recordDeliveryOutcome(
      { objectType: "DIGEST", objectId: dayKey, kind: "DIGEST", offset: 0, channel: "EMAIL", dayKey, userId: "" },
      "SKIPPED",
      { detail: { reason: "SMTP 未配置，邮件渠道停用" } }
    );
    return;
  }
  // 按上海日界切「今日」——此前用服务器本地时区 new Date(y,m,d)，UTC 容器 0-8 点归错日
  const startOfToday = new Date(`${dayKey}T00:00:00+08:00`);
  // 第六轮体检 P2-3：此前全局 take:500 截断——超出的恰是当天较晚产生、往往更紧急
  // 的通知，不会出现在任何人的摘要里且无提示。改为先取当日有通知的用户集，
  // 再逐人取其通知（单人当日上限 50 条，超出在文末标注），不再有全局截断。
  const notifiedUsers = await prisma.notification.findMany({
    where: { createdAt: { gte: startOfToday } },
    distinct: ["userId"],
    select: { userId: true }
  });
  if (notifiedUsers.length === 0) {
    await saveEmailLastResult({
      at: new Date().toISOString(),
      configured: true,
      skipped: true,
      skipReason: "今日无提醒",
      sentCount: 0,
      userCount: 0
    });
    return;
  }
  const users = await prisma.user.findMany({
    where: { id: { in: notifiedUsers.map((n) => n.userId) }, active: true },
    select: { id: true, role: true, name: true, email: true }
  });
  const PER_USER_CAP = 50;
  let sentCount = 0;
  try {
    for (const u of users) {
      // F-1 阶段三：队列重试整批重跑——当日已 SENT 的接收人不再重发（此前重试
      // 会给已成功的人重复投递）
      const alreadySent = await prisma.reminderDelivery.findFirst({
        where: { objectType: "DIGEST", objectId: dayKey, kind: "DIGEST", offset: 0, channel: "EMAIL", dayKey, userId: u.id, status: "SENT" },
        select: { id: true }
      });
      if (alreadySent) continue;
      const access = await resolveRoleUser(u.id, u.role);
      if (!access.enabled) continue;
      const notes = await visibleNotifications({ ...access, id: u.id }, await prisma.notification.findMany({
        where: { userId: u.id, createdAt: { gte: startOfToday } },
        orderBy: { createdAt: "asc" },
        take: PER_USER_CAP,
        select: { title: true, content: true, refId: true, refType: true, href: true }
      }));
      if (notes.length === 0) continue;
      if (!u.email) {
        await recordDeliveryOutcome(
          { objectType: "DIGEST", objectId: dayKey, kind: "DIGEST", offset: 0, channel: "EMAIL", dayKey, userId: u.id },
          "SKIPPED",
          { detail: { reason: "接收人未配置邮箱" } }
        );
        continue;
      }
      const lines = notes.map((n) => (n.content ? `${n.title}：${n.content.slice(0, 80)}` : n.title));
      if (notes.length === PER_USER_CAP) lines.push(`…当日通知超过 ${PER_USER_CAP} 条，仅含最早 ${PER_USER_CAP} 条`);
      try {
        await sendReminderEmail({ to: u.email, userName: u.name, lines });
        sentCount++;
        await recordDeliveryOutcome(
          { objectType: "DIGEST", objectId: dayKey, kind: "DIGEST", offset: 0, channel: "EMAIL", dayKey, userId: u.id },
          "SENT"
        );
      } catch (err) {
        await recordDeliveryOutcome(
          { objectType: "DIGEST", objectId: dayKey, kind: "DIGEST", offset: 0, channel: "EMAIL", dayKey, userId: u.id },
          "FAILED",
          { error: err instanceof Error ? err.message : String(err) }
        );
        throw err;
      }
    }
  } catch (err) {
    await saveEmailLastResult({
      at: new Date().toISOString(),
      configured: true,
      skipped: false,
      error: err instanceof Error ? err.message : String(err),
      sentCount,
      userCount: users.filter((u) => u.email).length
    });
    throw err; // 交给队列按退避重试
  }
  await saveEmailLastResult({
    at: new Date().toISOString(),
    configured: true,
    skipped: false,
    sentCount,
    userCount: users.filter((u) => u.email).length
  });
};

const smsAttachmentFetchHandler: JobHandler = async (payload) => {
  // B1：来件附件取件重试（粘贴同步取件失败后的队列补漏）。幂等由
  // SmsInboundFile (smsId, sha256) 唯一约束 + attachmentResults 按 url 合并承担。
  // 2026-09-20 第五轮审计 P2-4 修复：cron 无请求上下文，不能调用 requireSession 的
  // server action 壳——改以入队粘贴人身份复跑核心（校验 userId 必须是来件收件人）。
  const smsId = String(payload.smsId ?? "");
  const userId = String(payload.userId ?? "");
  if (!smsId) throw new ActionError("sms.attachment_fetch 缺少 smsId");
  if (!userId) throw new ActionError("sms.attachment_fetch 缺少 userId（旧任务 payload 无操作人，请手动重试取件）");
  const { prisma } = await import("@/lib/prisma");
  const { resolveRoleUser } = await import("@/lib/roles/service");
  const { runSmsAttachmentExtraction } = await import("@/server/sms/extract-core");
  const sms = await prisma.smsMessage.findUnique({ where: { id: smsId }, select: { receivedById: true } });
  if (!sms) return; // 来件已删除：任务作废，不算失败
  if (sms.receivedById !== userId) throw new ActionError("sms.attachment_fetch 操作人须为来件收件人");
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, active: true } });
  if (!user || !user.active) throw new ActionError("sms.attachment_fetch 操作人账号已不存在或停用");
  const actor = await resolveRoleUser(userId, user.role);
  if (!actor.enabled) throw new ActionError("sms.attachment_fetch 操作人角色已停用");
  await runSmsAttachmentExtraction({ smsId, actor: { id: userId, role: actor.role, roleName: actor.roleName, managerAuthorized: actor.managerAuthorized, rolePermissions: actor.rolePermissions }, source: "queue" });
};

/** B2：来件阅读分析（取件成功后入队；AI/OCR 未配置时文件降级 NEEDS_OCR 可见，不报错重试浪费） */
const smsFileAnalysisHandler: JobHandler = async (payload) => {
  const smsId = String(payload.smsId ?? "");
  if (!smsId) throw new ActionError("sms.file_analysis 缺少 smsId");
  const { prisma } = await import("@/lib/prisma");
  const { analyzeInboundFile } = await import("@/server/sms/analysis");
  // 2026-12-23 P1-04：入卷与阅读分别跟踪——已入卷文件不再排除，分析经案件卷宗
  // 存储按当前权限与加密元数据读取（analysis.ts）；重复送达合并行（storageKey 空串）
  // 有 documentId 的同样经文档读取。
  const files = await prisma.smsInboundFile.findMany({
    where: { smsId, state: { in: ["PENDING_REVIEW", "FILED"] }, analysisState: "PENDING" },
    select: { id: true }
  });
  for (const f of files) await analyzeInboundFile(f.id);
};

const handlers: Record<string, JobHandler> = {
  "webhook-digest": webhookDigestHandler,
  "email-digest": emailDigestHandler,
  "sms.attachment_fetch": smsAttachmentFetchHandler,
  "sms.file_analysis": smsFileAnalysisHandler
};

export async function processDueJobs(limit = 10): Promise<{ processed: number; succeeded: number; failed: number }> {
  const jobs = await claimDueJobs(limit);
  let succeeded = 0;
  let failed = 0;
  for (const job of jobs) {
    const handler = handlers[job.type];
    if (!handler) {
      await failJob(job.id, job.maxAttempts, `未知任务类型：${job.type}`);
      failed++;
      continue;
    }
    // 逐人同步发邮件可能超过默认 5 分钟租约：给摘要类任务单独延长租约，
    // 避免执行中被第二 worker 重领造成重复投递。
    if (job.type === "email-digest" || job.type === "webhook-digest") {
      await prisma.jobQueue.updateMany({
        where: { id: job.id, status: "RUNNING" },
        data: { leaseUntil: new Date(Date.now() + 20 * 60_000) }
      });
    }
    try {
      await handler((job.payload ?? {}) as Record<string, unknown>);
      await completeJob(job.id);
      succeeded++;
    } catch (err) {
      await failJob(job.id, job.maxAttempts, err instanceof Error ? err.message : String(err));
      failed++;
    }
  }
  return { processed: jobs.length, succeeded, failed };
}
