// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  expectPwshSucceeded,
  getPwshAvailability,
  PWSH_TEST_TIMEOUT_MS,
  runPwsh,
} from "./support/pwsh";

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

const guardScripts = powershellBlocks
  .filter((block) => block.includes("function Assert-WorkspaceGeneratedDir"))
  .map((block) =>
    block.slice(
      block.indexOf("function Assert-WorkspaceGeneratedDir"),
      block.indexOf("function Capture-ProcessEnv"),
    ),
  );

const pwsh = getPwshAvailability();

describe("Task10 生成目录删除保护", () => {
  it.runIf(process.platform === "win32" && pwsh.available)(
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

        const result = runPwsh(script);
        const blockLabel = `PowerShell block ${index + 1}`;
        expectPwshSucceeded(blockLabel, result);
        expect(result.stdout, blockLabel).toContain("NESTED-REPARSE-REJECTED");
      }
    },
    PWSH_TEST_TIMEOUT_MS,
  );
});
