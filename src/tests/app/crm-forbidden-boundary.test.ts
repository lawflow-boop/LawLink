// @vitest-environment node
import { existsSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import AppForbidden from "@/app/(app)/forbidden";
import CrmForbidden from "@/app/(app)/crm/forbidden";

const appRoot = path.join(process.cwd(), "src", "app", "(app)");
const appForbidden = path.join(appRoot, "forbidden.tsx");
const crmSegment = path.join(appRoot, "crm");
const crmForbidden = path.join(crmSegment, "forbidden.tsx");

describe("CRM forbidden 路由边界", () => {
  it("CrmLayout 的拒绝由 crm segment 的父级 (app) boundary 捕获", () => {
    expect(existsSync(appForbidden)).toBe(true);
    expect(existsSync(crmForbidden)).toBe(true);

    expect(appForbidden.startsWith(`${crmSegment}${path.sep}`)).toBe(false);
    expect(crmForbidden.startsWith(`${crmSegment}${path.sep}`)).toBe(true);
  });

  it("route-group boundary 使用泛化文案且不提供销售机会循环入口", () => {
    const appHtml = renderToStaticMarkup(createElement(AppForbidden));

    expect(appHtml).toContain('data-forbidden-boundary="route-group"');
    expect(appHtml).toContain("403 · 无权访问此页面");
    expect(appHtml).toContain('href="/"');
    expect(appHtml).not.toContain("/crm/leads");
    expect(appHtml).not.toContain("返回销售机会");
    expect(appHtml).not.toContain("客户资料");
  });

  it("CRM segment fallback 保留客户经营文案和销售机会入口", () => {
    const crmHtml = renderToStaticMarkup(createElement(CrmForbidden));

    expect(crmHtml).toContain('data-forbidden-boundary="crm-segment"');
    expect(crmHtml).toContain("403 · 无权访问客户经营");
    expect(crmHtml).toContain('href="/crm/leads"');
    expect(crmHtml).toContain("返回销售机会");
    expect(crmHtml).toContain('href="/"');
  });
});
