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
  "systemd/lawlink-stack.service",
);
const readmePath = path.join(deployRoot, "README.md");

async function createStartupHarness() {
  const fixture = await createShellFixture();
  const envPath = await fixture.writeText(
    "deploy/.env",
    [
      "NAS_WG_IP=10.88.0.2",
      "NAS_WG_INTERFACE=wg0",
      "NAS_LAN_BIND_IP=192.168.1.10",
      "",
    ].join("\n"),
  );
  await fixture.writeText("deploy/compose.yaml", "name: lawlink\n");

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
    `printf '%s\\n' "$*" >> "$MOCK_STATE_DIR/docker.log"`,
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
    } satisfies NodeJS.ProcessEnv,
  };
}

describe("NAS 开机恢复契约", () => {
  it("systemd oneshot 在 WireGuard 后启动 Compose 且失败自动重试", async () => {
    const unit = await fs.readFile(unitPath, "utf8");

    expect(unit).toContain("After=docker.service");
    expect(unit).toContain("wg-quick@wg0.service");
    expect(unit).toContain("Type=oneshot");
    expect(unit).toContain("RemainAfterExit=yes");
    expect(unit).toContain("Restart=on-failure");
    expect(unit).toContain("RestartSec=10s");
    expect(unit).toContain("StartLimitIntervalSec=0");
    expect(unit).toContain("TimeoutStartSec=");
    expect(unit).toContain("StandardOutput=journal");
    expect(unit).toContain("StandardError=journal");
    expect(unit).toContain(
      "ExecStart=/volume1/docker/lawlink/scripts/start-after-wg.sh",
    );
    expect(unit).toContain("WantedBy=multi-user.target");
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

  it("README 记录安装、启用、日志与 UGOS 等价入口", async () => {
    const readme = await fs.readFile(readmePath, "utf8");

    expect(readme).toContain("start-after-wg.sh");
    expect(readme).toContain("lawlink-stack.service");
    expect(readme).toContain("systemctl enable --now lawlink-stack.service");
    expect(readme).toContain("systemctl restart lawlink-stack.service");
    expect(readme).toContain("journalctl -u lawlink-stack.service");
    expect(readme).toContain("UGOS");
  });
});
