// @vitest-environment node
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveEnterpriseSchemaPostgresConfig } from "@/tests/integration/enterprise-schema-postgres-config";

interface WorkflowStep {
  name?: string;
  run?: string;
  if?: string;
  env?: Record<string, string>;
  "continue-on-error"?: boolean;
}

interface WorkflowJob {
  env?: Record<string, string>;
  "timeout-minutes"?: number;
  services?: {
    postgres?: {
      image?: string;
      env?: Record<string, string>;
      options?: string;
    };
  };
  steps?: WorkflowStep[];
}

interface Workflow {
  jobs?: {
    verify?: WorkflowJob;
  };
}

const require = createRequire(import.meta.url);
const yaml = require("js-yaml") as {
  load(source: string): unknown;
};

const workflowPath = path.join(process.cwd(), ".github/workflows/ci.yml");

const readWorkflow = async () => {
  try {
    return await fs.readFile(workflowPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return "";
    }
    throw error;
  }
};

const parseWorkflow = (source: string) =>
  (source.trim() ? yaml.load(source) : {}) as Workflow;

const findStep = (workflow: Workflow, marker: string) =>
  workflow.jobs?.verify?.steps?.find((step) =>
    `${step.name ?? ""}\n${step.run ?? ""}`.includes(marker),
  );

const stepIndex = (workflow: Workflow, marker: string) =>
  workflow.jobs?.verify?.steps?.findIndex((step) =>
    `${step.name ?? ""}\n${step.run ?? ""}`.includes(marker),
  ) ?? -1;

describe("CI 企业档案 PostgreSQL 接线", () => {
  it("PostgreSQL service 健康检查使用维护库", async () => {
    const workflow = parseWorkflow(await readWorkflow());
    const postgres = workflow.jobs?.verify?.services?.postgres;

    expect(postgres?.image).toBe("postgres:16");
    expect(postgres?.env?.POSTGRES_USER).toBe("lawlink");
    expect(postgres?.env?.POSTGRES_DB).toBe("postgres");
    expect(postgres?.options).toContain("pg_isready");
    expect(postgres?.options).toContain("-d postgres");
  });

  it("主测试库与集成测试库统一为本地 lawlink_ci", async () => {
    const source = await readWorkflow();
    const workflow = parseWorkflow(source);
    const env = workflow.jobs?.verify?.env ?? {};
    const databaseUrl = new URL(env.DATABASE_URL ?? "");
    const integrationUrl = new URL(
      env.ENTERPRISE_SCHEMA_TEST_DATABASE_URL ?? "",
    );
    const shadowUrl = new URL(env.SHADOW_DATABASE_URL ?? "");

    expect(env.CI).toBe("true");
    expect(databaseUrl.hostname).toBe("localhost");
    expect(databaseUrl.pathname).toBe("/lawlink_ci");
    expect(integrationUrl.toString()).toBe(databaseUrl.toString());
    expect(shadowUrl.hostname).toBe("localhost");
    expect(shadowUrl.pathname).toBe("/lawlink_shadow");
    expect(env.DATABASE_URL).not.toContain("secrets.");
    expect(env.ENTERPRISE_SCHEMA_TEST_DATABASE_URL).not.toContain("secrets.");
    expect(resolveEnterpriseSchemaPostgresConfig(env)).toEqual({
      mode: "run",
      url: env.ENTERPRISE_SCHEMA_TEST_DATABASE_URL,
    });
    const urls = source.match(/postgresql:\/\/[^\s"']+/g) ?? [];
    expect(urls.length).toBeGreaterThanOrEqual(4);
    for (const url of urls) {
      expect(new URL(url).hostname).toBe("localhost");
    }
  });

  it("先创建隔离库，再迁移，再 typecheck 和全量测试", async () => {
    const workflow = parseWorkflow(await readWorkflow());
    const create = stepIndex(workflow, "CREATE DATABASE lawlink_ci");
    const migrate = stepIndex(workflow, "prisma migrate deploy");
    const typecheck = stepIndex(workflow, "npm run typecheck");
    const genericTest = stepIndex(
      workflow,
      "npx vitest run --exclude src/tests/integration/crm-customer-entry.postgres.test.ts",
    );
    const dedicatedTest = stepIndex(
      workflow,
      "npm run test:crm-customer-entry-postgres",
    );
    const build = stepIndex(workflow, "npm run build");

    expect(create).toBeGreaterThanOrEqual(0);
    expect(migrate).toBeGreaterThan(create);
    expect(typecheck).toBeGreaterThan(migrate);
    expect(genericTest).toBeGreaterThan(typecheck);
    expect(dedicatedTest).toBeGreaterThan(genericTest);
    expect(build).toBeGreaterThan(dedicatedTest);
    expect(findStep(workflow, "CREATE DATABASE lawlink_shadow")).toBeDefined();
    expect(
      findStep(
        workflow,
        "npx vitest run --exclude src/tests/integration/crm-customer-entry.postgres.test.ts",
      )?.run?.trim(),
    ).toBe(
      "npx vitest run --exclude src/tests/integration/crm-customer-entry.postgres.test.ts",
    );
    expect(
      findStep(workflow, "npm run test:crm-customer-entry-postgres")
        ?.run?.trim(),
    ).toBe(
      "npm run test:crm-customer-entry-postgres",
    );
  });

  it("CI 总超时 30 分钟，只创建和迁移一次，测试不可失败后继续", async () => {
    const workflow = parseWorkflow(await readWorkflow());
    const steps = workflow.jobs?.verify?.steps ?? [];
    const createSteps = steps.filter((step) =>
      step.run?.includes("CREATE DATABASE lawlink_ci"),
    );
    const migrateSteps = steps.filter((step) =>
      step.run?.includes("prisma migrate deploy"),
    );
    const genericTestStep = findStep(
      workflow,
      "npx vitest run --exclude src/tests/integration/crm-customer-entry.postgres.test.ts",
    );
    const dedicatedTestStep = findStep(
      workflow,
      "npm run test:crm-customer-entry-postgres",
    );

    expect(workflow.jobs?.verify?.["timeout-minutes"]).toBe(30);
    expect(createSteps).toHaveLength(1);
    expect(migrateSteps).toHaveLength(1);
    expect(migrateSteps[0]?.["continue-on-error"]).not.toBe(true);
    expect(genericTestStep?.["continue-on-error"]).not.toBe(true);
    expect(dedicatedTestStep?.["continue-on-error"]).not.toBe(true);
    expect(genericTestStep?.if).toBeUndefined();
    expect(dedicatedTestStep?.if).toBeUndefined();
  });
});
