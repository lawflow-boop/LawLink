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

  it("父级 boundary 与 CRM 深层 fallback 除诊断标记外使用同一 403 UI", () => {
    const appHtml = renderToStaticMarkup(createElement(AppForbidden));
    const crmHtml = renderToStaticMarkup(createElement(CrmForbidden));

    expect(appHtml).toContain('data-forbidden-boundary="route-group"');
    expect(crmHtml).toContain('data-forbidden-boundary="crm-segment"');
    expect(
      appHtml.replace(
        ' data-forbidden-boundary="route-group"',
        "",
      ),
    ).toBe(
      crmHtml.replace(
        ' data-forbidden-boundary="crm-segment"',
        "",
      ),
    );
  });
});
