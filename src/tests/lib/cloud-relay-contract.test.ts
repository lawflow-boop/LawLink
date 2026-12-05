// @vitest-environment node
import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

const cloudRoot = path.join(process.cwd(), "deploy/cloud");
const streamPath = path.join(cloudRoot, "nginx-lawlink-stream.conf");
const wireGuardPath = path.join(cloudRoot, "wireguard.example.conf");
const nasWireGuardPath = path.join(
  cloudRoot,
  "wireguard-nas.example.conf",
);
const readmePath = path.join(cloudRoot, "README.md");

async function readRequiredFile(filePath: string) {
  return fs.readFile(filePath, "utf8");
}

function stripHashComments(source: string): string {
  return source
    .split(/\r?\n/)
    .map((line) => {
      let singleQuoted = false;
      let doubleQuoted = false;
      for (let index = 0; index < line.length; index++) {
        const char = line[index];
        if (char === "'" && !doubleQuoted) singleQuoted = !singleQuoted;
        if (char === '"' && !singleQuoted) doubleQuoted = !doubleQuoted;
        if (char === "#" && !singleQuoted && !doubleQuoted) {
          return line.slice(0, index);
        }
      }
      return line;
    })
    .join("\n");
}

function directives(config: string, name: string): string[] {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(
    `^[ \\t]*${escapedName}[ \\t]+([^;\\r\\n]+);[ \\t]*$`,
    "gm",
  );
  return [...config.matchAll(pattern)].map((match) => match[1].trim());
}

function assignments(config: string, name: string): string[] {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(
    `^[ \\t]*${escapedName}[ \\t]*=[ \\t]*(\\S+)[ \\t]*$`,
    "gm",
  );
  return [...config.matchAll(pattern)].map((match) => match[1]);
}

function wireGuardSections(config: string): Record<string, string[]> {
  const sections: Record<string, string[]> = {};
  let currentSection: string | undefined;

  for (const line of stripHashComments(config).split(/\r?\n/)) {
    const sectionMatch = line.trim().match(/^\[([^\]]+)\]$/);
    if (sectionMatch) {
      currentSection = sectionMatch[1];
      sections[currentSection] ??= [];
      continue;
    }
    if (currentSection && line.trim()) {
      sections[currentSection].push(line.trim());
    }
  }
  return sections;
}

function sectionAssignments(
  sections: Record<string, string[]>,
  section: string,
  name: string,
): string[] {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`^${escapedName}\\s*=\\s*(\\S+)$`);
  return (sections[section] ?? []).flatMap((line) => {
    const match = line.match(pattern);
    return match ? [match[1]] : [];
  });
}

function assertCloudWireGuard(source: string) {
  const sections = wireGuardSections(source);

  expect(sectionAssignments(sections, "Interface", "Address")).toEqual([
    "10.88.0.1/24",
  ]);
  expect(sectionAssignments(sections, "Interface", "AllowedIPs")).toEqual([]);
  expect(sectionAssignments(sections, "Peer", "AllowedIPs")).toEqual([
    "10.88.0.2/32",
  ]);
  expect(sectionAssignments(sections, "Peer", "PublicKey")).toEqual([
    "<NAS_WIREGUARD_PUBLIC_KEY>",
  ]);
}

function assertNasWireGuard(source: string) {
  const sections = wireGuardSections(source);

  expect(sectionAssignments(sections, "Interface", "Address")).toEqual([
    "10.88.0.2/24",
  ]);
  expect(sectionAssignments(sections, "Interface", "ListenPort")).toEqual([
    "51820",
  ]);
  expect(sectionAssignments(sections, "Interface", "AllowedIPs")).toEqual([]);
  expect(sectionAssignments(sections, "Peer", "AllowedIPs")).toEqual([
    "10.88.0.1/32",
  ]);
  expect(sectionAssignments(sections, "Peer", "PublicKey")).toEqual([
    "<TENCENT_CLOUD_PUBLIC_KEY>",
  ]);
}

function expectPlaceholderKeys(config: string) {
  const keyLines = stripHashComments(config)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^(PrivateKey|PublicKey|PresharedKey)\s*=/.test(line));

  expect(keyLines).toHaveLength(2);
  for (const line of keyLines) {
    expect(line).toMatch(/=\s*<[A-Z0-9_]+>$/);
  }
  expect(config).not.toMatch(/[A-Za-z0-9+/]{43}=/);
}

describe("腾讯云 TLS 中转契约", () => {
  it("只精确监听 IPv4 与 IPv6 的 80 和 443", async () => {
    const config = stripHashComments(await readRequiredFile(streamPath));

    expect(directives(config, "listen")).toEqual([
      "80",
      "[::]:80",
      "443",
      "[::]:443",
    ]);
  });

  it("80 和 443 在双栈上分别转发到 NAS WireGuard 端口", async () => {
    const config = stripHashComments(await readRequiredFile(streamPath));

    expect(config).toMatch(
      /server\s*\{\s*listen 80;\s*listen \[::\]:80;\s*proxy_pass lawlink_http;\s*proxy_connect_timeout 5s;\s*proxy_timeout 30m;\s*\}/s,
    );
    expect(config).toMatch(
      /server\s*\{\s*listen 443;\s*listen \[::\]:443;\s*proxy_pass lawlink_https;\s*proxy_connect_timeout 5s;\s*proxy_timeout 30m;\s*\}/s,
    );
    expect(directives(config, "server")).toEqual([
      "10.88.0.2:9080",
      "10.88.0.2:9443",
    ]);
    expect(directives(config, "proxy_timeout")).toEqual(["30m", "30m"]);
  });

  it("配置位于顶层 stream 块且保持 TLS 透传", async () => {
    const config = await readRequiredFile(streamPath);
    const activeConfig = stripHashComments(config);

    expect(config.trimStart()).toMatch(/^stream\s*\{/);
    expect(config).toContain("# BEGIN LAWLINK_RELAY_STREAM");
    expect(config).toContain("# END LAWLINK_RELAY_STREAM");
    expect(activeConfig).not.toMatch(/^\s*http\s*\{/m);
    expect(activeConfig).not.toMatch(/^\s*server_name\b/m);
    expect(activeConfig).not.toContain("proxy_set_header");
    expect(activeConfig).not.toContain("ssl_termination");
    expect(activeConfig).not.toMatch(/\bssl_certificate\b/);
    expect(activeConfig).not.toMatch(/\bssl_preread\b/);
  });

  it("剥离注释后仅有活动的 access_log off", async () => {
    const config = stripHashComments(await readRequiredFile(streamPath));

    expect(directives(config, "access_log")).toEqual(["off"]);
    expect(config).not.toMatch(/^\s*log_format\b/m);
  });

  it("云侧 WireGuard 只使用占位密钥并仅路由 NAS 地址", async () => {
    const config = stripHashComments(await readRequiredFile(wireGuardPath));

    assertCloudWireGuard(config);
    expect(assignments(config, "Endpoint")).toEqual([
      "<NAS_PUBLIC_ENDPOINT>:51820",
    ]);
    expect(assignments(config, "PersistentKeepalive")).toEqual(["25"]);
    expect(config).not.toContain("0.0.0.0/0");
    expectPlaceholderKeys(config);
  });

  it("NAS 侧 WireGuard 服务端使用固定端口并仅允许云地址", async () => {
    const config = stripHashComments(
      await readRequiredFile(nasWireGuardPath),
    );

    assertNasWireGuard(config);
    expect(config).not.toContain("0.0.0.0/0");
    expectPlaceholderKeys(config);
  });

  it("WireGuard AllowedIPs 放错 [Interface] 区段时必须失败", () => {
    const misplaced = `[Interface]
Address = 10.88.0.1/24
PrivateKey = <TENCENT_CLOUD_PRIVATE_KEY>
AllowedIPs = 10.88.0.2/32

[Peer]
PublicKey = <NAS_WIREGUARD_PUBLIC_KEY>
Endpoint = <NAS_PUBLIC_ENDPOINT>:51820
AllowedIPs = 10.88.0.2/32
PersistentKeepalive = 25
`;

    expect(() => assertCloudWireGuard(misplaced)).toThrow();
  });

  it("README 固定双栈并要求外部网络探针", async () => {
    const readme = await readRequiredFile(readmePath);

    expect(readme).toContain("22");
    expect(readme).toContain("<ADMIN_PUBLIC_IP>/32");
    expect(readme).toContain("PostgreSQL");
    expect(readme).toContain("NAS 管理端口");
    expect(readme).toContain("请求正文");
    expect(readme).toContain("旧 LawLink 容器");
    expect(readme).toContain("nginx -V");
    expect(readme).toContain("libnginx-mod-stream");
    expect(readme).toContain("/etc/nginx/stream.d/*.conf");
    expect(readme).toContain("/etc/nginx/conf.d/");
    expect(readme).toContain("顶层");
    expect(readme).toContain("listen [::]:80;");
    expect(readme).toContain("listen [::]:443;");
    expect(readme).toContain("check-ports.sh");
    expect(readme).toContain("external-probe.sh");
    expect(readme).toContain("X-LawLink-Node");
    expect(readme).toContain("HTTP 必须返回 3xx");
    expect(readme).toContain("HTTPS 必须返回 200");
    expect(readme).toContain("308");
    expect(readme).toContain("Location");
    expect(readme).toContain("/api/health");
    expect(readme).toContain("s_client");
    expect(readme).toContain("SHA256");
    expect(readme).toContain("NAS WireGuard");
    expect(readme).toContain("不是 TLS");
    expect(readme).toContain("本地");
    expect(readme).toContain("外部");
    expect(readme).toContain("PROXY protocol");
    expect(readme).toContain("10.88.0.1");
    expect(readme).toContain("IP 限流");
    expect(readme).toContain("30m");
    expect(readme).toContain("大附件");
    expect(readme).toContain("WireGuard 接口");
    expect(readme).not.toContain("grep -nE 'listen (80|443)");
    expect(readme).not.toContain("--ipv4-only");
    expect(readme).not.toContain("或删除 `::/0`");
    expect(readme).not.toContain("reload 后配置");
    expect(readme).not.toContain("重复执行同一套 `nginx -T`");
  });
});
