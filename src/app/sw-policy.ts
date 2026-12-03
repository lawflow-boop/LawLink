export const STATIC_CACHE = "lawlink-static-v1";

const privateRoutes =
  /^\/(?:crm|clients|matters|intakes|finance|approvals)(?:\/|$)/;

export function shouldCacheRequest(request: Request): boolean {
  const url = new URL(request.url);
  if (request.method !== "GET") return false;
  if (url.pathname.startsWith("/api/")) return false;
  if (privateRoutes.test(url.pathname)) return false;
  return (
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/icons/") ||
    url.pathname === "/favicon.svg" ||
    url.pathname === "/favicon.ico"
  );
}
