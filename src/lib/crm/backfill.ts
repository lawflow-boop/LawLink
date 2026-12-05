import type { ClientCooperationStatus } from "@prisma/client";
import {
  inferSourceCategory,
  normalizeSourceName,
} from "@/lib/crm/source";

const BACKFILL_STATUSES = new Set<ClientCooperationStatus>([
  "POTENTIAL",
  "NEGOTIATING",
]);

export function sourceFromLegacyValue(value: string | null | undefined) {
  if (!value) return null;
  const name = value.normalize("NFKC").trim().replace(/\s+/g, " ");
  if (!name) return null;
  return {
    name,
    normalizedName: normalizeSourceName(name),
    category: inferSourceCategory(name),
  };
}

export function resolveLegacyOwner(input: {
  intakeOwnerId: string | null | undefined;
  matterOwnerId: string | null | undefined;
}) {
  return input.intakeOwnerId ?? input.matterOwnerId ?? null;
}

export function planLegacyClientLead(input: {
  deletedAt: Date | null;
  cooperationStatus: ClientCooperationStatus;
  hasOpenSalesLead: boolean;
  hasActiveIntake: boolean;
}) {
  if (input.deletedAt) {
    return { shouldCreate: false as const, reason: "DELETED" as const };
  }
  if (!BACKFILL_STATUSES.has(input.cooperationStatus)) {
    return {
      shouldCreate: false as const,
      reason: "COOPERATION_STATUS" as const,
    };
  }
  if (input.hasOpenSalesLead) {
    return {
      shouldCreate: false as const,
      reason: "OPEN_SALES_LEAD" as const,
    };
  }
  if (input.hasActiveIntake) {
    return {
      shouldCreate: false as const,
      reason: "ACTIVE_INTAKE" as const,
    };
  }
  return { shouldCreate: true as const, reason: null };
}
