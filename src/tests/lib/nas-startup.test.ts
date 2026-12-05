// @vitest-environment node
import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createShellFixture } from "./support/shell-script";

const deployRoot = path.join(process.cwd(), "deploy/nas");
const wrapperPath = path.join(
  deployRoot,
  "scripts/start-after-wg.sh",
);
const unitPath = path.join(
  deployRoot,
  "systemd/lawlink-stack@.service",
);
const alertUnitPath = path.join(
  deployRoot,
  "systemd/lawlink-stack-alert@.service",
);
const readmePath = path.join(deployRoot, "README.md");
const initScriptPath = path.join(deployRoot, "scripts/init.sh");
const validatorPath = path.join(
  deployRoot,
  "scripts/validate-nas-env.mjs",
);
const validAppImage = `ghcr.io/example/lawlink@sha256:${"a".repeat(64)}`;

async function createStartupHarness(
  envOverrides: Record<string, string> = {},
) {
  const fixture = await createShellFixture();
  const envValues = {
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
    NEXTAUTH_URL: "https://lawlink.example.com",
    NAS_WG_IP: "10.88.0.2",
    NAS_WG_INTERFACE: "wg0",
    NAS_LAN_BIND_IP: "192.168.1.10",
    NAS_LAN_HTTPS_PORT: "9444",
    ...envOverrides,
  };
  const envPath = await fixture.writeText(
    "deploy/.env",
    [
      ...Object.entries(envValues).map(([key, value]) => `${key}=${value}`),
      "",
    ].join("\n"),
  );
  await fixture.writeText("deploy/compose.yaml", "name: lawlink\n");
  await fixture.writeText(
    "deploy/compose.init.yaml",
    "name: lawlink\nservices: {}\n",
  );
  await fixture.writeText(
    "deploy/scripts/validate-nas-env.mjs",
    "// runtime fixture\n",
  );

  const ipBin = await fixture.writeMock(
    "ip",
    `
if [[ " $* " == *" dev wg0 "* ]]; then
  if [[ "\${MOCK_WG_READY:-0}" == "1" || -f "$MOCK_STATE_DIR/wg-ready" ]]; then
    printf '%s\\n' '2: wg0    inet 10.88.0.2/24 scope global wg0'
  fi
  exit 0
fi
if [[ " $* " == *" -4 -o addr show "* ]]; then
  if [[ "\${MOCK_LAN_READY:-1}" == "1" ]]; then
    printf '%s\\n' '3: eth0    inet 192.168.1.10/24 scope global eth0'
  fi
  exit 0
fi
exit 2
`,
  );
  const sleepBin = await fixture.writeMock(
    "sleep",
    `
if [[ "\${MOCK_SLEEP_MAKES_WG_READY:-0}" == "1" ]]; then
  touch "$MOCK_STATE_DIR/wg-ready"
fi
`,
  );
  const dockerBin = await fixture.writeMock(
    "docker",
    `
printf '%s\\n' "$*" >> "$MOCK_STATE_DIR/docker.log"
if [[ "$*" == *"validate-nas-env.mjs"* ]]; then
  env_file=""
  previous=""
  for argument in "$@"; do
    if [[ "$previous" == "--env-file" ]]; then
      env_file="$argument"
    fi
    previous="$argument"
  done
  if [[ -z "$env_file" ]]; then
    echo "mock docker: --env-file missing" >&2
    exit 2
  fi
  set -a
  . "$env_file"
  set +a
  "$MOCK_NODE_BIN" "$MOCK_VALIDATOR_PATH"
  exit $?
fi
if [[ "\${MOCK_DOCKER_UP_FAIL:-0}" == "1" ]] &&
    [[ "$*" == *"up -d --wait"* ]]; then
  exit 1
fi
`,
  );

  return {
    fixture,
    env: {
      LAWLINK_DEPLOY_DIR: fixture.toBashPath(path.dirname(envPath)),
      LAWLINK_ENV_FILE: fixture.toBashPath(envPath),
      LAWLINK_WG_WAIT_TIMEOUT_SECONDS: "3",
      LAWLINK_WG_POLL_INTERVAL_SECONDS: "1",
      IP_BIN: ipBin,
      SLEEP_BIN: sleepBin,
      DOCKER_BIN: dockerBin,
      MOCK_NODE_BIN: fixture.toBashPath(process.execPath),
      MOCK_VALIDATOR_PATH: fixture.toBashPath(validatorPath),
    } satisfies NodeJS.ProcessEnv,
  };
}

describe("NAS 开机恢复契约", { timeout: 20_000 }, () => {
  it("systemd oneshot 在 WireGuard 后启动 Compose 且失败自动重试", async () => {
    const unit = await fs.readFile(unitPath, "utf8");
    const alertUnit = await fs.readFile(alertUnitPath, "utf8");

    expect(unit).toContain("After=docker.service");
    expect(unit).toContain("wg-quick@%i.service");
    expect(unit).toContain("PartOf=docker.service wg-quick@%i.service");
    expect(unit).toContain(
      "Environment=LAWLINK_EXPECTED_WG_INTERFACE=%i",
    );
    expect(unit).toContain("Type=oneshot");
    expect(unit).toContain("RemainAfterExit=yes");
    expect(unit).toContain("Restart=on-failure");
    expect(unit).toContain("RestartSec=10s");
    expect(unit).toContain("StartLimitIntervalSec=2h");
    expect(unit).toContain("StartLimitBurst=5");
    expect(unit).toContain(
      "Five starts can each consume TimeoutStartSec plus RestartSec",
    );
    expect(unit).toContain("OnFailure=lawlink-stack-alert@%i.service");
    expect(unit).toContain("TimeoutStartSec=");
    expect(unit).toContain("StandardOutput=journal");
    expect(unit).toContain("StandardError=journal");
    expect(unit).toContain(
      "ExecStart=/volume1/docker/lawlink/scripts/start-after-wg.sh",
    );
    expect(unit).toContain("WantedBy=multi-user.target");
    expect(alertUnit).toContain("Type=oneshot");
    expect(alertUnit).toContain("logger");
    expect(alertUnit).toContain("人工");
    expect(alertUnit).not.toContain("/bin/sh");
    expect(alertUnit).not.toMatch(/\s-c\s/);
    expect(alertUnit).toContain(
      "ExecStart=/usr/bin/logger -p daemon.err -t lawlink-stack-alert",
    );
  });

  it("等待 WireGuard 地址后执行 compose up --wait", async () => {
    const harness = await createStartupHarness();
    try {
      const result = harness.fixture.run(wrapperPath, [], {
        ...harness.env,
        MOCK_SLEEP_MAKES_WG_READY: "1",
      });

      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toContain("10.88.0.2");
      const dockerLog = await fs.readFile(
        path.join(harness.fixture.stateDir, "docker.log"),
        "utf8",
      );
      expect(dockerLog).toContain("validate-nas-env.mjs");
      expect(dockerLog).toContain("compose");
      expect(dockerLog).toContain("up -d --wait");
    } finally {
      await harness.fixture.cleanup();
    }
  });

  it("WireGuard 地址超时后 fail closed 且不启动 Compose", async () => {
    const harness = await createStartupHarness();
    try {
      const result = harness.fixture.run(wrapperPath, [], {
        ...harness.env,
        LAWLINK_WG_WAIT_TIMEOUT_SECONDS: "2",
      });

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("超时");
      await expect(
        fs.stat(path.join(harness.fixture.stateDir, "docker.log")),
      ).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await harness.fixture.cleanup();
    }
  });

  it("LAN 示例地址未分配时 fail closed 且不启动 Compose", async () => {
    const harness = await createStartupHarness();
    try {
      const result = harness.fixture.run(wrapperPath, [], {
        ...harness.env,
        MOCK_WG_READY: "1",
        MOCK_LAN_READY: "0",
      });

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("NAS_LAN_BIND_IP");
      await expect(
        fs.stat(path.join(harness.fixture.stateDir, "docker.log")),
      ).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await harness.fixture.cleanup();
    }
  });

  it.each([
    ["NAS_WG_IP", "203.0.113.10"],
    ["NAS_WG_IP", "127.0.0.1"],
    ["NAS_LAN_BIND_IP", "203.0.113.10"],
    ["NAS_LAN_BIND_IP", "0.0.0.0"],
  ])("启动前重新执行地址安全校验并拒绝 %s=%s", async (name, value) => {
    const harness = await createStartupHarness({ [name]: value });
    try {
      const result = harness.fixture.run(wrapperPath, [], harness.env);

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain(name);
      expect(result.stderr).toContain("RFC1918");
      await expect(
        fs.stat(path.join(harness.fixture.stateDir, "docker.log")),
      ).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await harness.fixture.cleanup();
    }
  });

  it("Docker Compose 启动失败时返回非零并记录日志", async () => {
    const harness = await createStartupHarness();
    try {
      const result = harness.fixture.run(wrapperPath, [], {
        ...harness.env,
        MOCK_SLEEP_MAKES_WG_READY: "1",
        MOCK_DOCKER_UP_FAIL: "1",
      });

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("compose up -d --wait failed");
      const dockerLog = await fs.readFile(
        path.join(harness.fixture.stateDir, "docker.log"),
        "utf8",
      );
      expect(dockerLog).toContain("up -d --wait");
    } finally {
      await harness.fixture.cleanup();
    }
  });

  it.each([
    {
      label: "弱管理员密码",
      overrides: { SEED_ADMIN_PASSWORD: "short-password" },
      expected: "SEED_ADMIN_PASSWORD",
    },
    {
      label: "浮动镜像标签",
      overrides: {
        LAWLINK_IMAGE: "ghcr.io/example/lawlink:latest",
      },
      expected: "LAWLINK_IMAGE",
    },
  ])(
    "完整环境 validator 在 Compose 前阻止$label",
    async ({ overrides, expected }) => {
      const harness = await createStartupHarness(overrides);
      try {
        const result = harness.fixture.run(wrapperPath, [], {
          ...harness.env,
          MOCK_WG_READY: "1",
        });

        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain(expected);
        const dockerLog = await fs.readFile(
          path.join(harness.fixture.stateDir, "docker.log"),
          "utf8",
        );
        expect(dockerLog).toContain("validate-nas-env.mjs");
        expect(dockerLog).not.toContain("up -d --wait");
      } finally {
        await harness.fixture.cleanup();
      }
    },
  );

  it("模板实例与 NAS_WG_INTERFACE 不一致时拒绝启动", async () => {
    const harness = await createStartupHarness();
    try {
      const result = harness.fixture.run(wrapperPath, [], {
        ...harness.env,
        LAWLINK_EXPECTED_WG_INTERFACE: "wg1",
      });

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("wg1");
      expect(result.stderr).toContain("NAS_WG_INTERFACE");
      await expect(
        fs.stat(path.join(harness.fixture.stateDir, "docker.log")),
      ).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await harness.fixture.cleanup();
    }
  });

  it("README 记录安装、启用、日志与 UGOS 等价入口", async () => {
    const readme = await fs.readFile(readmePath, "utf8");

    expect(readme).toContain("start-after-wg.sh");
    expect(readme).toContain("lawlink-stack@.service");
    expect(readme).toContain("lawlink-stack-alert@.service");
    expect(readme).toContain(
      "systemctl enable --now lawlink-stack@wg0.service",
    );
    expect(readme).toContain("systemctl restart lawlink-stack@wg0.service");
    expect(readme).toContain("journalctl -u lawlink-stack@wg0.service");
    expect(readme).toContain("人工");
    expect(readme).toContain("UGOS");
  });

  it("Shell 脚本使用 CDPATH='' 避免 SC1007", async () => {
    for (const scriptPath of [wrapperPath, initScriptPath]) {
      const script = await fs.readFile(scriptPath, "utf8");

      expect(script).not.toContain("CDPATH= cd");
      expect(script).toContain("CDPATH='' cd");
    }
  });
});
