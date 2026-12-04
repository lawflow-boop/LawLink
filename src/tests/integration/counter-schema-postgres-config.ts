export type CounterPostgresConfig =
  | { mode: "run"; url: string }
  | { mode: "skip"; reason: string }
  | { mode: "fail"; reason: string };

const productionMarker =
  /(^|[-_.])(production|prod|live|shared)([-_.]|$)/i;
const counterSchemaName = /^crm_counter_test_[a-z0-9_]+$/;

function counterTestUrlFailure(configuredUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(configuredUrl);
  } catch {
    return "计数器测试数据库 URL 无效";
  }
  if (!["postgres:", "postgresql:"].includes(parsed.protocol)) {
    return "计数器测试数据库必须使用 PostgreSQL URL";
  }

  let databaseName: string;
  try {
    databaseName = decodeURIComponent(
      parsed.pathname.replace(/^\/+/, "").split("/")[0] ?? "",
    );
  } catch {
    return "计数器测试数据库 URL 的库名编码无效";
  }
  const schemaValues = parsed.searchParams.getAll("schema");
  if (schemaValues.length !== 1) {
    return "计数器测试 URL 必须且只能指定一个 schema";
  }
  const schemaName = schemaValues[0] ?? "";
  if (!schemaName) {
    return "计数器测试 URL 必须显式指定 schema";
  }
  if (
    schemaName === "public" ||
    !counterSchemaName.test(schemaName)
  ) {
    return "计数器测试 schema 必须匹配 crm_counter_test_[a-z0-9_]+";
  }
  if (
    productionMarker.test(parsed.hostname) ||
    productionMarker.test(databaseName) ||
    productionMarker.test(schemaName)
  ) {
    return "计数器测试 URL 含明显的 production/prod/live/shared 标记";
  }
  return null;
}

export function isCounterTestDatabaseUrl(value: string) {
  return counterTestUrlFailure(value.trim()) === null;
}

export function resolveCounterPostgresConfig(
  env: NodeJS.ProcessEnv,
): CounterPostgresConfig {
  const configuredUrl = env.CRM_COUNTER_TEST_DATABASE_URL?.trim();
  const normalizedCi = env.CI?.trim().toLowerCase();
  const isCi = normalizedCi === "true" || normalizedCi === "1";

  if (!configuredUrl) {
    return isCi
      ? {
          mode: "fail",
          reason:
            "CI 必须设置 CRM_COUNTER_TEST_DATABASE_URL；禁止回退到通用 DATABASE_URL",
        }
      : {
          mode: "skip",
          reason: "本地未设置 CRM_COUNTER_TEST_DATABASE_URL",
        };
  }

  const failure = counterTestUrlFailure(configuredUrl);
  return failure
    ? { mode: "fail", reason: failure }
    : { mode: "run", url: configuredUrl };
}
