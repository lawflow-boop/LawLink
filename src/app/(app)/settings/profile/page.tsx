import { PageHeader } from "@/components/patterns/moan";
import { requireSession } from "@/lib/auth/session";
import { prisma } from "@/lib/prisma";
import { ChangePasswordForm } from "./_components/change-password-form";
import { TotpCard } from "./_components/totp-card";
import { AvatarForm } from "./_components/avatar-form";
import { ProfileBasicsForm } from "@/components/users/profile-basics-form";
import { IdentityForm } from "@/components/users/identity-form";
import { roleDisplayName } from "@/lib/roles/catalog";

export default async function ProfilePage() {
  const session = await requireSession("personal");
  const user = session.user;
  // 从 DB 读最新头像（避免 JWT 缓存导致上传后不刷新）
  const dbUser = await prisma.user.findUniqueOrThrow({
    where: { id: user.id },
    select: { avatar: true, name: true, email: true, phone: true, role: true, updatedAt: true, totpEnabled: true }
  });

  return (
    <div className="space-y-4">
      <PageHeader title="个人设置" sub="基本资料、身份证件与登录安全" />
      <div className="oa-expense-grid">
      <section className="card p-6">
        <h2 className="mb-5 text-base font-semibold">个人信息</h2>
        <div className="grid gap-5">
          <AvatarForm name={dbUser.name} role={roleDisplayName(user)} initialAvatar={dbUser?.avatar ?? null} />
          <div className="border-t border-[var(--bd-hair)] pt-5">
            <ProfileBasicsForm key={dbUser.updatedAt.toISOString()} layout="stacked" profile={{ name: dbUser.name, email: dbUser.email, phone: dbUser.phone, updatedAt: dbUser.updatedAt.toISOString() }} extraFields={<IdentityForm />} />
          </div>
        </div>
      </section>

      <div className="oa-stack">
        <section className="card p-6">
          <h2 className="mb-4 text-base font-semibold">修改密码</h2>
          <ChangePasswordForm />
        </section>
        <TotpCard enabled={dbUser.totpEnabled} />
      </div>
      </div>
    </div>
  );
}
