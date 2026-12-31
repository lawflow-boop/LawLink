// 与应用一致，运行环境优先于本地 .env。不要把连接参数拼到命令行或日志中。
import { createHash } from "node:crypto";
import { existsSync, createReadStream } from "node:fs";
import { lstat, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const [mode, dir, timestamp] = process.argv.slice(2);

function config() {
  if (existsSync(".env")) process.loadEnvFile(".env");
  const env = process.env;
  const url = new URL(env.DATABASE_URL);
  const database = decodeURIComponent(url.pathname.slice(1));
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || !url.username ||
      !database || /[=/\0]/.test(database)) throw new Error();
  const values = {
    PGHOST: url.hostname.replace(/^\[|\]$/g, ""), PGPORT: url.port || "5432", PGDATABASE: database,
    PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password),
    PGSSLMODE: url.searchParams.get("sslmode") || env.PGSSLMODE || "prefer",
    APP_STORAGE_DIR: path.resolve(env.APP_STORAGE_DIR || "./storage"),
    BACKUP_PASSPHRASE: env.BACKUP_PASSPHRASE || "",
    BACKUP_ALLOW_PLAINTEXT: env.BACKUP_ALLOW_PLAINTEXT || "", CONFIG_OK: "yes"
  };
  if (Object.values(values).some(value => value.includes("\0"))) throw new Error();
  for (const [key, value] of Object.entries(values)) process.stdout.write(key + "\0" + value + "\0");
}

async function manifest() {
  const creating = mode === "create";
  const file = path.join(dir, "manifest.json");
  const data = creating ? {
    version: 2, timestamp, date: new Date().toISOString(), database: process.env.PGDATABASE,
    storage_path: process.env.APP_STORAGE_DIR, encrypted: Boolean(process.env.BACKUP_PASSPHRASE), files: []
  } : JSON.parse(await readFile(file, "utf8"));
  // 旧版将 encrypted 保存为字符串，清单里的文件名也没有 .enc 后缀。
  const legacy = data.version === undefined && ["true", "false"].includes(data.encrypted);
  if (!legacy && (data.version !== 2 || typeof data.encrypted !== "boolean")) throw new Error();
  const encrypted = data.encrypted === true || data.encrypted === "true";
  for (const base of ["database.dump", "storage.tar.gz"]) {
    const name = base + (encrypted ? ".enc" : "");
    const source = path.join(dir, name);
    const stat = await lstat(source);
    if (!stat.isFile() || !stat.size) throw new Error();
    if (legacy) continue;
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(source)) hash.update(chunk);
    const sha256 = hash.digest("hex");
    if (creating) data.files.push({ name, size: stat.size, sha256 });
    else if (!data.files.some(f => f.name === name && f.size === stat.size && f.sha256 === sha256)) throw new Error();
  }
  if (creating) await writeFile(file, JSON.stringify(data, null, 2) + "\n", { flag: "wx" });
  else {
    if (legacy) console.error("旧版备份缺少校验值，仅检查两份文件能否完整读取。");
    console.log(encrypted ? ".enc" : "");
  }
}

try {
  if (mode === "config") config();
  else if (mode === "create" || mode === "verify") await manifest();
  else throw new Error();
} catch {
  console.error(mode === "config" ? "无法读取数据库或存储配置，请检查 DATABASE_URL 和 Node.js 版本。" :
    "备份清单或文件缺失、损坏，无法完成校验。");
  process.exitCode = 1;
}
