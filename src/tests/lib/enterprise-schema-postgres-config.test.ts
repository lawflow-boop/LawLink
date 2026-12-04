// @vitest-environment node
import { describe, expect, it } from "vitest";
import { resolveEnterpriseSchemaPostgresConfig } from "@/tests/integration/enterprise-schema-postgres-config";

describe("企业档案 PostgreSQL 集成测试环境守卫", () => {
  it("本地缺少专用 URL 时跳过", () => {
    expect(
      resolveEnterpriseSchemaPostgresConfig({
        DATABASE_URL: "postgresql://localhost/lawlink",
      }),
    ).toMatchObject({ mode: "skip" });
  });

  it("CI 缺少专用 URL 时失败且不回退 DATABASE_URL", () => {
    for (const ci of ["true", "1"]) {
      expect(
        resolveEnterpriseSchemaPostgresConfig({
          CI: ci,
          DATABASE_URL: "postgresql://localhost/lawlink_test",
        }),
      ).toMatchObject({ mode: "fail" });
    }
  });

  it("CI=false 或 CI=0 不启用严格 CI 守卫", () => {
    for (const ci of ["false", "0"]) {
      expect(
        resolveEnterpriseSchemaPostgresConfig({
          CI: ci,
          DATABASE_URL: "postgresql://localhost/lawlink_test",
        }),
      ).toMatchObject({ mode: "skip" });
    }
  });

  it("接受明确命名的隔离测试库", () => {
    expect(
      resolveEnterpriseSchemaPostgresConfig({
        ENTERPRISE_SCHEMA_TEST_DATABASE_URL:
          "postgresql://localhost/lawlink_integration",
      }),
    ).toEqual({
      mode: "run",
      url: "postgresql://localhost/lawlink_integration",
    });
  });

  it("接受非测试库名中的隔离 test schema", () => {
    const url =
      "postgresql://localhost/hindsight?schema=crm_counter_test_abcdef1234567890";
    expect(
      resolveEnterpriseSchemaPostgresConfig({
        ENTERPRISE_SCHEMA_TEST_DATABASE_URL: url,
      }),
    ).toEqual({ mode: "run", url });
  });

  it("拒绝 production/live/shared 标记", () => {
    for (const hostname of ["production-db", "lawlink-live", "shared-db"]) {
      expect(
        resolveEnterpriseSchemaPostgresConfig({
          ENTERPRISE_SCHEMA_TEST_DATABASE_URL: `postgresql://${hostname}/lawlink_test`,
        }),
      ).toMatchObject({ mode: "fail" });
    }
  });

  it("拒绝测试 schema 中的 production/live/shared 标记", () => {
    for (const schema of ["production", "integration_live", "shared_test"]) {
      expect(
        resolveEnterpriseSchemaPostgresConfig({
          ENTERPRISE_SCHEMA_TEST_DATABASE_URL: `postgresql://localhost/lawlink_test?schema=${schema}`,
        }),
      ).toMatchObject({ mode: "fail" });
    }
  });

  it("拒绝库名不含 test、ci 或 integration 的数据库", () => {
    for (const target of [
      "postgresql://localhost/lawlink",
      "postgresql://localhost/contest",
      "postgresql://localhost/hindsight?schema=public",
    ]) {
      expect(
        resolveEnterpriseSchemaPostgresConfig({
          ENTERPRISE_SCHEMA_TEST_DATABASE_URL: target,
        }),
      ).toMatchObject({ mode: "fail" });
    }
  });
});
