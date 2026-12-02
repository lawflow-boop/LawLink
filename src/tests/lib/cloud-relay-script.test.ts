// @vitest-environment node
import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createShellFixture } from "./support/shell-script";

const cloudRoot = path.join(process.cwd(), "deploy/cloud");
const checkPortsPath = path.join(cloudRoot, "check-ports.sh");
const externalProbePath = path.join(cloudRoot, "external-probe.sh");
const domain = "lawlink.example.com";

const validExpandedConfig = `# configuration file /etc/nginx/nginx.conf
http {
    server {
        listen 127.0.0.1:8080;
    }
}

stream {
    # BEGIN LAWLINK_RELAY_STREAM
    access_log off;

    upstream lawlink_http {
        server 10.88.0.2:9080;
    }

    upstream lawlink_https {
        server 10.88.0.2:9443;
    }

    server {
        listen 80;
        listen [::]:80;
        proxy_pass lawlink_http;
        proxy_connect_timeout 5s;
        proxy_timeout 30m;
    }

    server {
        listen 443;
        listen [::]:443;
        proxy_pass lawlink_https;
        proxy_connect_timeout 5s;
        proxy_timeout 30m;
    }
    # END LAWLINK_RELAY_STREAM
}
`;

const httpOnlyConfig = `# configuration file /etc/nginx/nginx.conf
http {
    server {
        listen 80;
        listen [::]:80;
        listen 443 ssl;
        listen [::]:443 ssl;
        server_name ${domain};
    }
}
`;

async function createCheckPortsHarness(
  initialConfig: string,
) {
  const fixture = await createShellFixture();
  const initialPath = await fixture.writeText(
    "nginx-initial.conf",
    initialConfig,
  );

  const nginxBin = await fixture.writeMock(
    "nginx",
    `
printf '%s\\n' "$*" >> "$MOCK_STATE_DIR/nginx.log"
if [[ "\${1:-}" == "-t" ]]; then
  exit 0
fi
if [[ "\${1:-}" != "-T" ]]; then
  exit 2
fi
cat "$MOCK_NGINX_INITIAL"
`,
  );
  const systemctlBin = await fixture.writeMock(
    "systemctl",
    `
printf '%s\\n' "$*" >> "$MOCK_STATE_DIR/systemctl.log"
if [[ "\${MOCK_RELOAD_FAIL:-0}" == "1" ]]; then
  exit 1
fi
`,
  );
  const ssBin = await fixture.writeMock(
    "ss",
    `
if [[ " $* " == *" -4 "* ]]; then
  printf '%s\\n' 'LISTEN 0 4096 0.0.0.0:80 0.0.0.0:* users:(("nginx",pid=1,fd=6))'
  printf '%s\\n' 'LISTEN 0 4096 0.0.0.0:443 0.0.0.0:* users:(("nginx",pid=1,fd=7))'
elif [[ " $* " == *" -6 "* ]]; then
  printf '%s\\n' 'LISTEN 0 4096 [::]:80 [::]:* users:(("nginx",pid=1,fd=8))'
  printf '%s\\n' 'LISTEN 0 4096 [::]:443 [::]:* users:(("nginx",pid=1,fd=9))'
else
  printf '%s\\n' 'LISTEN 0 4096 0.0.0.0:80 0.0.0.0:* users:(("nginx",pid=1,fd=6))'
  printf '%s\\n' 'LISTEN 0 4096 0.0.0.0:443 0.0.0.0:* users:(("nginx",pid=1,fd=7))'
  printf '%s\\n' 'LISTEN 0 4096 [::]:80 [::]:* users:(("nginx",pid=1,fd=8))'
  printf '%s\\n' 'LISTEN 0 4096 [::]:443 [::]:* users:(("nginx",pid=1,fd=9))'
fi
`,
  );
  const curlBin = await fixture.writeMock(
    "curl",
    `
printf '%s\\n' "$*" >> "$MOCK_STATE_DIR/curl.log"
if [[ "$*" == *"/api/health"* ]]; then
  if [[ "$*" == *"http://"* ]]; then
    status="\${MOCK_CURL_HTTP_STATUS:-308}"
    printf 'HTTP/1.1 %s Redirect\\r\\n' "$status"
    if [[ "\${MOCK_CURL_HTTP_NO_LOCATION:-0}" != "1" ]]; then
      printf 'Location: https://%s/api/health\\r\\n' "$MOCK_DOMAIN"
    fi
  else
    status="\${MOCK_CURL_HTTPS_STATUS:-200}"
    printf 'HTTP/1.1 %s OK\\r\\n' "$status"
  fi
else
  printf 'HTTP/1.1 307 Temporary Redirect\\r\\n'
  printf 'Location: https://%s/\\r\\n' "$MOCK_DOMAIN"
fi
if [[ "\${MOCK_CURL_NO_HEADER:-0}" != "1" ]]; then
  printf 'X-LawLink-Node: nas\\r\\n'
fi
printf 'Content-Type: text/plain\\r\\n\\r\\n'
`,
  );
  const sleepBin = await fixture.writeMock("sleep", "exit 0");
  const opensslBin = await fixture.writeMock(
    "openssl",
    `
printf '%s\\n' "$*" >> "$MOCK_STATE_DIR/openssl.log"
if [[ "\${1:-}" == "s_client" ]]; then
  source="public"
  if [[ " $* " == *" -4 "* ]]; then
    source="ipv4"
  elif [[ " $* " == *" -6 "* ]]; then
    source="ipv6"
  elif [[ "$*" == *"-connect 10.88.0.2:9443"* ]]; then
    source="nas"
  fi
  printf '%s' "$source" > "$MOCK_STATE_DIR/openssl-source"
  printf '%s\\n' '-----BEGIN CERTIFICATE-----' 'synthetic' '-----END CERTIFICATE-----'
  exit 0
fi
if [[ "\${1:-}" == "x509" ]]; then
  source="$(cat "$MOCK_STATE_DIR/openssl-source")"
  case "$source" in
    nas) fingerprint="\${MOCK_NAS_CERT_FP:-AA:AA}" ;;
    ipv4) fingerprint="\${MOCK_IPV4_CERT_FP:-AA:AA}" ;;
    ipv6) fingerprint="\${MOCK_IPV6_CERT_FP:-AA:AA}" ;;
    *) fingerprint="\${MOCK_PUBLIC_CERT_FP:-AA:AA}" ;;
  esac
  printf 'sha256 Fingerprint=%s\\n' "$fingerprint"
  exit 0
fi
exit 2
`,
  );

  return {
    fixture,
    env: {
      NGINX_BIN: nginxBin,
      SYSTEMCTL_BIN: systemctlBin,
      SS_BIN: ssBin,
      CURL_BIN: curlBin,
      OPENSSL_BIN: opensslBin,
      SLEEP_BIN: sleepBin,
      MOCK_NGINX_INITIAL: fixture.toBashPath(initialPath),
      MOCK_DOMAIN: domain,
    } satisfies NodeJS.ProcessEnv,
  };
}

describe("check-ports.sh 行为契约", { timeout: 20_000 }, () => {
  it("根路径 307 但 /api/health 返回 HTTP 308/HTTPS 200 时探针通过", async () => {
    const harness = await createCheckPortsHarness(validExpandedConfig);
    try {
      const result = harness.fixture.run(
        checkPortsPath,
        ["--domain", domain],
        harness.env,
      );

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("本地 relay 链路");
      expect(result.stdout).toContain("外部网络探针");
      const curlLog = await fs.readFile(
        path.join(harness.fixture.stateDir, "curl.log"),
        "utf8",
      );
      const curlRequests = curlLog.trim().split(/\r?\n/);
      expect(curlRequests).toHaveLength(4);
      for (const request of curlRequests) {
        expect(request).toContain(`/${domain}/api/health`);
      }
      const opensslLog = await fs.readFile(
        path.join(harness.fixture.stateDir, "openssl.log"),
        "utf8",
      );
      expect(opensslLog).toContain(
        `-connect ${domain}:443 -servername ${domain}`,
      );
      expect(opensslLog).toContain(
        "-connect 10.88.0.2:9443 -servername lawlink.example.com",
      );
      expect(result.stdout).toContain("证书 SHA256");
    } finally {
      await harness.fixture.cleanup();
    }
  }, 15_000);

  it("listen、upstream 和 proxy_pass 跨行时仍能按 token 校验", async () => {
    const crossLineConfig = validExpandedConfig
      .replace(
        "listen 127.0.0.1:8080;",
        'listen 127.0.0.1:8080;\n        set\n            $brace_fixture "{";',
      )
      .replace(
        "upstream lawlink_http {",
        "upstream lawlink_http\n    {",
      )
      .replace(
        "server {\n        listen 80;",
        "server\n    {\n        listen 80;",
      )
      .replace(
        "listen 80;\n        listen [::]:80;",
        "listen\n            80;\n        listen\n            [::]:80;",
      )
      .replace(
        "server 10.88.0.2:9080;",
        "server\n            10.88.0.2:9080;",
      )
      .replace(
        "proxy_pass lawlink_http;",
        "proxy_pass\n            lawlink_http;",
      );
    const harness = await createCheckPortsHarness(crossLineConfig);
    try {
      const result = harness.fixture.run(
        checkPortsPath,
        ["--domain", domain],
        harness.env,
      );

      expect(result.status, result.stderr).toBe(0);
    } finally {
      await harness.fixture.cleanup();
    }
  });

  it("只有 http listen、没有标记的 stream 时必须失败", async () => {
    const harness = await createCheckPortsHarness(httpOnlyConfig);
    try {
      const result = harness.fixture.run(
        checkPortsPath,
        ["--domain", domain],
        harness.env,
      );

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("LAWLINK_RELAY_STREAM");
    } finally {
      await harness.fixture.cleanup();
    }
  });

  it("标记即使存在但位于 http 上下文时必须失败", async () => {
    const markerInsideHttp = `# configuration file /etc/nginx/nginx.conf
http {
    server {
        listen 80;
        listen [::]:80;
        listen 443 ssl;
        listen [::]:443 ssl;
        # BEGIN LAWLINK_RELAY_STREAM
        proxy_pass lawlink_http;
        # END LAWLINK_RELAY_STREAM
    }
}
`;
    const harness = await createCheckPortsHarness(markerInsideHttp);
    try {
      const result = harness.fixture.run(
        checkPortsPath,
        ["--domain", domain],
        harness.env,
      );

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("LAWLINK_RELAY_STREAM");
      expect(result.stderr).toContain("stream context");
    } finally {
      await harness.fixture.cleanup();
    }
  });

  it("stream 中 upstream 端口错误时必须失败", async () => {
    const harness = await createCheckPortsHarness(
      validExpandedConfig.replace(
        "server 10.88.0.2:9080;",
        "server 10.88.0.2:9999;",
      ),
    );
    try {
      const result = harness.fixture.run(
        checkPortsPath,
        ["--domain", domain],
        harness.env,
      );

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("upstream");
    } finally {
      await harness.fixture.cleanup();
    }
  });

  it.each([
    {
      label: "proxy_pass 映射错误",
      config: validExpandedConfig.replace(
        "proxy_pass lawlink_http;",
        "proxy_pass lawlink_https;",
      ),
    },
    {
      label: "proxy_timeout 被篡改",
      config: validExpandedConfig.replace(
        "proxy_timeout 30m;",
        "proxy_timeout 31m;",
      ),
    },
  ])("stream 中 $label 时必须失败", async ({ config }) => {
    const harness = await createCheckPortsHarness(config);
    try {
      const result = harness.fixture.run(
        checkPortsPath,
        ["--domain", domain],
        harness.env,
      );

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("proxy_pass/timeout");
    } finally {
      await harness.fixture.cleanup();
    }
  });

  it("stream 缺少 IPv6 监听时必须失败", async () => {
    const harness = await createCheckPortsHarness(
      validExpandedConfig.replace("        listen [::]:443;\n", ""),
    );
    try {
      const result = harness.fixture.run(
        checkPortsPath,
        ["--domain", domain],
        harness.env,
      );

      expect(result.status).not.toBe(0);
      expect(result.stderr).not.toContain("unknown argument");
      expect(result.stderr).toContain("stream listen");
    } finally {
      await harness.fixture.cleanup();
    }
  });

  it("完整配置中的指定地址 443 冲突必须被 token 级上下文检查发现", async () => {
    const harness = await createCheckPortsHarness(
      validExpandedConfig.replace(
        "listen 127.0.0.1:8080;",
        "listen\n            127.0.0.1:443;",
      ),
    );
    try {
      const result = harness.fixture.run(
        checkPortsPath,
        ["--domain", domain],
        harness.env,
      );

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("conflicting 80/443");
    } finally {
      await harness.fixture.cleanup();
    }
  });

  it("--reload 只读取一次磁盘配置，随后依赖 reload 和运行态探针", async () => {
    const harness = await createCheckPortsHarness(validExpandedConfig);
    try {
      const result = harness.fixture.run(
        checkPortsPath,
        ["--domain", domain, "--reload"],
        harness.env,
      );

      expect(result.status, result.stderr).toBe(0);
      const nginxLog = await fs.readFile(
        path.join(harness.fixture.stateDir, "nginx.log"),
        "utf8",
      );
      expect(nginxLog.match(/-T/g)).toHaveLength(1);
      const systemctlLog = await fs.readFile(
        path.join(harness.fixture.stateDir, "systemctl.log"),
        "utf8",
      );
      expect(systemctlLog).toContain("reload nginx");
      const curlLog = await fs.readFile(
        path.join(harness.fixture.stateDir, "curl.log"),
        "utf8",
      );
      const curlRequests = curlLog.trim().split(/\r?\n/);
      expect(curlRequests).toHaveLength(4);
      for (const request of curlRequests) {
        expect(request).toContain(`/${domain}/api/health`);
      }
    } finally {
      await harness.fixture.cleanup();
    }
  }, 15_000);

  it("reload 命令失败时必须停止且不执行 HTTP/HTTPS 探针", async () => {
    const harness = await createCheckPortsHarness(validExpandedConfig);
    try {
      const result = harness.fixture.run(
        checkPortsPath,
        ["--domain", domain, "--reload"],
        { ...harness.env, MOCK_RELOAD_FAIL: "1" },
      );

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("reload");
      await expect(
        fs.stat(path.join(harness.fixture.stateDir, "curl.log")),
      ).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await harness.fixture.cleanup();
    }
  });

  it("本地链路缺少 NAS 标识 header 时必须失败", async () => {
    const harness = await createCheckPortsHarness(validExpandedConfig);
    try {
      const result = harness.fixture.run(
        checkPortsPath,
        ["--domain", domain],
        { ...harness.env, MOCK_CURL_NO_HEADER: "1" },
      );

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("X-LawLink-Node");
    } finally {
      await harness.fixture.cleanup();
    }
  });

  it("HTTP 误返回 200 而不是 3xx 时必须失败", async () => {
    const harness = await createCheckPortsHarness(validExpandedConfig);
    try {
      const result = harness.fixture.run(
        checkPortsPath,
        ["--domain", domain],
        { ...harness.env, MOCK_CURL_HTTP_STATUS: "200" },
      );

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("HTTP");
      expect(result.stderr).toContain("3xx");
    } finally {
      await harness.fixture.cleanup();
    }
  });

  it("HTTP 3xx 缺少 Location 时必须失败", async () => {
    const harness = await createCheckPortsHarness(validExpandedConfig);
    try {
      const result = harness.fixture.run(
        checkPortsPath,
        ["--domain", domain],
        { ...harness.env, MOCK_CURL_HTTP_NO_LOCATION: "1" },
      );

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("Location");
    } finally {
      await harness.fixture.cleanup();
    }
  });

  it("HTTPS 误返回 3xx 而不是 200 时必须失败", async () => {
    const harness = await createCheckPortsHarness(validExpandedConfig);
    try {
      const result = harness.fixture.run(
        checkPortsPath,
        ["--domain", domain],
        { ...harness.env, MOCK_CURL_HTTPS_STATUS: "308" },
      );

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("HTTPS");
      expect(result.stderr).toContain("200");
    } finally {
      await harness.fixture.cleanup();
    }
  });

  it("公网与 NAS WireGuard 证书 SHA256 不一致时必须失败", async () => {
    const harness = await createCheckPortsHarness(validExpandedConfig);
    try {
      const result = harness.fixture.run(
        checkPortsPath,
        ["--domain", domain],
        {
          ...harness.env,
          MOCK_PUBLIC_CERT_FP: "AA:AA",
          MOCK_NAS_CERT_FP: "BB:BB",
        },
      );

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("证书 SHA256");
    } finally {
      await harness.fixture.cleanup();
    }
  });
});

describe("external-probe.sh 行为契约", { timeout: 20_000 }, () => {
  it("外部探针忽略根路径 307 并确认 /api/health 到达 NAS", async () => {
    const harness = await createCheckPortsHarness(validExpandedConfig);
    try {
      const result = harness.fixture.run(
        externalProbePath,
        ["--domain", domain],
        harness.env,
      );

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout.match(/外部网络探针：/g)).toHaveLength(4);
      const curlLog = await fs.readFile(
        path.join(harness.fixture.stateDir, "curl.log"),
        "utf8",
      );
      for (const request of curlLog.trim().split(/\r?\n/)) {
        expect(request).toContain(`/${domain}/api/health`);
      }
      const opensslLog = await fs.readFile(
        path.join(harness.fixture.stateDir, "openssl.log"),
        "utf8",
      );
      expect(opensslLog).toContain(" -4 ");
      expect(opensslLog).toContain(" -6 ");
      expect(result.stdout).toContain("证书 SHA256");
    } finally {
      await harness.fixture.cleanup();
    }
  });

  it("外部探针缺少 NAS 标识 header 时必须失败", async () => {
    const harness = await createCheckPortsHarness(validExpandedConfig);
    try {
      const result = harness.fixture.run(
        externalProbePath,
        ["--domain", domain],
        { ...harness.env, MOCK_CURL_NO_HEADER: "1" },
      );

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("X-LawLink-Node");
    } finally {
      await harness.fixture.cleanup();
    }
  });

  it("外部探针 HTTP 200 或 HTTPS 3xx 时必须失败", async () => {
    const httpHarness = await createCheckPortsHarness(validExpandedConfig);
    try {
      const result = httpHarness.fixture.run(
        externalProbePath,
        ["--domain", domain],
        { ...httpHarness.env, MOCK_CURL_HTTP_STATUS: "200" },
      );

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("HTTP");
      expect(result.stderr).toContain("3xx");
    } finally {
      await httpHarness.fixture.cleanup();
    }

    const httpsHarness = await createCheckPortsHarness(validExpandedConfig);
    try {
      const result = httpsHarness.fixture.run(
        externalProbePath,
        ["--domain", domain],
        { ...httpsHarness.env, MOCK_CURL_HTTPS_STATUS: "308" },
      );

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("HTTPS");
      expect(result.stderr).toContain("200");
    } finally {
      await httpsHarness.fixture.cleanup();
    }
  });

  it("外部探针 HTTP 3xx 缺少 Location 时必须失败", async () => {
    const harness = await createCheckPortsHarness(validExpandedConfig);
    try {
      const result = harness.fixture.run(
        externalProbePath,
        ["--domain", domain],
        { ...harness.env, MOCK_CURL_HTTP_NO_LOCATION: "1" },
      );

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("Location");
    } finally {
      await harness.fixture.cleanup();
    }
  });

  it("外部探针 IPv4/IPv6 证书 SHA256 不一致时必须失败", async () => {
    const harness = await createCheckPortsHarness(validExpandedConfig);
    try {
      const result = harness.fixture.run(
        externalProbePath,
        ["--domain", domain],
        {
          ...harness.env,
          MOCK_IPV4_CERT_FP: "AA:AA",
          MOCK_IPV6_CERT_FP: "BB:BB",
        },
      );

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("证书 SHA256");
    } finally {
      await harness.fixture.cleanup();
    }
  });
});
