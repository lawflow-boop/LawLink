import { describe, expect, it } from "vitest";
import { shouldCacheRequest } from "@/app/sw-policy";

describe("PWA 缓存白名单", () => {
  it("缓存构建静态资源和应用图标", () => {
    expect(
      shouldCacheRequest(new Request("https://firm.test/_next/static/app.js")),
    ).toBe(true);
    expect(
      shouldCacheRequest(new Request("https://firm.test/icons/icon-192.png")),
    ).toBe(true);
  });

  it("不缓存客户页面和接口", () => {
    expect(
      shouldCacheRequest(new Request("https://firm.test/crm/leads/1")),
    ).toBe(false);
    expect(
      shouldCacheRequest(new Request("https://firm.test/api/crm/operations")),
    ).toBe(false);
  });

  it("不缓存非 GET、登录页和其他业务页面", () => {
    expect(
      shouldCacheRequest(
        new Request("https://firm.test/_next/static/app.js", {
          method: "POST",
        }),
      ),
    ).toBe(false);
    expect(
      shouldCacheRequest(new Request("https://firm.test/login")),
    ).toBe(false);
    expect(
      shouldCacheRequest(new Request("https://firm.test/clients/1")),
    ).toBe(false);
  });
});
