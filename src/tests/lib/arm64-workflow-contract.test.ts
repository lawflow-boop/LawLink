// @vitest-environment node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

interface WorkflowStep {
  name?: string;
  id?: string;
  uses?: string;
  run?: string;
  if?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
}

interface Workflow {
  on?: Record<string, unknown>;
  permissions?: Record<string, string>;
  jobs?: {
    build?: {
      steps?: WorkflowStep[];
    };
  };
}

const require = createRequire(import.meta.url);
const yaml = require("js-yaml") as {
  load(source: string): unknown;
};

const root = process.cwd();
const workflowPath = path.join(root, ".github/workflows/lawlink-arm64.yml");
const digestScriptPath = path.join(root, "scripts/write-image-digest.mjs");
const bashPath =
  process.platform === "win32"
    ? "C:\\Program Files\\Git\\bin\\bash.exe"
    : "bash";
const validDigest = `sha256:${"a".repeat(64)}`;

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

function parseWorkflow(source: string): Workflow {
  if (!source.trim()) {
    throw new Error("ARM64 workflow 不存在或为空");
  }

  const parsed = yaml.load(source);
  if (!parsed || typeof parsed !== "object") {
    throw new Error("ARM64 workflow 不是有效的 YAML 对象");
  }
  return parsed as Workflow;
}

function workflowSteps(workflow: Workflow) {
  const steps = workflow.jobs?.build?.steps;
  if (!Array.isArray(steps)) {
    throw new Error("ARM64 workflow 缺少 build job steps");
  }
  return steps;
}

function stepByName(workflow: Workflow, name: string) {
  const step = workflowSteps(workflow).find((candidate) => candidate.name === name);
  if (!step) {
    throw new Error(`ARM64 workflow 缺少步骤：${name}`);
  }
  return step;
}

function runDigestScript(args: string[], summaryPath?: string) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GITHUB_SHA: "0123456789abcdef0123456789abcdef01234567",
    GITHUB_SERVER_URL: "https://github.com",
    GITHUB_REPOSITORY: "example/lawlink",
    GITHUB_RUN_ID: "123456789",
  };
  if (summaryPath) {
    env.GITHUB_STEP_SUMMARY = summaryPath;
  } else {
    delete env.GITHUB_STEP_SUMMARY;
  }

  return spawnSync(process.execPath, [digestScriptPath, ...args], {
    cwd: root,
    encoding: "utf8",
    env,
  });
}

function digestArgs(
  outputPath: string,
  digest = validDigest,
  image = "ghcr.io/example/lawlink",
  platform = "linux/arm64",
) {
  return [
    "--image",
    image,
    "--digest",
    digest,
    "--platform",
    platform,
    "--output",
    outputPath,
  ];
}

function runShellStep(script: string, env: Record<string, string | undefined>) {
  return spawnSync(
    bashPath,
    ["--noprofile", "--norc", "-c", script],
    {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        ...env,
      },
    },
  );
}

describe("ARM64 镜像构建契约", () => {
  it("workflow 是可解析的 YAML，并支持手动和版本标签触发", async () => {
    const workflow = parseWorkflow(await readWorkflow());
    const triggers = workflow.on ?? {};

    expect(triggers).toHaveProperty("workflow_dispatch");
    expect(triggers).toHaveProperty("push");
    expect(triggers.push).toEqual({ tags: ["v*"] });
  });

  it("只授予 contents:read 和 packages:write，并固定所有 action SHA", async () => {
    const workflow = parseWorkflow(await readWorkflow());
    const remoteActions = workflowSteps(workflow)
      .flatMap((step) => (step.uses ? [step.uses] : []));

    expect(workflow.permissions).toEqual({
      contents: "read",
      packages: "write",
    });
    expect(remoteActions.length).toBeGreaterThan(0);
    for (const action of remoteActions) {
      expect(action).toMatch(/^[^@\s]+@[a-f0-9]{40}$/);
    }
  });

  it("设置 QEMU 与 Buildx，不使用未固定的镜像 action", async () => {
    const workflow = parseWorkflow(await readWorkflow());
    const qemu = stepByName(workflow, "Set up QEMU");
    const buildx = stepByName(workflow, "Set up Docker Buildx");

    expect(qemu.uses).toMatch(/^docker\/setup-qemu-action@[a-f0-9]{40}$/);
    expect(qemu.with?.platforms).toBe("arm64");
    expect(buildx.uses).toMatch(
      /^docker\/setup-buildx-action@[a-f0-9]{40}$/,
    );
  });

  it("使用现有 Dockerfile 只构建 linux/arm64，并启用 push、provenance 与 cache", async () => {
    const workflow = parseWorkflow(await readWorkflow());
    const build = stepByName(workflow, "Build and push ARM64 image");
    const buildWith = build.with ?? {};

    expect(build.uses).toMatch(
      /^docker\/build-push-action@[a-f0-9]{40}$/,
    );
    expect(buildWith).toMatchObject({
      context: ".",
      file: "./Dockerfile",
      platforms: "linux/arm64",
      push: true,
      provenance: "mode=max",
      "cache-from": "type=gha,scope=lawlink-arm64",
      "cache-to": "type=gha,mode=max,scope=lawlink-arm64",
    });
    expect(String(buildWith.platforms).split(",")).toEqual(["linux/arm64"]);
    expect(JSON.stringify(workflowSteps(workflow))).not.toContain("linux/amd64");
  });

  it("registry 可配置，非 GHCR 凭据守卫不会回退到 GITHUB_TOKEN", async () => {
    const workflow = parseWorkflow(await readWorkflow());
    const resolve = stepByName(workflow, "Resolve registry and image name");
    const guard = stepByName(
      workflow,
      "Validate private registry credentials",
    );
    const ghcrLogin = stepByName(workflow, "Log in to GHCR");
    const privateLogin = stepByName(workflow, "Log in to private registry");

    expect(resolve.env).toMatchObject({
      REGISTRY_INPUT: "${{ vars.LAWLINK_REGISTRY || 'ghcr.io' }}",
      IMAGE_NAME_INPUT: "${{ vars.LAWLINK_IMAGE_NAME || github.repository }}",
    });
    expect(resolve.run).not.toMatch(/\bname=/);

    expect(guard.if).toBe("steps.image.outputs.registry != 'ghcr.io'");
    expect(guard.env).toMatchObject({
      REGISTRY: "${{ steps.image.outputs.registry }}",
      REGISTRY_USERNAME: "${{ secrets.LAWLINK_REGISTRY_USERNAME }}",
      REGISTRY_PASSWORD: "${{ secrets.LAWLINK_REGISTRY_PASSWORD }}",
    });

    expect(ghcrLogin.if).toBe("steps.image.outputs.registry == 'ghcr.io'");
    expect(ghcrLogin.with?.password).toContain("secrets.GITHUB_TOKEN");

    expect(privateLogin.if).toBe(
      "steps.image.outputs.registry != 'ghcr.io'",
    );
    expect(privateLogin.with?.username).toBe(
      "${{ secrets.LAWLINK_REGISTRY_USERNAME }}",
    );
    expect(privateLogin.with?.password).toBe(
      "${{ secrets.LAWLINK_REGISTRY_PASSWORD }}",
    );
    expect(JSON.stringify(privateLogin)).not.toContain("GITHUB_TOKEN");
  });

  it("第三方 registry 缺少任一凭据时守卫明确失败且不输出 secret", async () => {
    const workflow = parseWorkflow(await readWorkflow());
    const guard = stepByName(
      workflow,
      "Validate private registry credentials",
    );
    if (!guard.run) {
      throw new Error("registry 凭据守卫缺少 run 脚本");
    }

    const username = "synthetic-registry-user";
    const password = "synthetic-registry-password";
    const cases: Array<Record<string, string | undefined>> = [
      {
        REGISTRY: "registry.example.com",
        REGISTRY_USERNAME: "",
        REGISTRY_PASSWORD: "",
      },
      {
        REGISTRY: "registry.example.com",
        REGISTRY_USERNAME: username,
        REGISTRY_PASSWORD: "",
      },
      {
        REGISTRY: "registry.example.com",
        REGISTRY_USERNAME: "",
        REGISTRY_PASSWORD: password,
      },
    ];

    for (const env of cases) {
      const result = runShellStep(guard.run, env);
      expect(result.status, result.stderr).not.toBe(0);
      expect(`${result.stdout}${result.stderr}`).toContain(
        "LAWLINK_REGISTRY_USERNAME and LAWLINK_REGISTRY_PASSWORD",
      );
      expect(`${result.stdout}${result.stderr}`).not.toContain(username);
      expect(`${result.stdout}${result.stderr}`).not.toContain(password);
    }

    const privateResult = runShellStep(guard.run, {
      REGISTRY: "registry.example.com",
      REGISTRY_USERNAME: username,
      REGISTRY_PASSWORD: password,
    });
    expect(privateResult.status, privateResult.stderr).toBe(0);
    expect(`${privateResult.stdout}${privateResult.stderr}`).not.toContain(
      username,
    );
    expect(`${privateResult.stdout}${privateResult.stderr}`).not.toContain(
      password,
    );

    const ghcrResult = runShellStep(guard.run, { REGISTRY: "ghcr.io" });
    expect(ghcrResult.status, ghcrResult.stderr).toBe(0);
  });

  it("把一次性构建输出的 digest 写入摘要并上传为 artifact", async () => {
    const workflow = parseWorkflow(await readWorkflow());
    const writeDigest = stepByName(workflow, "Write immutable image digest");
    const upload = stepByName(workflow, "Upload image digest");

    expect(writeDigest.run).toContain("scripts/write-image-digest.mjs");
    expect(writeDigest.run).toContain("${{ steps.build.outputs.digest }}");
    expect(upload.uses).toMatch(/^actions\/upload-artifact@[a-f0-9]{40}$/);
    expect(upload.with).toMatchObject({
      name: "lawlink-arm64-image-digest",
      path: "${{ runner.temp }}/lawlink-arm64-image-digest.json",
      "if-no-files-found": "error",
    });
  });

  it("digest 脚本生成可验证的不可变镜像引用", async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "lawlink-digest-"));
    const outputPath = path.join(tempDir, "image-digest.json");
    const summaryPath = path.join(tempDir, "summary.md");

    try {
      expect(existsSync(digestScriptPath)).toBe(true);

      const result = runDigestScript(digestArgs(outputPath), summaryPath);
      expect(result.status, result.stderr).toBe(0);

      const record = JSON.parse(await fs.readFile(outputPath, "utf8")) as {
        platform: string;
        digest: string;
        reference: string;
        sourceSha: string;
      };
      expect(record).toMatchObject({
        platform: "linux/arm64",
        digest: validDigest,
        reference: `ghcr.io/example/lawlink@${validDigest}`,
        sourceSha: "0123456789abcdef0123456789abcdef01234567",
      });

      const summary = await fs.readFile(summaryPath, "utf8");
      expect(summary).toContain("Linux/ARM64");
      expect(summary).toContain(`ghcr.io/example/lawlink@${validDigest}`);
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it.each([
    "ghcr.io/example/lawlink",
    "registry.example.com:5000/org/team--name/app__service",
    "localhost:5000/library/foo---bar",
    "registry.example.com/org/release__candidate",
    "registry.example.com/org/foo.bar_baz",
  ])("接受 Docker Distribution 合法镜像名 %s", async (image) => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "lawlink-digest-"));
    const outputPath = path.join(tempDir, "image-digest.json");

    try {
      const result = runDigestScript(digestArgs(outputPath, validDigest, image));
      expect(result.status, result.stderr).toBe(0);
      const record = JSON.parse(await fs.readFile(outputPath, "utf8")) as {
        reference: string;
      };
      expect(record.reference).toBe(`${image}@${validDigest}`);
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it.each([
    "ghcr.io/example/LawLink",
    "ghcr.io/example/-lawlink",
    "ghcr.io/example/lawlink-",
    "ghcr.io/example/team___name",
    "ghcr.io/example/foo..bar",
    "ghcr.io/example//lawlink",
    "ghcr.io/example/lawlink:latest",
    "ghcr.io/example/lawlink@sha256:invalid",
    "https://ghcr.io/example/lawlink",
  ])("拒绝 Docker Distribution 非法镜像名 %s", async (image) => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "lawlink-digest-"));
    const outputPath = path.join(tempDir, "image-digest.json");

    try {
      const result = runDigestScript(digestArgs(outputPath, validDigest, image));
      expect(result.status, result.stderr).not.toBe(0);
      expect(result.stderr).toContain("--image");
      expect(existsSync(outputPath)).toBe(false);
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it.each([
    "linux//arm64",
    "/arm64",
    "linux/",
    "linux/arm64/",
    "linux/arm64/v8/extra",
    "linux/AR M64",
  ])("拒绝非法 platform %s", async (platform) => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "lawlink-digest-"));
    const outputPath = path.join(tempDir, "image-digest.json");

    try {
      const result = runDigestScript(
        digestArgs(outputPath, validDigest, "ghcr.io/example/lawlink", platform),
      );
      expect(result.status, result.stderr).not.toBe(0);
      expect(result.stderr).toContain("--platform");
      expect(existsSync(outputPath)).toBe(false);
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("接受合法的 platform variant", async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "lawlink-digest-"));
    const outputPath = path.join(tempDir, "image-digest.json");

    try {
      const result = runDigestScript(
        digestArgs(
          outputPath,
          validDigest,
          "ghcr.io/example/lawlink",
          "linux/arm64/v8",
        ),
      );
      expect(result.status, result.stderr).toBe(0);
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("digest 脚本拒绝不符合 sha256 格式的输入", async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "lawlink-digest-"));
    const outputPath = path.join(tempDir, "image-digest.json");

    try {
      const result = runDigestScript(digestArgs(outputPath, "latest"));
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("sha256");
      expect(existsSync(outputPath)).toBe(false);
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("digest 脚本拒绝未知参数", async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "lawlink-digest-"));
    const outputPath = path.join(tempDir, "image-digest.json");

    try {
      const result = runDigestScript([
        ...digestArgs(outputPath),
        "--unknown",
        "value",
      ]);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("未知参数 --unknown");
      expect(existsSync(outputPath)).toBe(false);
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("digest 脚本拒绝重复参数", async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "lawlink-digest-"));
    const outputPath = path.join(tempDir, "image-digest.json");

    try {
      const result = runDigestScript([
        ...digestArgs(outputPath),
        "--digest",
        validDigest,
      ]);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("重复参数 --digest");
      expect(existsSync(outputPath)).toBe(false);
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });
});
