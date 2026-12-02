#!/usr/bin/env node

import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const DIGEST_PATTERN = /^sha256:[a-f0-9]{64}$/;
const IMAGE_PATTERN =
  /^(?:[a-z0-9]+(?:[.-][a-z0-9]+)*(?::[0-9]+)?\/)?(?:[a-z0-9]+(?:[._-][a-z0-9]+)*\/)*[a-z0-9]+(?:[._-][a-z0-9]+)*$/;

function readOptions(args) {
  const options = new Map();

  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index];
    const value = args[index + 1];
    if (!flag?.startsWith("--") || !value || value.startsWith("--")) {
      throw new Error("参数必须成对提供：--image、--digest、--platform、--output");
    }
    options.set(flag, value);
  }

  return options;
}

function requiredOption(options, flag) {
  const value = options.get(flag);
  if (!value) {
    throw new Error(`缺少必需参数 ${flag}`);
  }
  return value;
}

function optionalRunUrl() {
  const serverUrl = process.env.GITHUB_SERVER_URL;
  const repository = process.env.GITHUB_REPOSITORY;
  const runId = process.env.GITHUB_RUN_ID;
  if (!serverUrl || !repository || !runId) {
    return null;
  }
  return `${serverUrl}/${repository}/actions/runs/${runId}`;
}

function main() {
  const options = readOptions(process.argv.slice(2));
  const image = requiredOption(options, "--image");
  const digest = requiredOption(options, "--digest");
  const platform = options.get("--platform") ?? "linux/arm64";
  const outputPath = options.get("--output");

  if (!IMAGE_PATTERN.test(image)) {
    throw new Error("--image 必须是不含 tag 或 digest 的小写 registry/repository 路径");
  }
  if (!DIGEST_PATTERN.test(digest)) {
    throw new Error("--digest 必须是 sha256:<64 位小写十六进制>");
  }
  if (!/^[a-z0-9][a-z0-9/_-]*$/.test(platform)) {
    throw new Error("--platform 格式无效");
  }

  const sourceSha = /^[a-f0-9]{40}$/.test(process.env.GITHUB_SHA ?? "")
    ? process.env.GITHUB_SHA
    : null;
  const reference = `${image}@${digest}`;
  const record = {
    schemaVersion: 1,
    platform,
    image,
    digest,
    reference,
    sourceSha,
    workflowRunUrl: optionalRunUrl(),
  };

  if (outputPath) {
    mkdirSync(path.dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, `${JSON.stringify(record, null, 2)}\n`, "utf8");
  }

  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      [
        "## LawLink Linux/ARM64 镜像",
        "",
        `- 不可变引用：\`${reference}\``,
        `- Digest：\`${digest}\``,
        `- 源提交：\`${sourceSha ?? "unknown"}\``,
        "",
      ].join("\n"),
      "utf8",
    );
  }

  console.log(reference);
}

try {
  main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`写入镜像 digest 失败：${message}`);
  process.exitCode = 1;
}
