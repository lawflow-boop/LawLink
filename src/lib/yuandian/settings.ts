/**
 * v0.19: 元典开放平台（chineselaw.com）API 配置读写
 *
 * 复用 AI 设置同一加密机制（STORAGE_ENCRYPTION_KEY），独立的 SystemSetting key。
 * 仅用于企业信息接口。
 */
import { prisma } from "@/lib/prisma";
import { encryptBuffer, decryptBuffer } from "@/lib/storage/crypto";

const YUANDIAN_SETTINGS_KEY = "yuandianSettings";

export const YUANDIAN_DEFAULTS = {
  baseUrl: "https://open.chineselaw.com/open"
} as const;

export interface StoredYuandianSettings {
  apiKeyCipher: { ct: string; iv: string; tag: string } | null;
  baseUrl: string;
}

export interface ResolvedYuandianSettings {
  apiKey: string;
  baseUrl: string;
  configured: boolean;
}

function encryptKey(plain: string): StoredYuandianSettings["apiKeyCipher"] {
  if (!plain) return null;
  const enc = encryptBuffer(Buffer.from(plain, "utf-8"));
  return {
    ct: enc.ciphertext.toString("base64"),
    iv: enc.iv.toString("base64"),
    tag: enc.authTag.toString("base64")
  };
}

function decryptKey(cipher: StoredYuandianSettings["apiKeyCipher"]): string {
  if (!cipher) return "";
  const ct = Buffer.from(cipher.ct, "base64");
  return decryptBuffer(ct, cipher.iv, cipher.tag).toString("utf-8");
}

export async function readStoredYuandianSettings(): Promise<StoredYuandianSettings> {
  const row = await prisma.systemSetting.findUnique({ where: { key: YUANDIAN_SETTINGS_KEY } });
  const stored = (row?.value as Partial<StoredYuandianSettings> | null) ?? {};
  return {
    ...stored, // 保存企业接口配置时保留未使用的历史字段。
    apiKeyCipher: stored.apiKeyCipher ?? null,
    baseUrl: stored.baseUrl || YUANDIAN_DEFAULTS.baseUrl
  };
}

export async function readPublicYuandianSettings(): Promise<{
  configured: boolean;
  baseUrl: string;
  apiKeyMasked: string;
}> {
  const s = await readStoredYuandianSettings();
  const key = decryptKey(s.apiKeyCipher);
  return {
    configured: !!key,
    baseUrl: s.baseUrl,
    apiKeyMasked: key ? `${key.slice(0, 4)}••••${key.slice(-4)}` : ""
  };
}

export async function getYuandianSettings(): Promise<ResolvedYuandianSettings> {
  const s = await readStoredYuandianSettings();
  const apiKey = decryptKey(s.apiKeyCipher);
  return {
    apiKey,
    baseUrl: s.baseUrl,
    configured: !!apiKey
  };
}

export async function saveYuandianSettings(input: {
  apiKey?: string;
  baseUrl?: string;
  clearKey?: boolean;
}) {
  const current = await readStoredYuandianSettings();
  const next: StoredYuandianSettings = {
    ...current,
    apiKeyCipher: input.clearKey
      ? null
      : input.apiKey
        ? encryptKey(input.apiKey)
        : current.apiKeyCipher,
    baseUrl: input.baseUrl ?? current.baseUrl
  };

  await prisma.systemSetting.upsert({
    where: { key: YUANDIAN_SETTINGS_KEY },
    update: { value: next as object },
    create: { key: YUANDIAN_SETTINGS_KEY, value: next as object }
  });

  return { ok: true };
}
