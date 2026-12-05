#!/usr/bin/env node

import { isIP } from "node:net";
import { z } from "zod/v3";

const failures = [];

function required(name) {
  const value = process.env[name] ?? "";
  if (!value) {
    failures.push(`${name} must be set`);
    return "";
  }
  if (value !== value.trim()) {
    failures.push(`${name} must not have leading or trailing whitespace`);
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

function validateAppImage(value) {
  if (!value) return;
  if (/:(?:latest|main|stable|production)(?:@|$)/i.test(value)) {
    failures.push(
      "LAWLINK_IMAGE must use an immutable sha256 digest and must not use a floating tag",
    );
    return;
  }
  const digest = value.match(/@sha256:([a-f0-9]{64})$/i);
  if (!digest) {
    failures.push("LAWLINK_IMAGE must use an immutable sha256 digest");
  }
}

function validatePrivateIpv4(name, value) {
  if (!value) return;
  if (isIP(value) !== 4) {
    failures.push(`${name} must be a private IPv4 address`);
    return;
  }

  const [first, second] = value.split(".").map(Number);
  const isPrivate =
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168);
  if (!isPrivate) {
    failures.push(
      `${name} must not be a wildcard, loopback, link-local, or public address`,
    );
  }
}

const domain = required("LAWLINK_DOMAIN");
if (domain) {
  const labels = domain.split(".");
  const validLabels =
    labels.length > 1 &&
    labels.every(
      (label) =>
        label.length >= 1 &&
        label.length <= 63 &&
        /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label),
    );
  if (isIP(domain) !== 0) {
    failures.push("LAWLINK_DOMAIN must not be an IP literal");
  } else if (domain.length > 253 || !validLabels) {
    failures.push("LAWLINK_DOMAIN must be a valid bare DNS hostname");
  }
}

const image = required("LAWLINK_IMAGE");
validateAppImage(image);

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

const nextAuthSecret = required("NEXTAUTH_SECRET");
const storageEncryptionKey = required("STORAGE_ENCRYPTION_KEY");
validateBase64Key("NEXTAUTH_SECRET", nextAuthSecret);
validateBase64Key("STORAGE_ENCRYPTION_KEY", storageEncryptionKey);

const seedAdminEmail = required("SEED_ADMIN_EMAIL");
if (seedAdminEmail && seedAdminEmail !== seedAdminEmail.toLowerCase()) {
  failures.push("SEED_ADMIN_EMAIL must be lowercase");
}
const emailSchema = z.string().email();
if (seedAdminEmail && !emailSchema.safeParse(seedAdminEmail).success) {
  failures.push("SEED_ADMIN_EMAIL must match NextAuth's email validation");
}
if (seedAdminEmail.toLowerCase() === "admin@lawlink.local") {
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

const rawSecrets = [
  {
    name: "POSTGRES_PASSWORD",
    value: postgresPassword,
  },
  {
    name: "NEXTAUTH_SECRET",
    value: nextAuthSecret,
  },
  {
    name: "STORAGE_ENCRYPTION_KEY",
    value: storageEncryptionKey,
  },
  {
    name: "SEED_ADMIN_PASSWORD",
    value: seedAdminPassword,
  },
].filter((secret) => secret.value);

let secretsMustBeDistinct =
  new Set(rawSecrets.map((secret) => secret.value)).size !==
  rawSecrets.length;

const normalizedSecretGroups = new Map();
for (const secret of rawSecrets) {
  const encodedAsBase64 = ["NEXTAUTH_SECRET", "STORAGE_ENCRYPTION_KEY"].includes(
    secret.name,
  );
  const material = encodedAsBase64
    ? Buffer.from(secret.value, "base64").toString("hex")
    : Buffer.from(secret.value, "utf8").toString("hex");
  const names = normalizedSecretGroups.get(material) ?? [];
  names.push(secret.name);
  normalizedSecretGroups.set(material, names);
}
if ([...normalizedSecretGroups.values()].some((names) => names.length > 1)) {
  secretsMustBeDistinct = true;
}
if (secretsMustBeDistinct) {
  failures.push(
    "POSTGRES_PASSWORD, NEXTAUTH_SECRET, STORAGE_ENCRYPTION_KEY, and SEED_ADMIN_PASSWORD must be distinct",
  );
}

const disableCron = required("DISABLE_CRON");
if (disableCron && !["0", "1"].includes(disableCron)) {
  failures.push("DISABLE_CRON must be 0 or 1");
}

const backupCronEnabled = required("BACKUP_CRON_ENABLED");
if (backupCronEnabled !== "false") {
  failures.push("BACKUP_CRON_ENABLED must be false for this deployment phase");
}

const nasWireGuardIp = required("NAS_WG_IP");
validatePrivateIpv4("NAS_WG_IP", nasWireGuardIp);

const nasWireGuardInterface = required("NAS_WG_INTERFACE");
if (
  nasWireGuardInterface &&
  !/^[A-Za-z0-9_.:-]+$/.test(nasWireGuardInterface)
) {
  failures.push(
    "NAS_WG_INTERFACE contains unsupported interface-name characters",
  );
}

const nasLanBindIp = required("NAS_LAN_BIND_IP");
validatePrivateIpv4("NAS_LAN_BIND_IP", nasLanBindIp);

if (nasWireGuardIp && nasWireGuardIp === nasLanBindIp) {
  failures.push("NAS_WG_IP and NAS_LAN_BIND_IP must be different addresses");
}

const nasLanHttpsPort = required("NAS_LAN_HTTPS_PORT");
if (nasLanHttpsPort) {
  if (!/^[0-9]+$/.test(nasLanHttpsPort)) {
    failures.push("NAS_LAN_HTTPS_PORT must be an integer TCP port");
  } else {
    const port = Number(nasLanHttpsPort);
    if (port < 1 || port > 65535) {
      failures.push("NAS_LAN_HTTPS_PORT must be between 1 and 65535");
    } else if (port === 9443) {
      failures.push(
        "NAS_LAN_HTTPS_PORT must not use UGOS management port 9443",
      );
    }
  }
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
