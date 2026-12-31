export type SystemRoleUser = {
  systemRole?: string | null;
};

export function isSystemAdmin(user: SystemRoleUser | null | undefined): boolean {
  return user?.systemRole === "SUPER_ADMIN";
}

export function canEnterAdminWorkspace(
  user: (SystemRoleUser & { role?: string | null; managerAuthorized?: boolean | null }) | null | undefined
): boolean {
  // 仅系统超级管理员与按人授予行政职务者可进入后台（2026-12-25 方案 A：合伙人岗位不再自带）
  return isSystemAdmin(user) || user?.managerAuthorized === true;
}
