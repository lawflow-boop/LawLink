import { sourceProgress } from "@/server/events/source-progress";
/**
 * v0.38: 快递跟踪恢复独立页（v0.37 曾并入 /service-center，现拆回）
 */
import { listExpress } from "@/server/express/actions";
import { getSession } from "@/lib/auth/session";
import { getExpressSettings } from "@/lib/express/settings";
import { prisma } from "@/lib/prisma";
import { matterAssociationFilter } from "@/lib/permissions";
import { ExpressView } from "./_components/express-view";

export default async function ExpressPage() {
  const session = await getSession();
  if (!session?.user) return null;

  const [items, matters, s] = await Promise.all([
    listExpress({ scope: "all", direction: "ALL" }),
    prisma.matter.findMany({
      where: {
        deletedAt: null,
        ...matterAssociationFilter(session.user.id)
      },
      orderBy: { updatedAt: "desc" },
      take: 200,
      select: { id: true, internalCode: true, title: true }
    }),
    getExpressSettings()
  ]);

  const progress = await sourceProgress(session.user, "EXPRESS", items);
  return (
    <ExpressView
      items={items.map(e=>({...e,progress:progress.get(e.id)}))}
      matters={matters}
      configured={s.kdniao.configured || s.kuaidi100.configured}
    />
  );
}
