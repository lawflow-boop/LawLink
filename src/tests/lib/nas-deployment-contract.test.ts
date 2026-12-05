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
const dockerfilePath = path.join(root, "Dockerfile");
const packageJsonPath = path.join(root, "package.json");
const validAppImage = `ghcr.io/example/lawlink@sha256:${"a".repeat(64)}`;

type ComposePort =
  | string
  | {
      target?: string | number;
      published?: string | number;
      host_ip?: string;
      protocol?: string;
    };

type ComposeService = {
  image?: string;
  ports?: ComposePort[];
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
  networks?: Record<
    string,
    {
      driver?: string;
      internal?: boolean;
    }
  >;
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

type TestEnv = Record<string, string | undefined>;
type ValidatorEnv = TestEnv & {
  NODE_ENV: "development" | "production" | "test";
};

function validatorEnv(overrides: TestEnv = {}): ValidatorEnv {
  const nodeEnv =
    process.env.NODE_ENV === "development" ||
    process.env.NODE_ENV === "production"
      ? process.env.NODE_ENV
      : "test";
  const env: ValidatorEnv = {
    ...process.env,
    NODE_ENV: nodeEnv,
    LAWLINK_DOMAIN: "lawlink.example.com",
    LAWLINK_IMAGE: validAppImage,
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
    NAS_WG_IP: "10.88.0.2",
    NAS_WG_INTERFACE: "wg0",
    NAS_LAN_BIND_IP: "192.168.1.10",
    NAS_LAN_HTTPS_PORT: "9444",
    NEXTAUTH_URL: "https://lawlink.example.com",
    ...overrides,
  };
  if (!Object.hasOwn(overrides, "NEXTAUTH_URL")) {
    env.NEXTAUTH_URL = `https://${env.LAWLINK_DOMAIN}`;
  }
  return env;
}

function normalizePublishedPorts(service: ComposeService): string[] {
  return (service.ports ?? [])
    .map((port) => {
      if (typeof port === "string") {
        const [mapping, protocol = "tcp"] = port.split("/");
        const match = mapping.match(/^(?:(.+):)?(\d+):(\d+)$/);
        expect(match, `invalid Compose port mapping: ${port}`).not.toBeNull();
        const [, hostIp = "*", published, target] = match ?? [];
        return `${hostIp}:${published}:${target}/${protocol}`;
      }
      return `${port.host_ip ?? "*"}:${port.published}:${port.target}/${port.protocol ?? "tcp"}`;
    })
    .sort();
}

function requiredHostIp(variable: string): string {
  return `\${${variable}:?${variable} is required}`;
}

function requiredLanHttpsPort(): string {
  return "${NAS_LAN_HTTPS_PORT:?NAS_LAN_HTTPS_PORT is required}";
}

function stripCaddyComments(source: string): string {
  return source
    .split(/\r?\n/)
    .map((line) => {
      let quoted = false;
      for (let index = 0; index < line.length; index++) {
        const char = line[index];
        if (char === '"') quoted = !quoted;
        if (char === "#" && !quoted) return line.slice(0, index);
      }
      return line;
    })
    .join("\n");
}

function stripDockerComments(source: string): string {
  return source
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");
}

function mergeCompose(
  base: ComposeDocument,
  overlay: ComposeDocument,
): ComposeDocument {
  return {
    services: {
      ...base.services,
      ...overlay.services,
    },
    networks: {
      ...base.networks,
      ...overlay.networks,
    },
  };
}

function healthcheckScript(service: ComposeService): string {
  const command = service.healthcheck?.test ?? [];
  const nodeEvalIndex = command.indexOf("-e");
  expect(nodeEvalIndex).toBeGreaterThanOrEqual(0);
  return command[nodeEvalIndex + 1];
}

function runHealthcheck(script: string, mode: "ready" | "redirect" | "204") {
  const prelude = `
    const mode = ${JSON.stringify(mode)};
    globalThis.fetch = async (_url, options = {}) => {
      const manual = options.redirect === "manual";
      if (!manual) console.log("FOLLOWED_REDIRECT");
      if (mode === "redirect") {
        return manual
          ? { status: 307, ok: false }
          : { status: 200, ok: true };
      }
      if (mode === "204") {
        return { status: 204, ok: true };
      }
      return { status: 200, ok: true };
    };
  `;

  return spawnSync(process.execPath, ["-e", `${prelude}\n${script}`], {
    encoding: "utf8",
    env: validatorEnv(),
    timeout: 5_000,
    windowsHide: true,
  });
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
    expect(compose.networks?.backend?.internal).toBe(true);
  });

  it("应用不发布端口并同时加入 backend 与 edge", async () => {
    const compose = await readCompose();
    const app = compose.services.app;

    expect(app.ports).toBeUndefined();
    expect(new Set(app.networks)).toEqual(new Set(["backend", "edge"]));
  });

  it("Caddy 只加入 edge 且仅在 WireGuard 与 LAN 地址上发布端口", async () => {
    const compose = await readCompose();
    const caddy = compose.services.caddy;

    expect(caddy.networks).toEqual(["edge"]);
    expect(normalizePublishedPorts(caddy)).toEqual([
      `${requiredHostIp("NAS_LAN_BIND_IP")}:${requiredLanHttpsPort()}:443/tcp`,
      `${requiredHostIp("NAS_WG_IP")}:9080:80/tcp`,
      `${requiredHostIp("NAS_WG_IP")}:9443:443/tcp`,
    ]);
    for (const port of caddy.ports ?? []) {
      expect(typeof port).toBe("object");
      if (typeof port === "object") {
        expect(port.host_ip).toBeTruthy();
      }
    }
    expect(JSON.stringify(caddy.ports)).not.toMatch(/0\.0\.0\.0|"\*"|"::"/);
  });

  it("端口规范化保留显式 host_ip 且不依赖顺序", () => {
    expect(
      normalizePublishedPorts({
        ports: [
          {
            target: 443,
            published: requiredLanHttpsPort(),
            host_ip: requiredHostIp("NAS_LAN_BIND_IP"),
            protocol: "tcp",
          },
          {
            target: 80,
            published: 9080,
            host_ip: requiredHostIp("NAS_WG_IP"),
            protocol: "tcp",
          },
          {
            target: 443,
            published: 9443,
            host_ip: requiredHostIp("NAS_WG_IP"),
            protocol: "tcp",
          },
        ],
      }),
    ).toEqual([
      `${requiredHostIp("NAS_LAN_BIND_IP")}:${requiredLanHttpsPort()}:443/tcp`,
      `${requiredHostIp("NAS_WG_IP")}:9080:80/tcp`,
      `${requiredHostIp("NAS_WG_IP")}:9443:443/tcp`,
    ]);
  });

  it("数据库、应用和 Caddy 使用健康检查启动顺序", async () => {
    const compose = await readCompose();
    const { app, caddy, db } = compose.services;

    expect(db.healthcheck?.test?.join(" ")).toContain("pg_isready");
    expect(app.depends_on?.db.condition).toBe("service_healthy");
    expect(app.healthcheck?.test?.join(" ")).toContain("/api/ready");
    expect(caddy.depends_on?.app.condition).toBe("service_healthy");
    expect(caddy.healthcheck?.test?.join(" ")).toContain("2019/config");
  });

  it("app healthcheck 禁止跟随重定向且只接受 HTTP 200", async () => {
    const compose = await readCompose();
    const script = healthcheckScript(compose.services.app);
    const ready = runHealthcheck(script, "ready");
    const redirect = runHealthcheck(script, "redirect");
    const status204 = runHealthcheck(script, "204");

    expect(ready.status).toBe(0);
    expect(ready.stdout).not.toContain("FOLLOWED_REDIRECT");
    expect(redirect.status).not.toBe(0);
    expect(redirect.stdout).not.toContain("FOLLOWED_REDIRECT");
    expect(status204.status).not.toBe(0);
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
    const compose = mergeCompose(
      await readCompose(),
      await readCompose(initComposePath),
    );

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
    const base = await readCompose();
    const compose = mergeCompose(base, await readCompose(initComposePath));
    const init = compose.services.init;
    const initEnv = init.environment ?? {};

    expect(Object.keys(compose.services).sort()).toEqual([
      "app",
      "caddy",
      "db",
      "init",
    ]);
    expect(init.profiles).toEqual(["init"]);
    expect(init.networks).toEqual(["backend"]);
    expect(init.depends_on?.db.condition).toBe("service_healthy");
    expect(init.command?.join(" ")).toContain("npx prisma migrate deploy");
    expect(init.command?.join(" ")).toContain("npx prisma db seed");
    expect(init.command?.join(" ")).toContain(
      "node /app/deploy/validate-nas-env.mjs",
    );
    expect(init.volumes).toContain(
      "./scripts/validate-nas-env.mjs:/app/deploy/validate-nas-env.mjs:ro",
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
    expectRequiredInterpolation(initEnv.LAWLINK_IMAGE, "LAWLINK_IMAGE");
    expectRequiredInterpolation(initEnv.POSTGRES_DB, "POSTGRES_DB");
    expectRequiredInterpolation(initEnv.POSTGRES_USER, "POSTGRES_USER");
    expectRequiredInterpolation(
      initEnv.POSTGRES_PASSWORD,
      "POSTGRES_PASSWORD",
    );
    expectRequiredInterpolation(initEnv.NAS_WG_IP, "NAS_WG_IP");
    expectRequiredInterpolation(
      initEnv.NAS_WG_INTERFACE,
      "NAS_WG_INTERFACE",
    );
    expectRequiredInterpolation(
      initEnv.NAS_LAN_BIND_IP,
      "NAS_LAN_BIND_IP",
    );
    expectRequiredInterpolation(
      initEnv.NAS_LAN_HTTPS_PORT,
      "NAS_LAN_HTTPS_PORT",
    );
    expect(init.depends_on?.db.condition).toBe("service_healthy");
    expect(base.services.db.depends_on).toBeUndefined();
    for (const network of init.networks ?? []) {
      expect(compose.networks?.[network]).toBeDefined();
    }
  });

  it("运行镜像包含 seed 所需的源码、tsconfig、Prisma 与启动依赖", async () => {
    const dockerfile = await fs.readFile(dockerfilePath, "utf8");
    const runner = dockerfile.slice(
      dockerfile.indexOf("FROM ${NODE_IMAGE} AS runner"),
    );
    const packageJson = JSON.parse(
      await fs.readFile(packageJsonPath, "utf8"),
    ) as {
      prisma?: { seed?: string };
      devDependencies?: Record<string, string>;
    };

    expect(dockerfile).toContain("ARG NODE_IMAGE=node:22-alpine");
    expect(runner).toContain(
      "COPY --from=builder --chown=nextjs:nodejs /app/src ./src",
    );
    expect(runner).toContain(
      "COPY --from=builder --chown=nextjs:nodejs /app/tsconfig.json ./tsconfig.json",
    );
    expect(runner).toContain(
      "COPY --from=builder --chown=nextjs:nodejs /app/prisma ./prisma",
    );
    expect(runner).toContain(
      "COPY --from=builder --chown=nextjs:nodejs /app/node_modules ./node_modules",
    );
    expect(stripDockerComments(runner)).toMatch(
      /RUN mkdir -p \/app\/storage \/app\/imports \/app\/backups \/app\/deploy/,
    );
    expect(packageJson.prisma?.seed).toBe("tsx prisma/seed.ts");
    expect(packageJson.devDependencies?.tsx).toBeDefined();
  });

  it("测试直接声明 js-yaml 开发依赖", async () => {
    const packageJson = JSON.parse(
      await fs.readFile(packageJsonPath, "utf8"),
    ) as { devDependencies?: Record<string, string> };

    expect(packageJson.devDependencies?.["js-yaml"]).toBeDefined();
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

  it.each(["0.0.0.0", "::", "127.0.0.1", "203.0.113.10", "not-an-ip"])(
    "NAS 端口绑定拒绝通配、公网、回环或非法地址 NasLanBindIp=%s",
    (address) => {
      const result = runValidator(
        validatorEnv({ NAS_LAN_BIND_IP: address }),
      );

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("NAS_LAN_BIND_IP");
    },
  );

  it.each(["", "wg 0", "../wg0", "wg0;rm"])(
    "WireGuard 接口名拒绝非法值 %s",
    (interfaceName) => {
      const result = runValidator(
        validatorEnv({ NAS_WG_INTERFACE: interfaceName }),
      );

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("NAS_WG_INTERFACE");
    },
  );

  it.each(["", "0", "65536", "9443", "not-a-port"])(
    "LAN HTTPS 端口拒绝非法值或 UGOS 管理端口 %s",
    (port) => {
      const result = runValidator(
        validatorEnv({ NAS_LAN_HTTPS_PORT: port }),
      );

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("NAS_LAN_HTTPS_PORT");
    },
  );

  it.each(["0.0.0.0", "::", "127.0.0.1", "203.0.113.10", "not-an-ip"])(
    "WireGuard 端口绑定拒绝通配、公网、回环或非法地址 NasWgIp=%s",
    (address) => {
      const result = runValidator(validatorEnv({ NAS_WG_IP: address }));

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("NAS_WG_IP");
    },
  );

  it.each(["2.0.1", "latest", "main", "stable", "production"])(
    "生产应用镜像拒绝标签 %s 并要求 digest",
    (tag) => {
      const result = runValidator(
        validatorEnv({
          LAWLINK_IMAGE: `ghcr.io/example/lawlink:${tag}`,
        }),
      );

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("sha256 digest");
    },
  );

  it.each([
    "-lawlink.example.com",
    "lawlink-.example.com",
    "lawlink",
    `${"a".repeat(64)}.example.com`,
    `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(63)}`,
  ])("域名校验拒绝非法 DNS 域名 %s", (domain) => {
    const result = runValidator(
      validatorEnv({ LAWLINK_DOMAIN: domain }),
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("LAWLINK_DOMAIN");
  });

  it("拒绝复用数据库、会话和存储三个秘密", () => {
    const reused = Buffer.alloc(32, 3).toString("base64");
    const result = runValidator(
      validatorEnv({
        POSTGRES_PASSWORD: "c".repeat(64),
        NEXTAUTH_SECRET: reused,
        STORAGE_ENCRYPTION_KEY: reused,
      }),
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("must be distinct");
    expect(result.stderr).not.toContain("64 hexadecimal");
    expect(result.stderr).not.toContain("base64 for exactly");
  });

  it("四秘密互异校验包含管理员密码", () => {
    const reusedPassword = "d".repeat(64);
    const result = runValidator(
      validatorEnv({
        POSTGRES_PASSWORD: reusedPassword,
        SEED_ADMIN_PASSWORD: reusedPassword,
      }),
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("must be distinct");
  });

  it("base64 padding 等价编码不能绕过秘密互异校验", () => {
    const padded = Buffer.alloc(32, 4).toString("base64");
    const unpadded = padded.replace(/=+$/, "");
    const result = runValidator(
      validatorEnv({
        NEXTAUTH_SECRET: padded,
        STORAGE_ENCRYPTION_KEY: unpadded,
      }),
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("must be distinct");
  });

  it.each(["NEXTAUTH_SECRET", "STORAGE_ENCRYPTION_KEY"])(
    "管理员密码直接复用 %s 原文时必须拒绝",
    (secretName) => {
      const secret = Buffer.alloc(32, 5).toString("base64");
      const overrides: TestEnv = { SEED_ADMIN_PASSWORD: secret };
      overrides[secretName] = secret;

      const result = runValidator(validatorEnv(overrides));

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("must be distinct");
    },
  );

  it("拒绝包含大写字母的管理员邮箱", () => {
    const result = runValidator(
      validatorEnv({ SEED_ADMIN_EMAIL: "Admin@example.com" }),
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("lowercase");
  });

  it.each(["admin@example..com", "a@b.c"])(
    "邮箱校验与 NextAuth Zod 边界一致：%s",
    (email) => {
      const result = runValidator(
        validatorEnv({ SEED_ADMIN_EMAIL: email }),
      );

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("SEED_ADMIN_EMAIL");
    },
  );

  it("拒绝带首尾空白的管理员邮箱，避免校验值与 seed 实际值不一致", () => {
    const result = runValidator(
      validatorEnv({ SEED_ADMIN_EMAIL: " admin@example.com " }),
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("whitespace");
  });

  it.each(["192.168.1.10", "2001:db8::1"])(
    "域名校验拒绝 IP 字面量 %s",
    (domain) => {
      const result = runValidator(
        validatorEnv({ LAWLINK_DOMAIN: domain }),
      );

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("LAWLINK_DOMAIN");
    },
  );

  it("Caddy 从环境变量读取域名并保持内网反向代理", async () => {
    const caddy = await fs.readFile(caddyPath, "utf8");
    const activeConfig = stripCaddyComments(caddy);
    const activeDirectives = activeConfig
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    expect(caddy).toContain("{$LAWLINK_DOMAIN}");
    expect(caddy).not.toContain("lawlink.hlhlawyer.cn");
    expect(caddy).toContain("reverse_proxy app:3000");
    expect(activeConfig).toMatch(
      /http:\/\/\{\$LAWLINK_DOMAIN\}\s*\{[\s\S]*?X-LawLink-Node "nas"[\s\S]*?redir https:\/\/\{\$LAWLINK_DOMAIN\}\{uri\} 308/s,
    );
    expect(activeConfig).toMatch(
      /https:\/\/\{\$LAWLINK_DOMAIN\}\s*\{[\s\S]*?X-LawLink-Node "nas"[\s\S]*?reverse_proxy app:3000/s,
    );
    expect(
      activeConfig.match(/X-LawLink-Node "nas"/g),
    ).toHaveLength(2);
    expect(
      activeDirectives.some((line) =>
        /^(?:cache|cache_control)(?:\s|$)/i.test(line),
      ),
    ).toBe(false);
    expect(activeConfig).not.toMatch(/Cache-Control/i);
  });

  it("环境模板不含默认管理员凭据", async () => {
    const envExample = await fs.readFile(envExamplePath, "utf8");

    expect(envExample).not.toContain("admin@lawlink.local");
    expect(envExample).not.toContain("ChangeMe!2026");
    expect(envExample).toMatch(
      /LAWLINK_IMAGE=REPLACE_WITH_TESTED_ARM64_IMAGE_DIGEST/,
    );
    expect(envExample).toContain("SEED_ADMIN_PASSWORD=REPLACE_");
    expect(envExample).toContain("NAS_WG_IP=10.88.0.2");
    expect(envExample).toContain("NAS_LAN_BIND_IP=192.168.1.10");
    expect(envExample).toContain("NAS_WG_INTERFACE=wg0");
    expect(envExample).toContain("NAS_LAN_HTTPS_PORT=9444");
    expect(envExample).toContain("replace with the NAS actual private LAN IP");
    expect(envExample).not.toContain("REPLACE_WITH_NAS_PRIVATE_LAN_IP");
    expect(envExample).not.toMatch(
      /NAS_(?:WG_IP|LAN_BIND_IP)=0\.0\.0\.0/,
    );
  });

  it("初始化脚本静默校验、迁移、seed 后启动服务", async () => {
    const script = await fs.readFile(initScriptPath, "utf8");

    expect(script).toContain("config --quiet");
    expect(script).toContain("--profile init run --rm -T init");
    expect(script).toMatch(/docker compose[\s\S]* up -d --wait/);
  });

  it("README 记录安全初始化、base64 存储密钥与无备份风险", async () => {
    const readme = await fs.readFile(readmePath, "utf8");

    expect(readme).toContain("scripts/init.sh");
    expect(readme).toContain("npx prisma migrate deploy");
    expect(readme).toContain("npx prisma db seed");
    expect(readme).toContain("STORAGE_ENCRYPTION_KEY");
    expect(readme).toContain("openssl rand -base64 32");
    expect(readme).toContain("config --quiet");
    expect(readme).toContain("up --wait");
    expect(readme).toContain("NAS_WG_IP");
    expect(readme).toContain("NAS_LAN_BIND_IP");
    expect(readme).toContain("NAS_LAN_HTTPS_PORT");
    expect(readme).toContain("WireGuard 接口必须先存在");
    expect(readme).toContain("0.0.0.0");
    expect(readme).toContain("公网 IP");
    expect(readme).toContain("NAS 验收门槛");
    expect(readme).not.toContain("docker compose --env-file .env config\n");
    expect(readme).toMatch(/当前阶段[\s\S]*不启用自动备份/);
  });
});
