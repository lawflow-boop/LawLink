export type EnterpriseSchemaPostgresConfig =
  | { mode: "run"; url: string }
  | { mode: "skip"; reason: string }
  | { mode: "fail"; reason: string };

const productionMarker =
  /(^|[-_.])(production|prod|live|shared)([-_.]|$)/i;
const testDatabaseName = /(^|[-_])(test|ci|integration)([-_]|$)/i;

export function resolveEnterpriseSchemaPostgresConfig(
  env: NodeJS.ProcessEnv,
): EnterpriseSchemaPostgresConfig {
  const configuredUrl = env.ENTERPRISE_SCHEMA_TEST_DATABASE_URL?.trim();
  const isCi = env.CI === "true" || env.CI === "1";

  if (!configuredUrl) {
    return isCi
      ? {
          mode: "fail",
          reason:
            "CI 必须设置 ENTERPRISE_SCHEMA_TEST_DATABASE_URL；禁止回退到通用 DATABASE_URL",
        }
      : {
          mode: "skip",
          reason: "本地未设置 ENTERPRISE_SCHEMA_TEST_DATABASE_URL",
        };
  }

  let parsed: URL;
  try {
    parsed = new URL(configuredUrl);
  } catch {
    return { mode: "fail", reason: "测试数据库 URL 无效" };
  }
  if (!["postgres:", "postgresql:"].includes(parsed.protocol)) {
    return { mode: "fail", reason: "测试数据库必须使用 PostgreSQL URL" };
  }

  const databaseName = decodeURIComponent(
    parsed.pathname.replace(/^\/+/, "").split("/")[0] ?? "",
  );
  const schemaName = parsed.searchParams.get("schema")?.trim();
  if (
    productionMarker.test(parsed.hostname) ||
    productionMarker.test(databaseName) ||
    (schemaName !== undefined && productionMarker.test(schemaName))
  ) {
    return {
      mode: "fail",
      reason: "测试数据库 URL 含明显的 production/live/shared 标记",
    };
  }
  if (
    !testDatabaseName.test(databaseName) &&
    !(schemaName && testDatabaseName.test(schemaName))
  ) {
    return {
      mode: "fail",
      reason: "测试数据库名或隔离 schema 必须包含 test、ci 或 integration",
    };
  }

  return { mode: "run", url: configuredUrl };
}
