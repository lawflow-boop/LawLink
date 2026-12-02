export type NormalizedEnterpriseWebsite =
  | { kind: "empty" }
  | { kind: "invalid"; display: string }
  | { kind: "safe"; href: string; display: string };

const SAFE_PROTOCOLS = new Set(["http:", "https:"]);
const EXPLICIT_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const BARE_HOST_PORT =
  /^(?:localhost|(?:[^:/?#\s]+\.)+[^:/?#\s]+):\d{1,5}(?:[/?#]|$)/i;

/**
 * 企业网站只允许 http/https。裸域名补 https://；其余协议和带凭据 URL
 * 保持为不可点击原文，避免 javascript/data/file 链接进入 DOM。
 */
export function normalizeEnterpriseWebsite(
  value: string | null | undefined,
): NormalizedEnterpriseWebsite {
  const display = value?.normalize("NFKC").trim();
  if (!display) return { kind: "empty" };
  if (display.startsWith("//") || /[\\\u0000-\u001F\u007F]/.test(display)) {
    return { kind: "invalid", display };
  }

  const isBareHostPort = BARE_HOST_PORT.test(display);
  const candidate = EXPLICIT_SCHEME.test(display) && !isBareHostPort
    ? display
    : `https://${display}`;

  try {
    const parsed = new URL(candidate);
    if (
      !SAFE_PROTOCOLS.has(parsed.protocol) ||
      !parsed.hostname ||
      parsed.username ||
      parsed.password
    ) {
      return { kind: "invalid", display };
    }
    return { kind: "safe", href: parsed.toString(), display };
  } catch {
    return { kind: "invalid", display };
  }
}
