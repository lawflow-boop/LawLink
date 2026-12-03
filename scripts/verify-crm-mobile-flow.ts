import { evaluateLeadPool } from "../src/lib/crm/pool-policy";
import { assertClaimableLead } from "../src/server/crm/claims";

const baseUrl =
  process.env.LAWLINK_APP_URL?.replace(/\/$/, "") ?? "http://127.0.0.1:3000";
const base = {
  warningDays: 7,
  graceDays: 3,
  firstFollowUpHours: 24,
  ownerAssignedAt: new Date("2026-12-01T09:00:00+08:00"),
  lastEffectiveFollowUpAt: null,
  nextFollowUpAt: null,
  protectionUntil: null,
  poolStatus: "OWNED",
  hasOpenIntake: false,
  hasMatter: false,
  closedAt: null,
};

async function main() {
  const warning = evaluateLeadPool({
    ...base,
    now: new Date("2026-12-08T09:00:00+08:00"),
  });
  const pooled = evaluateLeadPool({
    ...base,
    now: new Date("2026-12-11T09:00:00+08:00"),
    poolStatus: "WARNING",
  });
  assertClaimableLead({
    poolStatus: "POOL",
    ownerId: null,
    closedAt: null,
  });
  if (warning.status !== "WARNING" || pooled.status !== "POOL") {
    throw new Error("公海状态机未通过");
  }

  const manifestResponse = await fetch(`${baseUrl}/manifest.webmanifest`);
  if (!manifestResponse.ok) {
    throw new Error(`manifest 无法访问：${manifestResponse.status}`);
  }
  const manifest = (await manifestResponse.json()) as {
    start_url?: string;
    display?: string;
  };
  if (manifest.start_url !== "/crm" || manifest.display !== "standalone") {
    throw new Error("manifest 关键字段不正确");
  }

  const offlineResponse = await fetch(`${baseUrl}/offline`);
  if (!offlineResponse.ok) {
    throw new Error(`离线页无法访问：${offlineResponse.status}`);
  }

  console.log("crm-policy: warning@7d -> pool@10d");
  console.log("crm-claim: pooled lead claimable");
  console.log(`pwa-manifest: ok (${manifestResponse.status})`);
  console.log(`pwa-offline: ok (${offlineResponse.status})`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
