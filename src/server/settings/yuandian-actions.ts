"use server";

import { z } from "zod";
import { requireSystemAdmin } from "@/lib/auth/session";
import { audit } from "@/server/audit";
import { withExternalCallLog } from "@/lib/external-call-log";
import {
  getYuandianSettings,
  saveYuandianSettings as saveSettings,
  readPublicYuandianSettings
} from "@/lib/yuandian/settings";
import { searchEnterpriseCandidates } from "@/lib/yuandian/enterprise";
import {
  YuandianNotConfiguredError,
  YuandianApiError
} from "@/lib/yuandian/client";
// ZodError 的 digest 透出靠 action-error 的原型注入（见该模块说明）。本文件用 zod
// 校验但不抛 ActionError，显式副作用导入以免依赖「其他模块碰巧先加载」。
import "@/lib/action-error";

const saveSchema = z.object({
  apiKey: z.string().optional().or(z.literal("")),
  baseUrl: z.string().url().optional().or(z.literal(""))
});

const clearSchema = z.object({ confirm: z.literal(true) });

export async function getYuandianSettingsPublic() {
  await requireSystemAdmin();
  return readPublicYuandianSettings();
}

export async function saveYuandianSettingsAction(input: z.infer<typeof saveSchema>) {
  const session = await requireSystemAdmin();
  const data = saveSchema.parse(input);

  await saveSettings({
    apiKey: data.apiKey?.trim() || undefined,
    baseUrl: data.baseUrl?.trim() || undefined
  });

  await audit({
    userId: session.user.id,
    action: "YUANDIAN_SETTINGS_SAVE",
    targetType: "SystemSetting",
    targetId: "yuandianSettings",
    detail: { changedKey: !!data.apiKey, baseUrl: data.baseUrl || null }
  });
  return { ok: true };
}

export async function clearYuandianKeyAction(input: z.infer<typeof clearSchema>) {
  const session = await requireSystemAdmin();
  clearSchema.parse(input);
  await saveSettings({ clearKey: true });
  await audit({
    userId: session.user.id,
    action: "YUANDIAN_KEY_CLEAR",
    targetType: "SystemSetting",
    targetId: "yuandianSettings",
    detail: {}
  });
  return { ok: true };
}

/**
 * 用最小代价探活：企业搜索「律师事务所」top_k=1，扣 1 POINT。
 * （2026-12-25 类案检索下线后改用仍在用的企业信息接口探活。）
 */
export async function testYuandianConnection(): Promise<{
  ok: boolean;
  message?: string;
}> {
  const session = await requireSystemAdmin();
  try {
    const settings = await getYuandianSettings();
    if (!settings.configured) throw new YuandianNotConfiguredError();
    const r = await withExternalCallLog(
      { service: "yuandian", action: "test-connection", userId: session.user.id },
      () => searchEnterpriseCandidates("律师事务所", 1, settings)
    );
    return { ok: true, message: `连接成功，命中 ${r.length} 条（已扣 1 POINT 试调用）` };
  } catch (err) {
    if (err instanceof YuandianNotConfiguredError) {
      return { ok: false, message: err.message };
    }
    if (err instanceof YuandianApiError) {
      return { ok: false, message: `元典返回错误：${err.message}` };
    }
    return { ok: false, message: err instanceof Error ? err.message : "未知错误" };
  }
}
