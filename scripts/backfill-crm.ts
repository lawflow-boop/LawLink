import { Prisma } from "@prisma/client";
import {
  planLegacyClientLead,
  resolveLegacyOwner,
  sourceFromLegacyValue,
} from "../src/lib/crm/backfill";
import { prisma } from "../src/lib/prisma";

const ACTIVE_INTAKE_STATUSES = [
  "INTAKE",
  "PENDING_CONFIRMATION",
  "NEEDS_REVISION",
] as const;
const BATCH_SIZE = 100;

type LegacyClient = Prisma.ClientGetPayload<{
  select: {
    id: true;
    name: true;
    source: true;
    cooperationStatus: true;
    deletedAt: true;
    intakes: {
      select: { ownerUserId: true };
    };
    matters: {
      select: { ownerId: true };
    };
    salesLeads: {
      select: { id: true };
    };
  };
}>;

function argValue(name: string) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main() {
  const apply = process.argv.includes("--apply");
  const dryRun = process.argv.includes("--dry-run");
  if (apply === dryRun) {
    throw new Error("请且仅使用 --dry-run 或 --apply");
  }
  const actorId =
    argValue("--actor-id") ?? process.env.CRM_BACKFILL_ACTOR_ID ?? "";
  if (apply && !actorId) {
    throw new Error(
      "应用回填必须提供 --actor-id 或 CRM_BACKFILL_ACTOR_ID；不会自动使用管理员账号",
    );
  }

  if (apply) {
    const actor = await prisma.user.findUnique({
      where: { id: actorId },
      select: { active: true },
    });
    if (!actor?.active) throw new Error("回填操作人不存在或已停用");
  }

  const counters = {
    clientsScanned: 0,
    leadsPlanned: 0,
    leadsCreated: 0,
    sourcesCreated: 0,
    ownersResolved: 0,
    leadsPlacedInPool: 0,
    skippedRecords: 0,
  };
  const sourceIds = new Map<string, string>();
  const now = new Date();
  const rule = await prisma.leadPoolRule.findUnique({
    where: { id: "default" },
    select: { firstFollowUpHours: true },
  });
  const firstFollowUpHours = rule?.firstFollowUpHours ?? 24;
  const firstFollowUpDueAt = new Date(
    now.getTime() + firstFollowUpHours * 3_600_000,
  );

  let cursor: string | undefined;
  for (;;) {
    const clients: LegacyClient[] = await prisma.client.findMany({
      where: {
        deletedAt: null,
        cooperationStatus: { in: ["POTENTIAL", "NEGOTIATING"] },
        salesLeads: { none: { closedAt: null } },
        intakes: {
          none: { status: { in: [...ACTIVE_INTAKE_STATUSES] } },
        },
      },
      orderBy: { id: "asc" },
      take: BATCH_SIZE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
        name: true,
        source: true,
        cooperationStatus: true,
        deletedAt: true,
        intakes: {
          where: { status: { in: [...ACTIVE_INTAKE_STATUSES] } },
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { ownerUserId: true },
        },
        matters: {
          where: { deletedAt: null },
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { ownerId: true },
        },
        salesLeads: {
          where: { closedAt: null },
          take: 1,
          select: { id: true },
        },
      },
    });

    counters.clientsScanned += clients.length;
    const pending = clients.flatMap((client) => {
      const plan = planLegacyClientLead({
        deletedAt: client.deletedAt,
        cooperationStatus: client.cooperationStatus,
        hasOpenSalesLead: client.salesLeads.length > 0,
        hasActiveIntake: client.intakes.length > 0,
      });
      if (!plan.shouldCreate) {
        counters.skippedRecords += 1;
        return [];
      }
      const ownerId = resolveLegacyOwner({
        intakeOwnerId: client.intakes[0]?.ownerUserId,
        matterOwnerId: client.matters[0]?.ownerId,
      });
      if (ownerId) counters.ownersResolved += 1;
      else counters.leadsPlacedInPool += 1;
      counters.leadsPlanned += 1;
      return [{ client, ownerId, source: sourceFromLegacyValue(client.source) }];
    });

    if (apply && pending.length > 0) {
      await prisma.$transaction(
        async (tx) => {
          for (const item of pending) {
            let sourceId: string | null = null;
            if (item.source) {
              sourceId = sourceIds.get(item.source.normalizedName) ?? null;
              if (!sourceId) {
                const existing = await tx.clientSource.findUnique({
                  where: { normalizedName: item.source.normalizedName },
                  select: { id: true },
                });
                const source =
                  existing ??
                  (await tx.clientSource.create({
                    data: {
                      ...item.source,
                      createdById: actorId,
                    },
                    select: { id: true },
                  }));
                if (!existing) counters.sourcesCreated += 1;
                sourceId = source.id;
                sourceIds.set(item.source.normalizedName, source.id);
              }
            }
            await tx.salesLead.create({
              data: {
                clientId: item.client.id,
                title: item.client.name,
                createdById: actorId,
                sourceId,
                ownerId: item.ownerId,
                ownerAssignedAt: item.ownerId ? now : null,
                firstFollowUpDueAt: item.ownerId ? firstFollowUpDueAt : null,
                poolStatus: item.ownerId ? "OWNED" : "POOL",
                poolEnteredAt: item.ownerId ? null : now,
              },
            });
            counters.leadsCreated += 1;
          }
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    }

    if (clients.length < BATCH_SIZE) break;
    cursor = clients.at(-1)?.id;
    if (!cursor) break;
  }

  console.log(
    JSON.stringify(
      {
        mode: apply ? "apply" : "dry-run",
        ...counters,
      },
      null,
      2,
    ),
  );
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
