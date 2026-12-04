// @vitest-environment node
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const plan = readFileSync(
  path.join(
    process.cwd(),
    "docs",
    "plans",
    "2026-12-04-sales-customer-quick-create.md",
  ),
  "utf8",
);

const powershellBlocks = [
  ...plan.matchAll(/^```powershell\s*\r?\n([\s\S]*?)^```\s*$/gm),
].map((match) => match[1]);

const helperScripts = powershellBlocks
  .filter((block) => block.includes("function Capture-ProcessEnv"))
  .map((block) =>
    block.slice(
      block.indexOf("function Capture-ProcessEnv"),
      block.indexOf("$devDir = Assert-WorkspaceGeneratedDir"),
    ),
  );

describe("Task10 PowerShell 环境变量恢复 helper", () => {
  it("三个独立代码块都在子进程中正确恢复 absent、empty 和 nonempty Process 变量", () => {
    expect(helperScripts).toHaveLength(3);

    for (const [index, helperScript] of helperScripts.entries()) {
      expect(helperScript).toContain("function Restore-ProcessEnv");

      const script = `
$ErrorActionPreference = 'Stop'
${helperScript}

$names = @(
  'CODEX_TASK10_ENV_ABSENT',
  'CODEX_TASK10_ENV_EMPTY',
  'CODEX_TASK10_ENV_VALUE'
)
try {
  foreach ($name in $names) {
    if (Test-Path -LiteralPath "Env:$name") {
      Remove-Item -LiteralPath "Env:$name" -ErrorAction Stop
    }
  }

  $absent = Capture-ProcessEnv $names[0]
  [Environment]::SetEnvironmentVariable($names[0], 'temporary', 'Process')
  Restore-ProcessEnv $names[0] $absent
  if (Test-Path -LiteralPath "Env:$($names[0])") {
    throw 'absent restore left the variable defined'
  }

  [Environment]::SetEnvironmentVariable($names[1], '', 'Process')
  $empty = Capture-ProcessEnv $names[1]
  [Environment]::SetEnvironmentVariable($names[1], 'temporary', 'Process')
  Restore-ProcessEnv $names[1] $empty
  if (-not (Test-Path -LiteralPath "Env:$($names[1])")) {
    throw 'empty restore removed the variable'
  }
  if ([Environment]::GetEnvironmentVariable($names[1], 'Process') -cne '') {
    throw 'empty restore changed the value'
  }

  [Environment]::SetEnvironmentVariable($names[2], 'original', 'Process')
  $nonempty = Capture-ProcessEnv $names[2]
  [Environment]::SetEnvironmentVariable($names[2], 'temporary', 'Process')
  Restore-ProcessEnv $names[2] $nonempty
  if ([Environment]::GetEnvironmentVariable($names[2], 'Process') -cne 'original') {
    throw 'nonempty restore changed the value'
  }

  Write-Output 'ENV-RESTORE-OK'
}
finally {
  foreach ($name in $names) {
    if (Test-Path -LiteralPath "Env:$name") {
      Remove-Item -LiteralPath "Env:$name" -ErrorAction Stop
    }
  }
}
`;

      const result = spawnSync(
        "pwsh",
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
        { encoding: "utf8" },
      );

      const blockLabel = `PowerShell block ${index + 1}`;
      expect(result.error, blockLabel).toBeUndefined();
      expect(result.status, `${blockLabel}: ${result.stderr}`).toBe(0);
      expect(result.stdout, blockLabel).toContain("ENV-RESTORE-OK");
    }
  });
});
