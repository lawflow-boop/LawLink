// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  isCounterTestDatabaseUrl,
  resolveCounterPostgresConfig,
} from "@/tests/integration/counter-schema-postgres-config";
import { resolveEnterpriseSchemaPostgresConfig } from "@/tests/integration/enterprise-schema-postgres-config";

describe("CRM 计数器 PostgreSQL 集成测试环境守卫", () => {
  it("本地缺少专用 URL 时跳过，CI 缺少时失败", () => {
    const fallbackUrl =
      "postgresql://localhost/hindsight?schema=crm_counter_test_abc123";
    expect(
      resolveCounterPostgresConfig({
        DATABASE_URL: fallbackUrl,
      }),
    ).toMatchObject({
      mode: "skip",
    });
    expect(
      resolveCounterPostgresConfig({
        CI: "true",
        DATABASE_URL: fallbackUrl,
      }),
    ).toMatchObject({ mode: "fail" });
  });

  it.each(["TRUE", "True", "1"])(
    "CI 值不区分大小写并按严格模式处理：%s",
    (ci) => {
      expect(resolveCounterPostgresConfig({ CI: ci })).toMatchObject({
        mode: "fail",
      });
    },
  );

  it("CI=false 在本地按 skip 处理", () => {
    expect(
      resolveCounterPostgresConfig({ CI: "false" }),
    ).toMatchObject({ mode: "skip" });
  });

  it("接受精确命名的隔离计数 schema", () => {
    const url =
      "postgresql://localhost/hindsight?schema=crm_counter_test_abc123";
    expect(isCounterTestDatabaseUrl(url)).toBe(true);
    expect(
      resolveCounterPostgresConfig({
        CRM_COUNTER_TEST_DATABASE_URL: url,
      }),
    ).toEqual({ mode: "run", url });
  });

  it("拒绝缺失 schema", () => {
    expect(
      isCounterTestDatabaseUrl("postgresql://localhost/lawlink_test"),
    ).toBe(false);
    expect(
      isCounterTestDatabaseUrl(
        "postgresql://localhost/lawlink_test?schema=",
      ),
    ).toBe(false);
  });

  it.each([
    "postgresql://localhost/lawlink_test?schema=public",
    "postgresql://localhost/hindsight?schema=public",
    "postgresql://localhost/lawlink_test?schema=foo_test",
    "postgresql://localhost/lawlink_test?schema=integration_other",
    "postgresql://localhost/hindsight?schema=crm_counter_test_",
    "postgresql://localhost/hindsight?schema=crm_counter_test_ABC123",
    "postgresql://localhost/hindsight?schema=%20crm_counter_test_abc123",
    "postgresql://localhost/hindsight?schema=crm_counter_test_abc123%20",
    "postgresql://localhost/hindsight?schema=crm_counter_test_abc123&schema=public",
  ])("拒绝不安全或不精确的 schema：%s", (url) => {
    expect(isCounterTestDatabaseUrl(url)).toBe(false);
    expect(
      resolveCounterPostgresConfig({
        CRM_COUNTER_TEST_DATABASE_URL: url,
      }),
    ).toMatchObject({ mode: "fail" });
  });

  it.each([
    "postgresql://prod-db/hindsight?schema=crm_counter_test_abc123",
    "postgresql://localhost/lawlink_live?schema=crm_counter_test_abc123",
    "postgresql://localhost/hindsight?schema=crm_counter_test_prod",
    "postgresql://localhost/hindsight?schema=crm_counter_test_live_worker",
    "postgresql://localhost/hindsight?schema=crm_counter_test_shared",
  ])("拒绝 production/prod/live/shared 标记：%s", (url) => {
    expect(isCounterTestDatabaseUrl(url)).toBe(false);
  });

  it("共享企业 guard 仍只接受测试库名，不接受 schema-only 放宽", () => {
    expect(
      resolveEnterpriseSchemaPostgresConfig({
        ENTERPRISE_SCHEMA_TEST_DATABASE_URL:
          "postgresql://localhost/hindsight?schema=crm_counter_test_abc123",
      }),
    ).toMatchObject({ mode: "fail" });
  });
});
