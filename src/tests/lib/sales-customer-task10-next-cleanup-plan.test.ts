// @vitest-environment node
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const cleanupPlanTestPath =
  "src/tests/lib/sales-customer-task10-next-cleanup-plan.test.ts";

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

const guardScripts = powershellBlocks
  .filter((block) => block.includes("function Assert-WorkspaceGeneratedDir"))
  .map((block) =>
    block.slice(
      block.indexOf("function Assert-WorkspaceGeneratedDir"),
      block.indexOf("function Capture-ProcessEnv"),
    ),
  );

function blockContaining(fragment: string) {
  const block = powershellBlocks.find((item) => item.includes(fragment));
  expect(block, `missing PowerShell block containing ${fragment}`).toBeDefined();
  return block!;
}

function runPowerShell(script: string) {
  return spawnSync(
    "pwsh",
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8" },
  );
}

describe("Task10 Next 生成目录清理计划", () => {
  it("计划在 Task10 与 Task17 中明确接入清理计划测试", () => {
    const task10Start = plan.indexOf("## Task 10:");
    const task11Start = plan.indexOf("## Task 11:", task10Start);
    const task17Start = plan.indexOf("## Task 17:", task11Start);
    const task10 = plan.slice(task10Start, task11Start);
    const task17 = plan.slice(task17Start);
    const task10Step2 = task10.slice(
      task10.indexOf("**Step 2:"),
      task10.indexOf("**Step 3:"),
    );
    const task10Step4 = task10.slice(
      task10.indexOf("**Step 4:"),
      task10.indexOf("**Step 5:"),
    );
    const task10Step5 = task10.slice(task10.indexOf("**Step 5:"));

    expect(task10Start).toBeGreaterThan(-1);
    expect(task11Start).toBeGreaterThan(task10Start);
    expect(task17Start).toBeGreaterThan(task11Start);
    expect(task10).toContain(`- Create: \`${cleanupPlanTestPath}\``);
    expect(task10Step2).toContain("npx.cmd vitest run");
    expect(task10Step2).toContain(cleanupPlanTestPath);
    expect(task10Step4).toContain("npx.cmd vitest run");
    expect(task10Step4).toContain(cleanupPlanTestPath);
    expect(task10Step5).toContain(`"${cleanupPlanTestPath}"`);
    expect(task17).toContain("npx.cmd vitest run");
    expect(task17).toContain(cleanupPlanTestPath);
  });

  it("Task16 在 dev 命令后立即检查原生命令退出码", () => {
    const block = blockContaining("npx.cmd next dev");
    const commandIndex = block.indexOf("npx.cmd next dev");
    const following = block.slice(commandIndex, commandIndex + 260);

    expect(following).toMatch(/\$devExitCode\s*=\s*\$LASTEXITCODE/);
    expect(following).toContain("throw \"next dev failed with exit code");
  });

  it("拒绝 ReParsePoint 和 junction/symlink 目录", () => {
    expect(plan).toContain("Get-Item -LiteralPath $fullPath -Force");
    expect(plan).toContain("[IO.FileAttributes]::ReparsePoint");
    expect(plan).toContain("$item.LinkType");
    expect(plan).toContain("Resolve-Path -LiteralPath $fullPath");
    expect(plan).toContain(
      "Get-ChildItem -LiteralPath $fullPath -Recurse -Force -Attributes ReparsePoint",
    );
    expect(
      plan.match(
        /Get-ChildItem -LiteralPath \$fullPath -Recurse -Force -Attributes ReparsePoint/g,
      ),
    ).toHaveLength(3);
  });

  it("显式区分环境变量 absent/empty/nonempty 并断言恢复", () => {
    expect(plan).toContain("function Capture-ProcessEnv");
    expect(plan).toContain(
      "[Environment]::GetEnvironmentVariable($Name, 'Process')",
    );
    expect(plan).toContain(
      "[Environment]::SetEnvironmentVariable($Name, $Value, 'Process')",
    );
    expect(plan).toContain('$Existed = Test-Path -LiteralPath "Env:$Name"');
    expect(plan).toContain("$Captured.Existed");
    expect(plan).toContain('Remove-Item -LiteralPath "Env:$Name" -ErrorAction Stop');
    expect(plan).toContain("Restore-ProcessEnv");
    expect(plan).toContain("Environment variable restore mismatch");
    expect(plan.match(/function Capture-ProcessEnv/g)).toHaveLength(3);
    expect(plan.match(/function Restore-ProcessEnv/g)).toHaveLength(3);
  });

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

      const result = runPowerShell(script);
      const blockLabel = `PowerShell block ${index + 1}`;
      expect(result.error, blockLabel).toBeUndefined();
      expect(result.status, `${blockLabel}: ${result.stderr}`).toBe(0);
      expect(result.stdout, blockLabel).toContain("ENV-RESTORE-OK");
    }
  });

  it.runIf(process.platform === "win32")(
    "三个独立代码块都拒绝删除包含嵌套 junction 的生成目录",
    () => {
      expect(guardScripts).toHaveLength(3);

      for (const [index, guardScript] of guardScripts.entries()) {
        expect(guardScript).toContain("$nestedReparsePoints");

        const script = `
$ErrorActionPreference = 'Stop'
$root = Join-Path ([IO.Path]::GetTempPath()) (
  'lawlink-task10-guard-' + [guid]::NewGuid().ToString('N')
)
$workspace = Join-Path $root 'workspace'
$outside = Join-Path $root 'outside'
$generated = Join-Path $workspace '.next-build'
$junction = Join-Path $generated 'nested-junction'

try {
  New-Item -ItemType Directory -Path $workspace | Out-Null
  New-Item -ItemType Directory -Path $outside | Out-Null
  New-Item -ItemType Directory -Path $generated | Out-Null
  New-Item -ItemType Junction -Path $junction -Target $outside | Out-Null

${guardScript}

  $rejected = $false
  try {
    Assert-WorkspaceGeneratedDir $generated '.next-build' | Out-Null
  }
  catch {
    if (
      $_.Exception.Message -like
      'Refusing to delete directory containing reparse points:*'
    ) {
      $rejected = $true
    } else {
      throw
    }
  }
  if (-not $rejected) {
    throw 'nested junction was accepted'
  }
  Write-Output 'NESTED-REPARSE-REJECTED'
}
finally {
  if (Test-Path -LiteralPath $junction -ErrorAction SilentlyContinue) {
    Remove-Item -LiteralPath $junction -Force -ErrorAction Stop
  }
  if (Test-Path -LiteralPath $workspace -ErrorAction SilentlyContinue) {
    Remove-Item -LiteralPath $workspace -Recurse -Force -ErrorAction Stop
  }
  if (Test-Path -LiteralPath $outside -ErrorAction SilentlyContinue) {
    Remove-Item -LiteralPath $outside -Recurse -Force -ErrorAction Stop
  }
  if (Test-Path -LiteralPath $root -ErrorAction SilentlyContinue) {
    Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction Stop
  }
}
`;

        const result = runPowerShell(script);
        const blockLabel = `PowerShell block ${index + 1}`;
        expect(result.error, blockLabel).toBeUndefined();
        expect(result.status, `${blockLabel}: ${result.stderr}`).toBe(0);
        expect(result.stdout, blockLabel).toContain("NESTED-REPARSE-REJECTED");
      }
    },
  );

  it("清理后的残留检查包含 ignored 状态", () => {
    expect(plan).toContain(
      "git status --short --ignored -- .next-dev .next-build",
    );
    expect(plan).toContain("$residual");
    expect(plan).toContain("remains after cleanup");
  });

  it("不再使用全局 server-only stub 或静默删除环境变量", () => {
    expect(plan).not.toContain("src/tests/stubs/server-only.ts");
    expect(plan).not.toMatch(/Remove-Item\s+Env:[^\r\n]*SilentlyContinue/);
  });
});
