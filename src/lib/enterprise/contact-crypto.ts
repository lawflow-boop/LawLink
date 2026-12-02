/**
 * 企业联系方式、USCC 与备用编号的加密和盲索引。
 *
 * 密文复用附件域的 AES-256-GCM 主密钥；等值检索使用 HKDF 派生域密钥后
 * 再计算 HMAC-SHA256。不同联系类型和编号类型必须使用不同域，避免相同
 * 明文在不同字段之间产生可关联的盲索引。
 */
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { ActionError } from "@/lib/action-error";
import { normalizeEnterprisePhone } from "@/lib/enterprise/normalize";
import { getStorageEncryptionKey } from "@/lib/storage/crypto";

export type EnterpriseContactType = "PHONE" | "EMAIL";
export type EnterpriseIdentifierType =
  | "TAXPAYER_ID"
  | "REGISTRATION_NUMBER"
  | "ORGANIZATION_CODE"
  | "OTHER";

export const MAX_ENTERPRISE_IDENTIFIER_LABEL_LENGTH = 40;

const KEY_DERIVATION_SALT = Buffer.from(
  "lawlink:enterprise-contact:key-root:v1",
  "utf8",
);
const CIPHER_VERSION = "v1";
const CIPHER_ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const AAD_PREFIX = "lawlink:enterprise:contact-envelope:v1";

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

function deriveDomainKey(
  domain: string,
  purpose: "blind" | "encryption",
): Buffer {
  return Buffer.from(
    hkdfSync(
      "sha256",
      getStorageEncryptionKey(),
      KEY_DERIVATION_SALT,
      Buffer.from(`${domain}:${purpose}`, "utf8"),
      32,
    ),
  );
}

function blind(domain: string, normalized: string): string {
  return createHmac("sha256", deriveDomainKey(domain, "blind"))
    .update(normalized, "utf8")
    .digest("hex");
}

function encryptionAad(domain: string): Buffer {
  return Buffer.from(`${AAD_PREFIX}:${domain}`, "utf8");
}

function encryptValue(domain: string, normalized: string): string {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(
    CIPHER_ALGORITHM,
    deriveDomainKey(domain, "encryption"),
    iv,
    { authTagLength: AUTH_TAG_LENGTH },
  );
  cipher.setAAD(encryptionAad(domain));
  const ciphertext = Buffer.concat([
    cipher.update(normalized, "utf8"),
    cipher.final(),
  ]);

  return [
    CIPHER_VERSION,
    iv.toString("base64"),
    cipher.getAuthTag().toString("base64"),
    ciphertext.toString("base64"),
  ].join(".");
}

function decryptValue(domain: string, stored: string): string {
  const parts = stored.split(".");
  const [version, iv, authTag, ciphertext] = parts;
  if (/^v\d+$/.test(version) && version !== CIPHER_VERSION) {
    throw new ActionError("企业敏感信息密文版本不支持");
  }
  if (
    version !== CIPHER_VERSION ||
    parts.length !== 4 ||
    !iv ||
    !authTag ||
    !ciphertext
  ) {
    throw new ActionError("企业敏感信息密文格式无效，无法解密");
  }

  try {
    const decipher = createDecipheriv(
      CIPHER_ALGORITHM,
      deriveDomainKey(domain, "encryption"),
      Buffer.from(iv, "base64"),
      { authTagLength: AUTH_TAG_LENGTH },
    );
    decipher.setAAD(encryptionAad(domain));
    decipher.setAuthTag(Buffer.from(authTag, "base64"));
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertext, "base64")),
      decipher.final(),
    ]).toString("utf8");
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

export function requireEnterpriseIdentifierLabel(
  label: string | null | undefined,
): string {
  const normalized = normalizeEnterpriseIdentifierLabel(label);
  if (!normalized) {
    throw new ActionError("自定义企业编号必须填写编号名称");
  }
  if ([...normalized].length > MAX_ENTERPRISE_IDENTIFIER_LABEL_LENGTH) {
    throw new ActionError(
      `企业编号名称不能超过 ${MAX_ENTERPRISE_IDENTIFIER_LABEL_LENGTH} 个字符`,
    );
  }
  return normalized;
}

function contactDomain(type: EnterpriseContactType): string {
  return `lawlink:enterprise:${type.toLowerCase()}:v1`;
}

const USCC_DOMAIN = "lawlink:enterprise:uscc:v1";

function identifierDomain(
  type: EnterpriseIdentifierType,
  label?: string | null,
): string {
  if (type === "OTHER") {
    const normalizedLabel = requireEnterpriseIdentifierLabel(label);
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
  return blind(USCC_DOMAIN, usccBlindInput(value));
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
    contactDomain(type),
    requireValue(
      normalized,
      type === "PHONE" ? "企业电话号码无效" : "企业邮箱地址无效",
    ),
  );
}

export function decryptEnterpriseContact(
  type: EnterpriseContactType,
  stored: string,
): string {
  return decryptValue(contactDomain(type), stored);
}

export function encryptEnterpriseUscc(value: string): string {
  return encryptValue(
    USCC_DOMAIN,
    requireValue(normalizeEnterpriseUscc(value), "统一社会信用代码无效"),
  );
}

export function decryptEnterpriseUscc(stored: string): string {
  return decryptValue(USCC_DOMAIN, stored);
}

export function encryptEnterpriseIdentifier(
  type: EnterpriseIdentifierType,
  value: string,
  label?: string | null,
): string {
  return encryptValue(
    identifierDomain(type, label),
    requireValue(
      normalizeEnterpriseIdentifierValue(value),
      "企业编号至少需要四位 ASCII 字母或数字",
    ),
  );
}

export function decryptEnterpriseIdentifier(
  type: EnterpriseIdentifierType,
  stored: string,
  label?: string | null,
): string {
  return decryptValue(identifierDomain(type, label), stored);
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
    return asciiAlphanumericLast4(
      normalized,
      "企业邮箱至少需要四位 ASCII 字母或数字才能生成展示末四位",
    );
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
    encryptedValue: encryptValue(contactDomain(type), normalizedValue),
    blindIndex: blind(contactDomain(type), normalizedValue),
    last4: enterpriseContactLast4(type, normalizedValue),
  };
}

export type SealedEnterpriseIdentifier = SealedEnterpriseContact;

export function sealEnterpriseUscc(value: string): SealedEnterpriseIdentifier {
  const normalizedValue = requireValue(
    normalizeEnterpriseUscc(value),
    "统一社会信用代码无效",
  );
  return {
    encryptedValue: encryptValue(USCC_DOMAIN, normalizedValue),
    blindIndex: blindEnterpriseUscc(normalizedValue),
    last4: enterpriseUsccLast4(normalizedValue),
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
      ? requireEnterpriseIdentifierLabel(label)
      : normalizeEnterpriseIdentifierLabel(label);

  return {
    encryptedValue: encryptValue(
      identifierDomain(type, normalizedLabel),
      normalizedValue,
    ),
    blindIndex: blind(
      identifierDomain(type, normalizedLabel),
      identifierBlindInput(normalizedValue),
    ),
    last4: enterpriseIdentifierLast4(normalizedValue),
  };
}
