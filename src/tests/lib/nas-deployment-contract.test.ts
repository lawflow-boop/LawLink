// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const requireModule = createRequire(import.meta.url);
const yaml = requireModule("js-yaml") as {
  load(input: string): unknown;
};

const root = process.cwd();
const deployRoot = path.join(root, "deploy/nas");
const composePath = path.join(deployRoot, "compose.yaml");
const initComposePath = path.join(deployRoot, "compose.init.yaml");
const caddyPath = path.join(deployRoot, "Caddyfile");
const envExamplePath = path.join(deployRoot, ".env.example");
const readmePath = path.join(deployRoot, "README.md");
const initScriptPath = path.join(deployRoot, "scripts/init.sh");
const validatorPath = path.join(deployRoot, "scripts/validate-nas-env.mjs");

type ComposeService = {
  image?: string;
  ports?: string[];
  networks?: string[];
  environment?: Record<string, string>;
  volumes?: string[];
  depends_on?: Record<string, { condition?: string }>;
  healthcheck?: { test?: string[] };
  logging?: {
    driver?: string;
    options?: Record<string, string>;
  };
  profiles?: string[];
  command?: string[];
};

type ComposeDocument = {
  services: Record<string, ComposeService>;
};

async function readCompose(filePath = composePath): Promise<ComposeDocument> {
  return yaml.load(await fs.readFile(filePath, "utf8")) as ComposeDocument;
}

function expectRequiredInterpolation(
  value: string | undefined,
  variable: string,
) {
  expect(value).toMatch(new RegExp(`^\\$\\{${variable}:\\?`));
}

function validatorEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    LAWLINK_DOMAIN: "lawlink.example.com",
    LAWLINK_IMAGE: "ghcr.io/example/lawlink:2.0.1",
    POSTGRES_DB: "lawlink",
    POSTGRES_USER: "lawlink",
    POSTGRES_PASSWORD: "a".repeat(64),
    NEXTAUTH_SECRET: Buffer.alloc(32, 1).toString("base64"),
    STORAGE_ENCRYPTION_KEY: Buffer.alloc(32, 2).toString("base64"),
    SEED_ADMIN_EMAIL: "admin@example.com",
    SEED_ADMIN_PASSWORD: "synthetic-admin-password-2026",
    SEED_ADMIN_NAME: "系统管理员",
    DISABLE_CRON: "0",
    BACKUP_CRON_ENABLED: "false",
    NEXTAUTH_URL: "https://lawlink.example.com",
    ...overrides,
  };
}

function runValidator(env: NodeJS.ProcessEnv) {
  return spawnSync(process.execPath, [validatorPath], {
    encoding: "utf8",
    env,
    windowsHide: true,
  });
}

describe("NAS 部署契约", () => {
  it("PostgreSQL 只加入 backend 且不发布宿主机端口", async () => {
    const compose = await readCompose();
    const db = compose.services.db;

    expect(db.ports).toBeUndefined();
    expect(db.networks).toEqual(["backend"]);
  });

  it("应用不发布端口并同时加入 backend 与 edge", async () => {
    const compose = await readCompose();
    const app = compose.services.app;

    expect(app.ports).toBeUndefined();
    expect(new Set(app.networks)).toEqual(new Set(["backend", "edge"]));
  });

  it("Caddy 只加入 edge 且只发布 9080:80 和 9443:443", async () => {
    const compose = await readCompose();
    const caddy = compose.services.caddy;

    expect(caddy.networks).toEqual(["edge"]);
    expect(caddy.ports).toEqual(["9080:80", "9443:443"]);
  });

  it("数据库、应用和 Caddy 使用健康检查启动顺序", async () => {
    const compose = await readCompose();
    const { app, caddy, db } = compose.services;

    expect(db.healthcheck?.test?.join(" ")).toContain("pg_isready");
    expect(app.depends_on?.db.condition).toBe("service_healthy");
    expect(app.healthcheck?.test?.join(" ")).toContain("/api/health");
    expect(caddy.depends_on?.app.condition).toBe("service_healthy");
  });

  it("关键目录使用显式 NAS bind mount 且不挂载无效日志和备份目录", async () => {
    const compose = await readCompose();
    const appVolumes = compose.services.app.volumes ?? [];
    const caddyVolumes = compose.services.caddy.volumes ?? [];

    expect(compose.services.db.volumes).toContain(
      "/volume1/docker/lawlink/postgres:/var/lib/postgresql/data",
    );
    expect(appVolumes).toContain(
      "/volume1/docker/lawlink/storage:/app/storage",
    );
    expect(appVolumes).toContain(
      "/volume1/docker/lawlink/imports:/app/imports",
    );
    expect(caddyVolumes).toContain(
      "/volume1/docker/lawlink/caddy-data:/data",
    );
    expect(caddyVolumes).toContain(
      "/volume1/docker/lawlink/caddy-config:/config",
    );
    expect(appVolumes.join("\n")).not.toMatch(/\/app\/(?:logs|backups)/);
  });

  it("所有服务启用 Docker 日志轮转", async () => {
    const compose = await readCompose();

    for (const service of Object.values(compose.services)) {
      expect(service.logging?.driver).toBe("json-file");
      expect(service.logging?.options?.["max-size"]).toBe("10m");
      expect(service.logging?.options?.["max-file"]).toBe("5");
    }
  });

  it("当前阶段显式禁用自动备份", async () => {
    const compose = await readCompose();

    expect(compose.services.app.environment?.BACKUP_CRON_ENABLED).toBe("false");
  });

  it("固定基础镜像版本且不使用 latest", async () => {
    const compose = await readCompose();

    expect(compose.services.db.image).toBe("postgres:16.9-alpine");
    expect(compose.services.caddy.image).toBe("caddy:2.10.0-alpine");
    expect(JSON.stringify(compose)).not.toMatch(/:latest(?:["@]|$)/);
  });

  it("运行时必填变量在 Compose 中 fail closed", async () => {
    const compose = await readCompose();
    const app = compose.services.app;
    const db = compose.services.db;
    const caddy = compose.services.caddy;

    expectRequiredInterpolation(app.image, "LAWLINK_IMAGE");
    expectRequiredInterpolation(db.environment?.POSTGRES_DB, "POSTGRES_DB");
    expectRequiredInterpolation(
      db.environment?.POSTGRES_USER,
      "POSTGRES_USER",
    );
    expectRequiredInterpolation(
      db.environment?.POSTGRES_PASSWORD,
      "POSTGRES_PASSWORD",
    );
    expectRequiredInterpolation(
      app.environment?.NEXTAUTH_SECRET,
      "NEXTAUTH_SECRET",
    );
    expectRequiredInterpolation(
      app.environment?.STORAGE_ENCRYPTION_KEY,
      "STORAGE_ENCRYPTION_KEY",
    );
    expectRequiredInterpolation(app.environment?.DISABLE_CRON, "DISABLE_CRON");
    expectRequiredInterpolation(
      caddy.environment?.LAWLINK_DOMAIN,
      "LAWLINK_DOMAIN",
    );
    expect(app.environment?.NEXTAUTH_URL).toBe(
      "https://${LAWLINK_DOMAIN:?LAWLINK_DOMAIN is required}",
    );
  });

  it("初始化服务执行 migrate 和幂等 seed，并校验安全变量", async () => {
    const compose = await readCompose(initComposePath);
    const init = compose.services.init;
    const initEnv = init.environment ?? {};

    expect(init.profiles).toEqual(["init"]);
    expect(init.networks).toEqual(["backend"]);
    expect(init.depends_on?.db.condition).toBe("service_healthy");
    expect(init.command?.join(" ")).toContain("npx prisma migrate deploy");
    expect(init.command?.join(" ")).toContain("npx prisma db seed");
    expect(init.command?.join(" ")).toContain(
      "node /opt/lawlink/validate-nas-env.mjs",
    );
    expect(init.volumes).toContain(
      "./scripts/validate-nas-env.mjs:/opt/lawlink/validate-nas-env.mjs:ro",
    );
    expect(init.volumes).toContain(
      "/volume1/docker/lawlink/storage:/app/storage",
    );
    expectRequiredInterpolation(
      initEnv.SEED_ADMIN_EMAIL,
      "SEED_ADMIN_EMAIL",
    );
    expectRequiredInterpolation(
      initEnv.SEED_ADMIN_PASSWORD,
      "SEED_ADMIN_PASSWORD",
    );
    expectRequiredInterpolation(
      initEnv.SEED_ADMIN_NAME,
      "SEED_ADMIN_NAME",
    );
  });

  it("环境校验拒绝默认管理员凭据和占位值", async () => {
    const defaultAdmin = runValidator(
      validatorEnv({
        SEED_ADMIN_EMAIL: "admin@lawlink.local",
        SEED_ADMIN_PASSWORD: "ChangeMe!2026",
      }),
    );
    const placeholder = runValidator(
      validatorEnv({ STORAGE_ENCRYPTION_KEY: "REPLACE_RANDOM" }),
    );

    expect(defaultAdmin.status).not.toBe(0);
    expect(defaultAdmin.stderr).toContain("SEED_ADMIN");
    expect(placeholder.status).not.toBe(0);
    expect(placeholder.stderr).toContain("STORAGE_ENCRYPTION_KEY");
  });

  it("环境校验接受合成强凭据并拒绝非法存储密钥", async () => {
    const valid = runValidator(validatorEnv());
    const invalidStorageKey = runValidator(
      validatorEnv({ STORAGE_ENCRYPTION_KEY: "not-a-32-byte-base64-key" }),
    );

    expect(valid.status, valid.stderr).toBe(0);
    expect(invalidStorageKey.status).not.toBe(0);
    expect(invalidStorageKey.stderr).toContain("STORAGE_ENCRYPTION_KEY");
  });

  it("Caddy 从环境变量读取域名并保持内网反向代理", async () => {
    const caddy = await fs.readFile(caddyPath, "utf8");

    expect(caddy).toContain("{$LAWLINK_DOMAIN}");
    expect(caddy).not.toContain("lawlink.hlhlawyer.cn");
    expect(caddy).toContain("reverse_proxy app:3000");
    expect(caddy).not.toMatch(/cache/i);
  });

  it("环境模板不含默认管理员凭据", async () => {
    const envExample = await fs.readFile(envExamplePath, "utf8");

    expect(envExample).not.toContain("admin@lawlink.local");
    expect(envExample).not.toContain("ChangeMe!2026");
    expect(envExample).toContain("SEED_ADMIN_PASSWORD=REPLACE_");
  });

  it("初始化脚本静默校验、迁移、seed 后启动服务", async () => {
    const script = await fs.readFile(initScriptPath, "utf8");

    expect(script).toContain("config --quiet");
    expect(script).toContain("--profile init run --rm -T init");
    expect(script).toContain("up -d");
  });

  it("README 记录安全初始化、base64 存储密钥与无备份风险", async () => {
    const readme = await fs.readFile(readmePath, "utf8");

    expect(readme).toContain("scripts/init.sh");
    expect(readme).toContain("npx prisma migrate deploy");
    expect(readme).toContain("npx prisma db seed");
    expect(readme).toContain("STORAGE_ENCRYPTION_KEY");
    expect(readme).toContain("openssl rand -base64 32");
    expect(readme).toContain("config --quiet");
    expect(readme).not.toContain("docker compose --env-file .env config\n");
    expect(readme).toMatch(/当前阶段.*不启用自动备份/s);
  });
});
