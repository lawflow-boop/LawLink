import { redirect } from "next/navigation";

import { AdminShell } from "@/components/layout/admin-shell";
import { getSession } from "@/lib/auth/session";
import { canEnterAdminWorkspace, isSystemAdmin } from "@/lib/auth/system-role";
import { prisma } from "@/lib/prisma";
import { enterpriseScopeFor } from "@/lib/roles/catalog";
import { getFirmProfile } from "@/server/settings/firm-profile";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  if (!session?.user) redirect("/login");

  const systemAdmin = isSystemAdmin(session.user);
  const canUseAdminWorkspace = canEnterAdminWorkspace(session.user);
  const canImportEnterprise = Boolean(
    enterpriseScopeFor(session.user, "enterprise.import"),
  );
  if (!canEnterAdminWorkspace(session.user) && !canImportEnterprise) {
    redirect("/settings/profile");
  }

  const [profile, currentUser] = await Promise.all([
    getFirmProfile(),
    prisma.user.findUnique({ where: { id: session.user.id }, select: { avatar: true } })
  ]);

  return (
    <AdminShell
      firmName={profile.firmName}
      user={{
        name: session.user.name ?? "当前用户",
        roleName: session.user.roleName ?? "当前岗位",
        avatar: currentUser?.avatar ?? null
      }}
      isSystemAdmin={systemAdmin}
      canUseAdminWorkspace={canUseAdminWorkspace}
      canImportEnterprise={canImportEnterprise}
    >
      {children}
    </AdminShell>
  );
}
