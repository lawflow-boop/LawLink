import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const windowsBashCandidates = [
  path.join("C:\\", "Program Files", "Git", "bin", "bash.exe"),
  path.join("C:\\", "Program Files", "Git", "usr", "bin", "bash.exe"),
  path.join("C:\\", "Program Files (x86)", "Git", "bin", "bash.exe"),
];

function resolveBash(): string {
  const candidates =
    process.platform === "win32"
      ? windowsBashCandidates
      : ["/usr/bin/bash", "/bin/bash"];
  const bashPath = candidates.find((candidate) => existsSync(candidate));
  if (!bashPath) {
    throw new Error("Bash is required for deployment script behavior tests");
  }
  return bashPath;
}

function toBashPath(filePath: string): string {
  const resolved = path.resolve(filePath);
  if (process.platform !== "win32") return resolved;

  const match = resolved.match(/^([A-Za-z]):\\(.*)$/);
  if (!match) {
    throw new Error(`Cannot convert Windows path for Bash: ${resolved}`);
  }
  const [, drive, remainder] = match;
  return `/${drive.toLowerCase()}/${remainder.replaceAll("\\", "/")}`;
}

export async function createShellFixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "lawlink-shell-"));
  const binDir = path.join(root, "bin");
  const stateDir = path.join(root, "state");
  await Promise.all([
    fs.mkdir(binDir, { recursive: true }),
    fs.mkdir(stateDir, { recursive: true }),
  ]);

  const bashPath = resolveBash();

  return {
    root,
    stateDir,
    bashPath,
    toBashPath,
    async writeText(relativePath: string, content: string) {
      const filePath = path.join(root, relativePath);
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, content, "utf8");
      return filePath;
    },
    async writeMock(name: string, body: string) {
      const filePath = path.join(binDir, name);
      await fs.writeFile(
        filePath,
        `#!/usr/bin/env bash\nset -euo pipefail\n${body}\n`,
        { encoding: "utf8", mode: 0o755 },
      );
      await fs.chmod(filePath, 0o755);
      return toBashPath(filePath);
    },
    run(scriptPath: string, args: string[], env: NodeJS.ProcessEnv = {}) {
      return spawnSync(bashPath, [toBashPath(scriptPath), ...args], {
        cwd: root,
        encoding: "utf8",
        env: {
          ...process.env,
          MOCK_STATE_DIR: toBashPath(stateDir),
          ...env,
        },
        timeout: 30_000,
        windowsHide: true,
      });
    },
    async cleanup() {
      await fs.rm(root, { recursive: true, force: true });
    },
  };
}
