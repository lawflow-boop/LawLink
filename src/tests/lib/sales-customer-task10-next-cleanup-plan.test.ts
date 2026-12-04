// @vitest-environment node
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

function blockContaining(fragment: string) {
  const block = powershellBlocks.find((item) => item.includes(fragment));
  expect(block, `missing PowerShell block containing ${fragment}`).toBeDefined();
  return block!;
}

describe("Task10 Next 生成目录清理计划", () => {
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
  });

  it("使用 Process 级环境变量 helper 并在恢复后断言", () => {
    expect(plan).toContain(
      "[Environment]::GetEnvironmentVariable($Name, 'Process')",
    );
    expect(plan).toContain(
      "[Environment]::SetEnvironmentVariable($Name, $Value, 'Process')",
    );
    expect(plan).toContain("Restore-ProcessEnv");
    expect(plan).toContain("Environment variable restore mismatch");
  });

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
