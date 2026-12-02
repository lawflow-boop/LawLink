// @vitest-environment node
import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const composePath = path.join(root, "deploy/nas/compose.yaml");
const caddyPath = path.join(root, "deploy/nas/Caddyfile");

describe("NAS 部署契约", () => {
  it("PostgreSQL 不发布宿主机端口", async () => {
    const compose = await fs.readFile(composePath, "utf8");
    const dbBlock = compose.slice(
      compose.indexOf("  db:"),
      compose.indexOf("  app:"),
    );
    expect(dbBlock).not.toMatch(/^\s+ports:/m);
  });

  it("应用不发布宿主机端口，仅供 Caddy 内网访问", async () => {
    const compose = await fs.readFile(composePath, "utf8");
    const appBlock = compose.slice(
      compose.indexOf("  app:"),
      compose.indexOf("  caddy:"),
    );
    expect(appBlock).not.toMatch(/^\s+ports:/m);
  });

  it("只有 Caddy 发布 9080:80 和 9443:443", async () => {
    const compose = await fs.readFile(composePath, "utf8");
    const portMappings = [...compose.matchAll(/^\s+-\s+"([^"]+:[^"]+)"$/gm)]
      .map((match) => match[1]);
    expect(portMappings).toEqual(["9080:80", "9443:443"]);
  });

  it("数据库、附件和导入目录使用 NAS 绝对路径", async () => {
    const compose = await fs.readFile(composePath, "utf8");
    expect(compose).toContain("/volume1/docker/lawlink/postgres");
    expect(compose).toContain("/volume1/docker/lawlink/storage");
    expect(compose).toContain("/volume1/docker/lawlink/imports");
  });

  it("Caddy 不缓存业务响应", async () => {
    const caddy = await fs.readFile(caddyPath, "utf8");
    expect(caddy).toContain("reverse_proxy app:3000");
    expect(caddy).not.toMatch(/cache/i);
  });
});
