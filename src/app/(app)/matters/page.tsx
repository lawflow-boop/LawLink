import { requireSession } from "@/lib/auth/session";
import { hasCustomPermission } from "@/lib/roles/catalog";
import { matterReadVisibilityFilter } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { listReadableTeams } from "@/server/teams/actions";
import { matchingNumber } from "@/lib/matters/number-search";
import { listMatters, getMatterTabCounts } from "@/server/matters/actions";
import { listIntakes } from "@/server/intakes/actions";
import { listClients } from "@/server/clients/actions";
import { listActiveColleagues } from "@/server/users/actions";
import { MattersViewV4 } from "./_components/matters-view-v4";
import type { MatterRowDetail } from "./_components/matters-table";
import type { MatterCategory } from "@prisma/client";

export type MattersTab = "intake" | "active" | "archived" | "revision" | "all";
export type MatterSortBy = "intakeDate";
export type MatterSortDir = "asc" | "desc";

const MATTERS_PAGE_SIZE = 12;

function resolveTab(input?: string): MattersTab {
  if (input === "intake" || input === "archived" || input === "revision" || input === "all") return input;
  return "active";
}

function resolveSortDir(input?: string): MatterSortDir {
  return input === "asc" ? "asc" : "desc";
}

function resolvePage(input?: string) {
  const value = input ? Number(input) : 1;
  return Number.isInteger(value) && value > 0 ? value : 1;
}

function resolveDateStart(input?: string) {
  return resolveDateBoundary(input, false);
}

function resolveDateEnd(input?: string) {
  return resolveDateBoundary(input, true);
}

function resolveDateBoundary(input: string | undefined, endOfDay: boolean) {
  if (!input) return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input);
  if (!match) return undefined;
  return new Date(input + (endOfDay ? "T23:59:59.999+08:00" : "T00:00:00+08:00"));
}

type Props = {
  searchParams: Promise<{
    tab?: string;
    search?: string;
    category?: MatterCategory;
    status?: string; // all tab 下的状态筛选
    from?: string; // 收案时间起 yyyy-mm-dd
    to?: string; // 收案时间止
    sortBy?: string;
    sortDir?: string;
    page?: string;
    new?: string;
    clientId?: string;
    scope?: "all" | "mine" | "team";
    teamId?: string;
    ownerId?: string;
  }>;
};

export default async function MattersPage({ searchParams }: Props) {
  const params = await searchParams;
  const { user } = await requireSession("personal");
  const canIntake = hasCustomPermission(user, "matters.read");
  const canCreate = hasCustomPermission(user, "intakes.create");
  const tab = !canIntake && ["intake", "revision"].includes(params.tab ?? "") ? "active" : resolveTab(params.tab);
  const page = resolvePage(params.page);
  const sortBy = "intakeDate";
  const sortDir = resolveSortDir(params.sortDir);
  const dateFrom = resolveDateStart(params.from);
  const dateTo = resolveDateEnd(params.to);

  // 收案抽屉所需：客户下拉 + 同事列表
  const [clientsResponse, colleagues, readableTeams] = await Promise.all([
    canCreate && hasCustomPermission(user, "clients.read") ? listClients({ pageSize: 100 }) : { items: [] },
    listActiveColleagues(),
    listReadableTeams()
  ]);

  const tabCounts = await getMatterTabCounts({
    search: params.search, intakeDateFrom: dateFrom, intakeDateTo: dateTo,
    scope: params.scope, teamId: params.teamId, ownerId: params.ownerId, category: params.category
  });

  if (tab === "intake" || tab === "revision") {
    // 待审批 / 待补正：从 Intake 表筛
    const intakeSortBy = "intakeDate";
    const intakes = await listIntakes({
      search: params.search,
      scope: params.scope, teamId: params.teamId, ownerId: params.ownerId,
      category: params.category,
      statusIn:
        tab === "intake"
          ? ["INTAKE", "PENDING_CONFIRMATION"]
          : ["NEEDS_REVISION"],
      receivedAtFrom: dateFrom,
      receivedAtTo: dateTo,
      sortBy: intakeSortBy,
      sortDir,
      page,
      pageSize: MATTERS_PAGE_SIZE
    });
    return (
      <MattersViewV4 canIntake={canIntake} canCreate={canCreate}
        tab={tab}
        intakeData={{
          items: intakes.items.map((i) => ({
            id: i.id,
            title: i.title,
            category: i.category,
            status: i.status,
            receivedAt: i.receivedAt,
            client: i.client ? { id: i.client.id, name: i.client.name } : null,
            cause: i.cause,
            parties: i.parties,
            conflictChecks: i.conflictChecks,
            matter: i.matter,
            claimAmount: i.claimAmount ? Number(i.claimAmount) : null,
            ownerName: i.ownerUser?.name ?? null
          })),
          total: intakes.total,
          page: intakes.page,
          pageSize: intakes.pageSize
        }}
        clientOptions={clientsResponse.items.map((c) => ({
          id: c.id,
          name: c.name,
          type: c.type
        }))}
        colleagues={colleagues}
        readableTeams={readableTeams}
        initialFilters={{
          scope: params.scope ?? "all", teamId: params.teamId, ownerId: params.ownerId,
          search: params.search ?? "",
          category: params.category ?? "ALL",
          from: params.from,
          to: params.to,
          sortBy: intakeSortBy,
          sortDir
        }}
        autoOpenIntake={canCreate && params.new === "1"}
        initialClientId={params.clientId}
        tabCounts={tabCounts}
      />
    );
  }

  // active / archived / all：查 Matter 表
  let statusGroup: { statusIn?: ("PENDING_ACCEPTANCE" | "IN_PROGRESS" | "ON_HOLD" | "CLOSED" | "ARCHIVED")[]; statusNotIn?: ("PENDING_ACCEPTANCE" | "IN_PROGRESS" | "ON_HOLD" | "CLOSED" | "ARCHIVED")[] } = {};
  if (tab === "archived") {
    statusGroup = { statusIn: ["ARCHIVED"] };
  } else if (tab === "active") {
    statusGroup = { statusNotIn: ["CLOSED", "ARCHIVED"] };
  } else if (tab === "all") {
    // 全部案件：通过收案审批的（排除 PENDING_ACCEPTANCE — 那是收案阶段）
    // 可被 searchParams.status 进一步筛选
    if (params.status === "active") {
      statusGroup = { statusIn: ["IN_PROGRESS", "ON_HOLD"] };
    } else if (params.status === "closed") {
      statusGroup = { statusIn: ["CLOSED"] };
    } else if (params.status === "archived") {
      statusGroup = { statusIn: ["ARCHIVED"] };
    } else {
      statusGroup = { statusIn: ["IN_PROGRESS", "ON_HOLD", "CLOSED", "ARCHIVED"] };
    }
  }

  const matters = await listMatters({
    scope: params.scope, teamId: params.teamId, ownerId: params.ownerId,
    search: params.search,
    category: params.category,
    page,
    pageSize: MATTERS_PAGE_SIZE,
    ...statusGroup,
    intakeDateFrom: dateFrom,
    intakeDateTo: dateTo,
    sortBy,
    sortDir
  });

  // 两层可见性：仅对当前页内具备详情查看权的案件补齐原版墨案阶段进度、期限阶梯与标的额；
  // 无详情权的案件 detail=null，服务端不查询、不下发任何详情层字段。
  const pageIds = matters.items.map((m) => m.id);
  const detailRows = pageIds.length > 0
    ? await prisma.matter.findMany({
        where: {
          AND: [
            { id: { in: pageIds }, deletedAt: null },
            matterReadVisibilityFilter(user.id, user.role, user.rolePermissions)
          ]
        },
        select: {
          id: true,
          category: true,
          ourStanding: true,
          claimAmount: true,
          archiveRecords: { where: { status: "PENDING_REVIEW" }, select: { id: true }, take: 1 },
          procedures: {
            where: { engagement: "ENGAGED" },
            orderBy: { order: "desc" },
            select: {
              id: true,
              type: true,
              customLabel: true,
              caseNumber: true,
              status: true,
              deadlines: {
                where: { completed: false },
                select: { id: true, title: true, dueAt: true, category: true },
                orderBy: { dueAt: "asc" }
              }
            }
          }
        }
      })
    : [];
  const detailMap = new Map<string, MatterRowDetail>(
    detailRows.map((d) => [
      d.id,
      {
        category: d.category,
        ourStanding: d.ourStanding,
        claimAmount: d.claimAmount != null ? Number(d.claimAmount) : null,
        archiving: d.archiveRecords.length > 0,
        procedures: d.procedures
      }
    ])
  );

  return (
    <MattersViewV4 canIntake={canIntake} canCreate={canCreate}
      tab={tab}
      tabCounts={tabCounts}
      matterData={{
        items: matters.items.map((m) => ({
          ...m,
          matchedCaseNumber: params.search ? matchingNumber(m.caseNumbers,params.search) : undefined,
          detail: detailMap.get(m.id) ?? null
        })),
        total: matters.total,
        page: matters.page,
        pageSize: matters.pageSize
      }}
      clientOptions={clientsResponse.items.map((c) => ({
        id: c.id,
        name: c.name,
        type: c.type
      }))}
      colleagues={colleagues}
      readableTeams={readableTeams}
      initialFilters={{
          scope: params.scope ?? "all", teamId: params.teamId, ownerId: params.ownerId,
        search: params.search ?? "",
        category: params.category ?? "ALL",
        status: params.status,
        from: params.from,
        to: params.to,
        sortBy,
        sortDir
      }}
      autoOpenIntake={canCreate && params.new === "1"}
      initialClientId={params.clientId}
    />
  );
}
