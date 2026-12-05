// @vitest-environment node
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { describe, expect, it } from "vitest";
import { config } from "@/proxy";

function proxyMatches(url: string) {
  return unstable_doesMiddlewareMatch({ config, url });
}

describe("认证 proxy 公开路径", () => {
  it.each([
    "/login",
    "/api/auth/session",
    "/api/health",
    "/api/ready",
    "/api/calendar/example-token",
    "/manifest.webmanifest",
    "/offline",
    "/sw.js",
  ])("%s 不进入登录重定向 proxy", (url) => {
    expect(proxyMatches(url)).toBe(false);
  });

  it("业务页面仍要求认证", () => {
    expect(proxyMatches("/matters")).toBe(true);
  });

  it.each(["/api/readystate", "/api/ready-admin", "/api/healthz"])(
    "%s 必须进入认证 proxy，不能被公共路径前缀放行",
    (url) => {
      expect(proxyMatches(url)).toBe(true);
    },
  );
});
