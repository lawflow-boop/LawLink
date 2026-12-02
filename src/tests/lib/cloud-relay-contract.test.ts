// @vitest-environment node
import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

const cloudRoot = path.join(process.cwd(), "deploy/cloud");
const streamPath = path.join(cloudRoot, "nginx-lawlink-stream.conf");
const wireGuardPath = path.join(cloudRoot, "wireguard.example.conf");
const readmePath = path.join(cloudRoot, "README.md");

async function readRequiredFile(filePath: string) {
  return fs.readFile(filePath, "utf8");
}

describe("腾讯云 TLS 中转契约", () => {
  it("80 和 443 分别转发到 NAS 的 HTTP 与 HTTPS WireGuard 端口", async () => {
    const config = await readRequiredFile(streamPath);

    expect(config).toMatch(
      /server\s*\{[^}]*listen 80;[^}]*proxy_pass lawlink_http;/s,
    );
    expect(config).toMatch(
      /server\s*\{[^}]*listen 443;[^}]*proxy_pass lawlink_https;/s,
    );
    expect(config).toMatch(
      /upstream lawlink_http\s*\{[^}]*server 10\.88\.0\.2:9080;/s,
    );
    expect(config).toMatch(
      /upstream lawlink_https\s*\{[^}]*server 10\.88\.0\.2:9443;/s,
    );
  });

  it("配置位于顶层 stream 块且不与 HTTP 监听端口冲突", async () => {
    const config = await readRequiredFile(streamPath);

    expect(config.trimStart()).toMatch(/^stream\s*\{/);
    expect(config).not.toMatch(/^\s*http\s*\{/m);
    expect(config).not.toMatch(/^\s*server_name\b/m);
  });

  it("保持 TLS 透传，不在腾讯云终止或解析 TLS", async () => {
    const config = await readRequiredFile(streamPath);

    expect(config).not.toContain("proxy_set_header");
    expect(config).not.toContain("ssl_termination");
    expect(config).not.toMatch(/\bssl_certificate\b/);
    expect(config).not.toMatch(/\bssl_preread\b/);
  });

  it("关闭连接访问日志，不记录请求内容或逐连接元数据", async () => {
    const config = await readRequiredFile(streamPath);

    expect(config).toMatch(/access_log\s+off;/);
    expect(config).not.toContain("log_format");
    expect(config).not.toMatch(/access_log\s+(?!off;)/);
  });

  it("WireGuard 示例只使用占位密钥并仅路由 NAS 中转地址", async () => {
    const config = await readRequiredFile(wireGuardPath);
    const keyLines = config
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => /^(PrivateKey|PublicKey|PresharedKey)\s*=/.test(line));

    expect(config).toContain("[Interface]");
    expect(config).toContain("[Peer]");
    expect(config).toContain("Address = 10.88.0.1/24");
    expect(config).toContain("AllowedIPs = 10.88.0.2/32");
    expect(config).toContain("Endpoint = <NAS_PUBLIC_ENDPOINT>:51820");
    expect(config).toContain("PersistentKeepalive = 25");
    expect(keyLines).toHaveLength(2);
    for (const line of keyLines) {
      expect(line).toMatch(/=\s*<[A-Z0-9_]+>$/);
    }
    expect(config).not.toMatch(/[A-Za-z0-9+/]{43}=/);
  });

  it("README 明确安全组、日志、旧容器和 stream 模块操作边界", async () => {
    const readme = await readRequiredFile(readmePath);

    expect(readme).toContain("22");
    expect(readme).toContain("<ADMIN_PUBLIC_IP>/32");
    expect(readme).toContain("80");
    expect(readme).toContain("443");
    expect(readme).toContain("PostgreSQL");
    expect(readme).toContain("NAS 管理端口");
    expect(readme).toContain("请求正文");
    expect(readme).toContain("停止");
    expect(readme).toContain("旧 LawLink 容器");
    expect(readme).toContain("nginx -V");
    expect(readme).toContain("libnginx-mod-stream");
    expect(readme).toContain("/etc/nginx/stream.d/*.conf");
    expect(readme).toContain("/etc/nginx/conf.d/");
    expect(readme).toContain("顶层");
  });
});
