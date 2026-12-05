// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const cleanupTestPaths = [
  "src/tests/lib/sales-customer-task10-next-cleanup-plan.test.ts",
  "src/tests/lib/sales-customer-task10-env-restore.test.ts",
  "src/tests/lib/sales-customer-task10-generated-dir-guard.test.ts",
] as const;

const plan = readFileSync(
  path.join(
    process.cwd(),
    "docs",
    "plans",
    "2026-12-04-sales-customer-quick-create.md",
  ),
  "utf8",
);

const releaseHandoff = readFileSync(
  path.join(
    process.cwd(),
    "docs",
    "verification",
    "2026-12-04-sales-customer-release-handoff.md",
  ),
  "utf8",
);

const powershellBlocks = [
  ...plan.matchAll(/^```powershell\s*\r?\n([\s\S]*?)^```\s*$/gm),
].map((match) => match[1]);

const releaseRunbookStart = releaseHandoff.indexOf("## 发布前控制");
const releaseRunbookEnd = releaseHandoff.indexOf("## 已知限制与后续项");
const releaseRunbook = releaseHandoff.slice(
  releaseRunbookStart,
  releaseRunbookEnd,
);
const releaseShellBlocks = [
  ...releaseRunbook.matchAll(/^```sh\s*\r?\n([\s\S]*?)^```\s*$/gm),
].map((match) => match[1]);

function blockContaining(fragment: string) {
  const block = powershellBlocks.find((item) => item.includes(fragment));
  expect(block, `missing PowerShell block containing ${fragment}`).toBeDefined();
  return block!;
}

function releaseShellBlockContaining(fragment: string) {
  const block = releaseShellBlocks.find((item) => item.includes(fragment));
  expect(
    block,
    `missing release shell block containing ${fragment}`,
  ).toBeDefined();
  return block!;
}

describe("Task10 Next 生成目录清理计划", () => {
  it("Task17 测试范围与发布 runbook 都 fail closed", () => {
    const task17Start = plan.indexOf("## Task 17:");
    const task17 = plan.slice(task17Start);
    const task17Step1 = task17.slice(
      task17.indexOf("**Step 1:"),
      task17.indexOf("**Step 2:"),
    );
    const testPaths =
      task17Step1.match(/src\/tests\/[^\s`]+/g)?.map((item) => item.trim()) ??
      [];

    const dedicatedIntegration =
      "src/tests/integration/crm-customer-entry.postgres.test.ts";
    expect(task17Step1).toContain(
      `npx.cmd vitest run --exclude ${dedicatedIntegration}`,
    );
    expect(testPaths).toHaveLength(25);
    expect(new Set(testPaths).size).toBe(25);
    expect(testPaths.filter((item) => item !== dedicatedIntegration)).toHaveLength(
      24,
    );
    for (const testPath of testPaths) {
      expect(existsSync(path.join(process.cwd(), testPath)), testPath).toBe(true);
    }
    expect(task17Step1).toContain(
      "npm.cmd run test:crm-customer-entry-postgres",
    );
    expect(task17Step1).toContain("20 passed");
    expect(task17Step1).not.toMatch(
      /crm-customer-create-accessibility|crm-customer-enterprise-picker|crm-customer-individual-form|crm-customer-create-submit/,
    );

    expect(releaseRunbookStart).toBeGreaterThan(-1);
    expect(releaseRunbookEnd).toBeGreaterThan(releaseRunbookStart);
    expect(releaseShellBlocks).toHaveLength(7);
    for (const block of releaseShellBlocks) {
      expect(block.trimStart()).toMatch(/^set -euo pipefail\b/);
    }

    const deliveryBlock = releaseShellBlockContaining(
      "IMAGE_PULL_AUTHORIZED_BY_RELEASE_OWNER",
    );
    expect(deliveryBlock).toContain('docker pull "$NEW_IMAGE_REFERENCE"');
    expect(deliveryBlock).toContain('docker load -i "$NEW_IMAGE_ARCHIVE_PATH"');
    expect(deliveryBlock).toContain("new_image_id=");
    expect(deliveryBlock).toContain(
      'ACTUAL_NEW_IMAGE_ID" != "$NEW_IMAGE_ID',
    );

    const currentImageBlock = releaseShellBlockContaining(
      "CURRENT_APPLICATION_IMAGE_ID",
    );
    expect(currentImageBlock).toContain(
      'docker inspect lawlink-app --format \'{{.Image}}\'',
    );
    expect(currentImageBlock).toContain(
      'docker image inspect "$CURRENT_APPLICATION_IMAGE_REFERENCE"',
    );
    expect(currentImageBlock).toContain(
      'REFERENCE_IMAGE_ID" != "$CURRENT_APPLICATION_IMAGE_ID',
    );
    expect(currentImageBlock).toContain("CURRENT_KNOWN_GOOD_TAG_STATUS='unverified'");

    const migrationBlock = releaseShellBlockContaining(
      "npx prisma migrate deploy",
    );
    const migrationIndex = migrationBlock.indexOf(
      "npx prisma migrate deploy",
    );
    const statusIndex = migrationBlock.indexOf(
      "npx prisma migrate status",
    );
    const columnIndex = migrationBlock.indexOf(
      "information_schema.columns",
    );
    expect(migrationBlock).toContain(
      'MIGRATION_IMAGE_ID" != "$NEW_IMAGE_ID',
    );
    expect(statusIndex).toBeGreaterThan(migrationIndex);
    expect(columnIndex).toBeGreaterThan(statusIndex);
    expect(migrationBlock).toContain(
      "grep -Fxq '20261204190000_sales_lead_contact_snapshot|true'",
    );

    const deployBlock = releaseShellBlockContaining(
      "deployment_target_image_id",
    );
    const deployInspectIndex = deployBlock.indexOf(
      'docker image inspect "$NEW_IMAGE_REFERENCE"',
    );
    const deployConfigIndex = deployBlock.indexOf("config --quiet");
    const stopIndex = deployBlock.indexOf("stop app");
    const upIndex = deployBlock.indexOf("up -d --no-deps --wait app");
    expect(deployInspectIndex).toBeGreaterThan(-1);
    expect(deployConfigIndex).toBeGreaterThan(deployInspectIndex);
    expect(stopIndex).toBeGreaterThan(deployConfigIndex);
    expect(upIndex).toBeGreaterThan(stopIndex);
    expect(deployBlock).toContain(
      'RUNNING_IMAGE_ID" != "$NEW_IMAGE_ID',
    );

    const healthBlock = releaseShellBlockContaining("/api/health");
    expect(
      healthBlock.match(/curl --fail --silent --show-error/g),
    ).toHaveLength(4);
    expect(healthBlock).not.toContain("compose.yaml ps");
    expect(healthBlock).toContain(
      'post-deploy health block detected a running image ID mismatch',
    );

    const rollbackBlock = releaseShellBlockContaining(
      "EXPECTED_ROLLBACK_IMAGE_ID",
    );
    const rollbackInspectIndex = rollbackBlock.indexOf(
      'docker image inspect "$CURRENT_APPLICATION_IMAGE_REFERENCE"',
    );
    const rollbackConfigIndex = rollbackBlock.indexOf("config --quiet");
    const rollbackStopIndex = rollbackBlock.indexOf("stop app");
    const rollbackUpIndex = rollbackBlock.indexOf(
      "up -d --no-deps --wait app",
    );
    expect(rollbackInspectIndex).toBeGreaterThan(-1);
    expect(rollbackConfigIndex).toBeGreaterThan(rollbackInspectIndex);
    expect(rollbackStopIndex).toBeGreaterThan(rollbackConfigIndex);
    expect(rollbackUpIndex).toBeGreaterThan(rollbackStopIndex);
    expect(rollbackBlock).toContain(
      'EXPECTED_ROLLBACK_IMAGE_ID" != "$CURRENT_APPLICATION_IMAGE_ID',
    );
    expect(rollbackBlock).toContain(
      'ACTUAL_ROLLBACK_REFERENCE" != "$CURRENT_APPLICATION_IMAGE_REFERENCE',
    );
    expect(rollbackBlock).toContain(
      'RUNNING_ROLLBACK_IMAGE_ID" != "$EXPECTED_ROLLBACK_IMAGE_ID',
    );
    expect(
      rollbackBlock.match(/curl --fail --silent --show-error/g),
    ).toHaveLength(2);
  });

  it("计划在 Task10 与 Task17 中明确接入三份清理测试", () => {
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
    expect(task10Step2).toContain("npx.cmd vitest run");
    expect(task10Step4).toContain("npx.cmd vitest run");
    expect(task17).toContain("npx.cmd vitest run");

    for (const testPath of cleanupTestPaths) {
      expect(task10).toContain(`- Create: \`${testPath}\``);
      expect(task10Step2).toContain(testPath);
      expect(task10Step4).toContain(testPath);
      expect(task10Step5).toContain(`"${testPath}"`);
      expect(task17).toContain(testPath);
    }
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
