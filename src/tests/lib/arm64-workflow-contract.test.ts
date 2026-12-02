// @vitest-environment node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const workflowPath = path.join(root, ".github/workflows/lawlink-arm64.yml");
const digestScriptPath = path.join(root, "scripts/write-image-digest.mjs");

async function readWorkflow() {
  try {
    return await fs.readFile(workflowPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return "";
    }
    throw error;
  }
}

function runDigestScript(outputPath: string, summaryPath: string, digest: string) {
  return spawnSync(
    process.execPath,
    [
      digestScriptPath,
      "--image",
      "ghcr.io/example/lawlink",
      "--digest",
      digest,
      "--platform",
      "linux/arm64",
      "--output",
      outputPath,
    ],
    {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_SHA: "0123456789abcdef0123456789abcdef01234567",
        GITHUB_SERVER_URL: "https://github.com",
        GITHUB_REPOSITORY: "example/lawlink",
        GITHUB_RUN_ID: "123456789",
        GITHUB_STEP_SUMMARY: summaryPath,
      },
    },
  );
}

describe("ARM64 镜像构建契约", () => {
  it("支持手动和版本标签触发", async () => {
    const workflow = await readWorkflow();

    expect(workflow).toMatch(/^on:\s*$/m);
    expect(workflow).toContain("workflow_dispatch:");
    expect(workflow).toMatch(/tags:\s*\n\s*-\s*["']?v\*/);
  });

  it("使用 Buildx 和现有 Dockerfile 只构建 linux/arm64 并推送", async () => {
    const workflow = await readWorkflow();

    expect(workflow).toContain("docker/setup-qemu-action@");
    expect(workflow).toContain("docker/setup-buildx-action@");
    expect(workflow).toContain("uses: docker/build-push-action@");
    expect(workflow).toContain("file: ./Dockerfile");
    expect(workflow).toContain("platforms: linux/arm64");
    expect(workflow).not.toMatch(/platforms:.*linux\/amd64/);
    expect(workflow).toContain("push: true");
  });

  it("允许配置私有 registry 且凭据只来自 GitHub secrets", async () => {
    const workflow = await readWorkflow();

    expect(workflow).toContain("vars.LAWLINK_REGISTRY");
    expect(workflow).toContain("vars.LAWLINK_IMAGE_NAME");
    expect(workflow).toContain("secrets.LAWLINK_REGISTRY_USERNAME");
    expect(workflow).toContain("secrets.LAWLINK_REGISTRY_PASSWORD");
    expect(workflow).not.toMatch(/ghp_[A-Za-z0-9]+|github_pat_[A-Za-z0-9_]+/);
  });

  it("把一次性构建输出的 digest 写入摘要并上传为 artifact", async () => {
    const workflow = await readWorkflow();

    expect(workflow).toContain("id: build");
    expect(workflow).toContain("steps.build.outputs.digest");
    expect(workflow).toContain("scripts/write-image-digest.mjs");
    expect(workflow).toContain("actions/upload-artifact@");
    expect(workflow).toContain("lawlink-arm64-image-digest.json");
  });

  it("digest 脚本生成可验证的不可变镜像引用", async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "lawlink-digest-"));
    const outputPath = path.join(tempDir, "image-digest.json");
    const summaryPath = path.join(tempDir, "summary.md");
    const digest = `sha256:${"a".repeat(64)}`;

    try {
      expect(existsSync(digestScriptPath)).toBe(true);

      const result = runDigestScript(outputPath, summaryPath, digest);
      expect(result.status, result.stderr).toBe(0);

      const record = JSON.parse(await fs.readFile(outputPath, "utf8")) as {
        platform: string;
        digest: string;
        reference: string;
        sourceSha: string;
      };
      expect(record).toMatchObject({
        platform: "linux/arm64",
        digest,
        reference: `ghcr.io/example/lawlink@${digest}`,
        sourceSha: "0123456789abcdef0123456789abcdef01234567",
      });

      const summary = await fs.readFile(summaryPath, "utf8");
      expect(summary).toContain("Linux/ARM64");
      expect(summary).toContain(`ghcr.io/example/lawlink@${digest}`);
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("digest 脚本拒绝不符合 sha256 格式的输入", async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "lawlink-digest-"));
    const outputPath = path.join(tempDir, "image-digest.json");
    const summaryPath = path.join(tempDir, "summary.md");

    try {
      expect(existsSync(digestScriptPath)).toBe(true);

      const result = runDigestScript(outputPath, summaryPath, "latest");
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("sha256");
      expect(existsSync(outputPath)).toBe(false);
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });
});
