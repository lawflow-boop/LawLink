import { activeTailOwners } from "@/server/archive/tail-owners";
import { requireSystemAdminPage } from "@/lib/auth/session";
import { listRoleDefinitions } from "@/server/roles/actions";
import { RolesView } from "./_components/roles-view";
import { prisma } from "@/lib/prisma";

export default async function RolesPage() {
  await requireSystemAdminPage();
  const data = await listRoleDefinitions();
  if (!data.ready) {
    return <div className="rounded-xl border bg-card p-6"><h2 className="text-lg font-semibold">角色管理待启用</h2><p className="mt-2 text-sm text-muted-foreground">完成数据库升级后即可新增岗位角色；现有岗位继续使用。</p></div>;
  }

  // M-2a（2026-09-20 C 批）：配置缺口持续可见——不是一次性向导，配置缺失期间常显警示
  const [tailOwners, pendingReceipts] = await Promise.all([
    activeTailOwners(prisma),
    prisma.feeEntry.count({ where: { type: "RECEIVED", confirmState: "PENDING" } })
  ]);
  // finance.confirm 持有者 = 内置财务岗 + 自定义角色显式授予
  const confirmGrantUsers = await prisma.user.count({
    where: { active: true, OR: [{ role: "FINANCE" }, { role: "CUSTOM", roleDefinition: { active: true, permissions: { some: { permissionKey: "finance.confirm", scope: "ALL" } } } }] }
  });
  const gaps: { level: "high" | "warn"; text: string }[] = [];
  if (pendingReceipts > 0 && confirmGrantUsers === 0) {
    gaps.push({ level: "high", text: `当前有 ${pendingReceipts} 笔待确认实收，但全所没有任何持有「确认实收到账」资格的有效账号（内置财务岗或授权角色）——款项将无法计入实收与回款。请为合适人员配置财务岗或含 finance.confirm 的角色。` });
  }
  if (!tailOwners.length) {
    gaps.push({ level: "warn", text: "尚无可承担归档后财务收尾的在岗人员。请核对财务岗或自定义角色的收尾与财务查看权限，受限案件还需核对经办关系。" });
  }

  return <RolesView roles={data.roles} builtins={data.builtins} gaps={gaps} />;
}