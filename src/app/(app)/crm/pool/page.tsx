import { Waves } from "lucide-react";
import { requireCrmSession } from "@/lib/crm/session";
import { prisma } from "@/lib/prisma";
import { crmScopeFor } from "@/lib/roles/catalog";
import { resolveRoleUser } from "@/lib/roles/service";
import { PoolLeadCard } from "../_components/pool-lead-card";
import { PoolManagerControls } from "../_components/pool-manager-controls";

export default async function CrmPoolPage() {
  const { session } = await requireCrmSession("crm.read");
  const canClaim = crmScopeFor(session.user, "crm.write") === "OWN";
  const canManage = crmScopeFor(session.user, "crm.pool.assign") === "ALL";
  const [leads, rule, users] = await Promise.all([
    prisma.salesLead.findMany({
      where: {
        poolStatus: "POOL",
        ownerId: null,
        closedAt: null,
      },
      orderBy: [{ poolEnteredAt: "asc" }, { updatedAt: "desc" }],
      take: 100,
      include: {
        client: {
          select: { name: true },
        },
        source: {
          select: { name: true, category: true },
        },
      },
    }),
    prisma.leadPoolRule.findUnique({
      where: { id: "default" },
      select: { firstFollowUpHours: true },
    }),
    canManage
      ? prisma.user.findMany({
          where: { active: true },
          orderBy: { name: "asc" },
          select: { id: true, name: true, role: true },
        })
      : Promise.resolve([]),
  ]);
  const owners = canManage
    ? (
        await Promise.all(
          users.map(async (user) => {
            const resolved = await resolveRoleUser(user.id, user.role);
            return resolved.enabled &&
              crmScopeFor(
                {
                  role: user.role,
                  rolePermissions: resolved.rolePermissions,
                  managerAuthorized: resolved.managerAuthorized,
                },
                "crm.write",
              )
              ? { id: user.id, name: user.name }
              : null;
          }),
        )
      ).filter((owner): owner is { id: string; name: string } => Boolean(owner))
    : [];

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <header>
        <p className="flex items-center gap-1.5 text-xs font-medium text-[var(--teal)]">
          <Waves aria-hidden="true" size={14} />
          公海
        </p>
        <h1 className="mt-1 text-2xl font-semibold text-foreground">
          可领取客户
        </h1>
        <p className="mt-1 text-sm text-[var(--t-muted)]">
          共 {leads.length} 个客户。领取前请确认能在规定时间内完成首次有效跟进。
        </p>
      </header>

      {canManage && leads.length > 0 ? (
        <PoolManagerControls
          leads={leads.map((lead) => ({
            id: lead.id,
            clientName: lead.client.name,
          }))}
          owners={owners}
        />
      ) : null}

      {leads.length === 0 ? (
        <div className="rounded-[14px] border border-dashed border-[var(--bd-default)] bg-card px-4 py-12 text-center">
          <Waves
            aria-hidden="true"
            className="mx-auto text-[var(--t-faint)]"
            size={28}
          />
          <p className="mt-3 text-sm font-medium text-foreground">
            当前公海没有客户
          </p>
          <p className="mt-1 text-xs text-[var(--t-muted)]">
            逾期未跟进客户会按规则自动流入这里。
          </p>
        </div>
      ) : (
        <div className="grid gap-3">
          {leads.map((lead) => (
            <PoolLeadCard
              key={lead.id}
              canClaim={canClaim}
              firstFollowUpHours={rule?.firstFollowUpHours ?? 24}
              lead={{
                id: lead.id,
                clientName: lead.client.name,
                title: lead.title,
                intentLevel: lead.intentLevel,
                sourceName: lead.source?.name ?? null,
                sourceCategory: lead.source?.category ?? null,
                lastEffectiveFollowUpAt:
                  lead.lastEffectiveFollowUpAt?.toISOString() ?? null,
                poolEnteredAt: lead.poolEnteredAt?.toISOString() ?? null,
                returnReason: lead.returnReason,
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}
