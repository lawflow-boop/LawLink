/**
 * 企业联系方式、USCC 与备用编号的加密和盲索引。
 *
 * 密文复用附件域的 AES-256-GCM 主密钥；等值检索使用 HKDF 派生域密钥后
 * 再计算 HMAC-SHA256。不同联系类型和编号类型必须使用不同域，避免相同
 * 明文在不同字段之间产生可关联的盲索引。
 */
import { createHmac, hkdfSync } from "node:crypto";
import { ActionError } from "@/lib/action-error";
import { normalizeEnterprisePhone } from "@/lib/enterprise/normalize";
import {
  decryptBuffer,
  encryptBuffer,
  getStorageEncryptionKey,
  sha256,
} from "@/lib/storage/crypto";

export type EnterpriseContactType = "PHONE" | "EMAIL";
export type EnterpriseIdentifierType =
  | "TAXPAYER_ID"
  | "REGISTRATION_NUMBER"
  | "ORGANIZATION_CODE"
  | "OTHER";

const KEY_DERIVATION_SALT = Buffer.from(
  "lawlink:enterprise-contact:key-root:v1",
  "utf8",
);
const derivedKeys = new Map<string, Buffer>();

function cleanUnicode(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(/\p{Cc}/gu, (character) =>
      character === "\t" || character === "\n" || character === "\r"
        ? " "
        : "",
    )
    .trim();
}

function compactIdentifier(value: string): string {
  return cleanUnicode(value).replace(/[\s-]+/g, "").toUpperCase();
}

function compactBlindValue(value: string): string {
  return cleanUnicode(value).replace(/\s+/g, "").toUpperCase();
}

function requireValue(value: string | null | undefined, message: string): string {
  if (!value) throw new ActionError(message);
  return value;
}

function asciiAlphanumericLast4(
  value: string,
  message = "企业编号至少需要四位 ASCII 字母或数字才能生成展示末四位",
): string {
  const ascii = [...value].filter((character) =>
    /^[A-Za-z0-9]$/.test(character),
  );
  if (ascii.length < 4) throw new ActionError(message);
  return ascii.slice(-4).join("");
}

function domainKey(domain: string): Buffer {
  const cached = derivedKeys.get(domain);
  if (cached) return cached;

  const key = Buffer.from(
    hkdfSync(
      "sha256",
      getStorageEncryptionKey(),
      KEY_DERIVATION_SALT,
      Buffer.from(domain, "utf8"),
      32,
    ),
  );
  derivedKeys.set(domain, key);
  return key;
}

function blind(domain: string, normalized: string): string {
  return createHmac("sha256", domainKey(domain))
    .update(normalized, "utf8")
    .digest("hex");
}

function encryptValue(normalized: string): string {
  const encrypted = encryptBuffer(Buffer.from(normalized, "utf8"));
  return [
    encrypted.iv.toString("base64"),
    encrypted.authTag.toString("base64"),
    encrypted.ciphertext.toString("base64"),
  ].join(".");
}

function decryptValue(stored: string): string {
  const parts = stored.split(".");
  if (parts.length !== 3 || parts.some((part) => !part)) {
    throw new ActionError("企业敏感信息密文格式无效，无法解密");
  }

  const [iv, authTag, ciphertext] = parts;
  try {
    return decryptBuffer(
      Buffer.from(ciphertext, "base64"),
      iv,
      authTag,
    ).toString("utf8");
  } catch {
    throw new ActionError("企业敏感信息密文校验失败，无法解密");
  }
}

export function normalizeEnterpriseEmail(
  value: string | null | undefined,
): string | null {
  const normalized = cleanUnicode(value ?? "").toLowerCase();
  if (!normalized || /\s/.test(normalized)) return null;

  const at = normalized.indexOf("@");
  if (
    at <= 0 ||
    at !== normalized.lastIndexOf("@") ||
    at === normalized.length - 1
  ) {
    return null;
  }
  return normalized;
}

export function normalizeEnterpriseUscc(
  value: string | null | undefined,
): string | null {
  const normalized = compactIdentifier(value ?? "");
  return /^[0-9A-HJ-NPQRTUWXY]{18}$/.test(normalized) ? normalized : null;
}

export function normalizeEnterpriseIdentifierValue(
  value: string | null | undefined,
): string | null {
  const normalized = compactIdentifier(value ?? "");
  return [...normalized].filter((character) =>
    /^[A-Za-z0-9]$/.test(character),
  ).length >= 4
    ? normalized
    : null;
}

export function normalizeEnterpriseIdentifierLabel(
  label: string | null | undefined,
): string | null {
  const normalized = cleanUnicode(label ?? "")
    .replace(/\s+/g, " ")
    .toUpperCase();
  return normalized || null;
}

function contactDomain(type: EnterpriseContactType): string {
  return `lawlink:enterprise:${type.toLowerCase()}:v1`;
}

function identifierDomain(
  type: EnterpriseIdentifierType,
  label?: string | null,
): string {
  if (type === "OTHER") {
    const normalizedLabel = requireValue(
      normalizeEnterpriseIdentifierLabel(label),
      "OTHER 企业编号必须提供非空 label",
    );
    return `lawlink:enterprise:identifier:OTHER:${normalizedLabel}:v1`;
  }
  return `lawlink:enterprise:identifier:${type}:v1`;
}

function contactBlindInput(
  type: EnterpriseContactType,
  value: string,
): string {
  const cleaned = cleanUnicode(value);
  if (type === "PHONE") {
    return normalizeEnterprisePhone(cleaned) ?? compactBlindValue(cleaned);
  }
  return cleaned.toLowerCase();
}

function usccBlindInput(value: string): string {
  return normalizeEnterpriseUscc(value) ?? compactBlindValue(value);
}

function identifierBlindInput(value: string): string {
  return normalizeEnterpriseIdentifierValue(value) ?? compactIdentifier(value);
}

export function blindEnterpriseContact(
  type: EnterpriseContactType,
  value: string,
): string {
  return blind(contactDomain(type), contactBlindInput(type, value));
}

export function blindEnterpriseUscc(value: string): string {
  return blind("lawlink:enterprise:uscc:v1", usccBlindInput(value));
}

export function blindEnterpriseIdentifier(
  type: EnterpriseIdentifierType,
  value: string,
  label?: string | null,
): string {
  return blind(identifierDomain(type, label), identifierBlindInput(value));
}

export function encryptEnterpriseContact(
  type: EnterpriseContactType,
  value: string,
): string {
  const normalized =
    type === "PHONE"
      ? normalizeEnterprisePhone(value)
      : normalizeEnterpriseEmail(value);
  return encryptValue(
    requireValue(
      normalized,
      type === "PHONE" ? "企业电话号码无效" : "企业邮箱地址无效",
    ),
  );
}

export function decryptEnterpriseContact(stored: string): string {
  return decryptValue(stored);
}

export function encryptEnterpriseUscc(value: string): string {
  return encryptValue(
    requireValue(normalizeEnterpriseUscc(value), "统一社会信用代码无效"),
  );
}

export function decryptEnterpriseUscc(stored: string): string {
  return decryptValue(stored);
}

export function encryptEnterpriseIdentifier(
  type: EnterpriseIdentifierType,
  value: string,
  label?: string | null,
): string {
  identifierDomain(type, label);
  return encryptValue(
    requireValue(
      normalizeEnterpriseIdentifierValue(value),
      "企业编号至少需要四位 ASCII 字母或数字",
    ),
  );
}

export function decryptEnterpriseIdentifier(stored: string): string {
  return decryptValue(stored);
}

export function enterpriseContactLast4(
  type: EnterpriseContactType,
  value: string,
): string {
  if (type === "EMAIL") {
    const normalized = requireValue(
      normalizeEnterpriseEmail(value),
      "企业邮箱地址无效",
    );
    return sha256(Buffer.from(normalized, "utf8")).slice(0, 4);
  }

  const normalized = requireValue(
    normalizeEnterprisePhone(value),
    "企业电话号码无效",
  );
  const digits = normalized.replace(/\D/g, "");
  if (digits.length < 4) {
    throw new ActionError("企业电话号码至少需要四位数字才能生成展示末四位");
  }
  return digits.slice(-4);
}

export function enterpriseUsccLast4(value: string): string {
  return asciiAlphanumericLast4(
    requireValue(normalizeEnterpriseUscc(value), "统一社会信用代码无效"),
    "统一社会信用代码至少需要四位 ASCII 字母或数字才能生成展示末四位",
  );
}

export function enterpriseIdentifierLast4(value: string): string {
  return asciiAlphanumericLast4(
    requireValue(
      normalizeEnterpriseIdentifierValue(value),
      "企业编号至少需要四位 ASCII 字母或数字",
    ),
  );
}

export type SealedEnterpriseContact = {
  encryptedValue: string;
  blindIndex: string;
  last4: string;
  normalizedValue: string;
};

export function sealEnterpriseContact(
  type: EnterpriseContactType,
  value: string,
): SealedEnterpriseContact {
  const normalized =
    type === "PHONE"
      ? normalizeEnterprisePhone(value)
      : normalizeEnterpriseEmail(value);
  const normalizedValue = requireValue(
    normalized,
    type === "PHONE" ? "企业电话号码无效" : "企业邮箱地址无效",
  );

  return {
    encryptedValue: encryptValue(normalizedValue),
    blindIndex: blind(contactDomain(type), normalizedValue),
    last4: enterpriseContactLast4(type, normalizedValue),
    normalizedValue,
  };
}

export type SealedEnterpriseIdentifier = {
  encryptedValue: string;
  blindIndex: string;
  last4: string;
  normalizedValue: string;
  normalizedLabel: string | null;
};

export function sealEnterpriseUscc(value: string): SealedEnterpriseIdentifier {
  const normalizedValue = requireValue(
    normalizeEnterpriseUscc(value),
    "统一社会信用代码无效",
  );
  return {
    encryptedValue: encryptValue(normalizedValue),
    blindIndex: blindEnterpriseUscc(normalizedValue),
    last4: enterpriseUsccLast4(normalizedValue),
    normalizedValue,
    normalizedLabel: null,
  };
}

export function sealEnterpriseIdentifier(
  type: EnterpriseIdentifierType,
  value: string,
  label?: string | null,
): SealedEnterpriseIdentifier {
  const normalizedValue = requireValue(
    normalizeEnterpriseIdentifierValue(value),
    "企业编号至少需要四位 ASCII 字母或数字",
  );
  const normalizedLabel =
    type === "OTHER"
      ? requireValue(
          normalizeEnterpriseIdentifierLabel(label),
          "OTHER 企业编号必须提供非空 label",
        )
      : normalizeEnterpriseIdentifierLabel(label);

  return {
    encryptedValue: encryptValue(normalizedValue),
    blindIndex: blind(
      identifierDomain(type, normalizedLabel),
      identifierBlindInput(normalizedValue),
    ),
    last4: enterpriseIdentifierLast4(normalizedValue),
    normalizedValue,
    normalizedLabel,
  };
}
