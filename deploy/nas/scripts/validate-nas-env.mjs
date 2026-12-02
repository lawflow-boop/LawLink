#!/usr/bin/env node

const failures = [];

function required(name) {
  const value = process.env[name]?.trim() ?? "";
  if (!value) {
    failures.push(`${name} must be set`);
    return "";
  }
  if (
    /^(?:REPLACE|CHANGE_ME)/i.test(value) ||
    /REPLACE_/i.test(value) ||
    /\bOWNER\b/.test(value)
  ) {
    failures.push(`${name} still contains a placeholder`);
    return "";
  }
  return value;
}

function validateBase64Key(name, value) {
  if (!value) return;
  const decoded = Buffer.from(value, "base64");
  const normalizedInput = value.replace(/\s/g, "").replace(/=+$/, "");
  const normalizedDecoded = decoded.toString("base64").replace(/=+$/, "");
  if (decoded.length !== 32 || normalizedInput !== normalizedDecoded) {
    failures.push(`${name} must be base64 for exactly 32 bytes`);
  }
}

function validateImage(value) {
  if (!value) return;
  if (value.endsWith(":latest")) {
    failures.push("LAWLINK_IMAGE must use a version tag or digest, not latest");
    return;
  }
  const digest = value.match(/@sha256:([a-f0-9]{64})$/i);
  if (value.includes("@sha256:") && !digest) {
    failures.push("LAWLINK_IMAGE has an invalid sha256 digest");
    return;
  }
  if (!digest) {
    const lastSegment = value.slice(value.lastIndexOf("/") + 1);
    if (!/:[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(lastSegment)) {
      failures.push("LAWLINK_IMAGE must use an explicit version tag or digest");
    }
  }
}

const domain = required("LAWLINK_DOMAIN");
if (
  domain &&
  (!domain.includes(".") ||
    !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(domain))
) {
  failures.push("LAWLINK_DOMAIN must be a bare DNS hostname");
}

const image = required("LAWLINK_IMAGE");
validateImage(image);

const postgresDb = required("POSTGRES_DB");
if (postgresDb && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(postgresDb)) {
  failures.push("POSTGRES_DB must be a PostgreSQL-safe identifier");
}

const postgresUser = required("POSTGRES_USER");
if (postgresUser && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(postgresUser)) {
  failures.push("POSTGRES_USER must be a PostgreSQL-safe identifier");
}

const postgresPassword = required("POSTGRES_PASSWORD");
if (postgresPassword && !/^[a-f0-9]{64}$/i.test(postgresPassword)) {
  failures.push("POSTGRES_PASSWORD must be 64 hexadecimal characters");
}

validateBase64Key("NEXTAUTH_SECRET", required("NEXTAUTH_SECRET"));
validateBase64Key(
  "STORAGE_ENCRYPTION_KEY",
  required("STORAGE_ENCRYPTION_KEY"),
);

const seedAdminEmail = required("SEED_ADMIN_EMAIL").toLowerCase();
if (
  seedAdminEmail &&
  (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(seedAdminEmail) ||
    seedAdminEmail === "admin@lawlink.local")
) {
  failures.push("SEED_ADMIN_EMAIL must be a real administrator email");
}

const seedAdminPassword = required("SEED_ADMIN_PASSWORD");
if (
  seedAdminPassword &&
  (seedAdminPassword.length < 16 ||
    seedAdminPassword === "ChangeMe!2026" ||
    /^password$/i.test(seedAdminPassword))
) {
  failures.push("SEED_ADMIN_PASSWORD is too weak or uses the forbidden default");
}

required("SEED_ADMIN_NAME");

const disableCron = required("DISABLE_CRON");
if (disableCron && !["0", "1"].includes(disableCron)) {
  failures.push("DISABLE_CRON must be 0 or 1");
}

const backupCronEnabled = required("BACKUP_CRON_ENABLED");
if (backupCronEnabled !== "false") {
  failures.push("BACKUP_CRON_ENABLED must be false for this deployment phase");
}

const nextAuthUrl = process.env.NEXTAUTH_URL?.trim();
if (nextAuthUrl && nextAuthUrl !== `https://${domain}`) {
  failures.push("NEXTAUTH_URL must equal https:// plus LAWLINK_DOMAIN");
}

if (failures.length > 0) {
  console.error("NAS environment validation failed:");
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log("NAS environment validation passed.");
