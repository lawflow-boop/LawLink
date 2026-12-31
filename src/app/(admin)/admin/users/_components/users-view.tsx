"use client";

import { useState, useTransition } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { toast } from "sonner";
import { Plus, KeyRound, CircleOff, CircleDot, Loader2, LockOpen, MoreHorizontal, ShieldCheck, ShieldOff, Smartphone } from "lucide-react";
import type { SystemRole, UserRole } from "@prisma/client";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
  SheetFooter
} from "@/components/ui/sheet";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription
} from "@/components/ui/dialog";
import {
  createUser,
  updateUserRole,
  updateUserSystemRole,
  setUserActive,
  setUserManagerAuthorized,
  setUserConflictReviewer,
  unlockUserLogin,
  resetUserPassword,
  forceEnforceTotp
} from "@/server/users/actions";
import { ProfileBasicsForm } from "@/components/users/profile-basics-form";
import { IdentityForm } from "@/components/users/identity-form";
import { IdentityDocumentFields, type IdentityDocumentDraft } from "@/components/users/identity-document-fields";
import { identityDocumentInputSchema } from "@/lib/identity-documents";
import { userRoleLabel } from "@/lib/enums";
import { AdminPageHeader } from "@/components/layout/admin-page-header";
import { confirmDialog } from "@/components/patterns/confirm-dialog";
import { formatDate, formatDateTime } from "@/lib/utils";
import { actionErrorMessage } from "@/lib/action-error";

type CustomRoleOption = { id: string; name: string; active: boolean };
const assignment = (value: string) => ROLES.includes(value as UserRole) ? { role: value as UserRole, roleDefinitionId: null } : { role: "CUSTOM" as const, roleDefinitionId: value };
const ROLES: UserRole[] = ["PRINCIPAL_LAWYER", "INDEPENDENT_LAWYER", "LAWYER", "ASSISTANT", "FINANCE"];

const createSchema = z.object({
  name: z.string().min(1).max(40),
  email: z.string().email(),
  password: z.string().min(8).max(128),
  role: z.string().min(1, "请选择角色"),
  phone: z.string().max(30).optional()
});
type CreateValues = z.infer<typeof createSchema>;

import type { HandoverCounts } from "@/server/reminders/offboarding";

type UserRow = {
  counts?: HandoverCounts;
  teamMemberships?: { team: { name: string } }[];
  id: string;
  name: string;
  email: string;
  role: UserRole;
  systemRole: SystemRole;
  managerAuthorized?: boolean;
  /** 行政职务头衔（选填，存于 SystemSetting，不区分权限） */
  adminTitle?: string;
  /** 利益冲突放行复核资格（系统超级管理员默认具备，其余由系统管理员指定） */
  conflictReviewer?: boolean;
  roleDefinitionId?: string | null;
  roleName?: string;
  roleActive?: boolean;
  phone: string | null;
  active: boolean;
  openResponsibilityCount?: number;
  lastLoginAt: Date | null;
  lockedUntil?: Date | null;
  failedLoginAttempts?: number;
  totpEnabled?: boolean;
  totpEnforced?: boolean;
  createdAt: Date;
  updatedAt: Date;
  approvalMemberships: { group: { id: string; name: string } }[];
  _count: { ownedMatters: number; memberships: number };
};

function needsReview(u: UserRow) {
  return (!u.active || u.roleActive === false) && Boolean(u.openResponsibilityCount);
}

function handoverText(u: UserRow) {
  const c = u.counts;
  if (!c || !u.openResponsibilityCount) return "暂无登记的待交接责任";
  return [c.matters && `未归档主办 ${c.matters}`, c.intakes && `在办收案 ${c.intakes}`,
    c.work && `未结责任事项 ${c.work}`, c.approvals && `当前待审 ${c.approvals}`,
    c.teams && `负责团队 ${c.teams}`].filter(Boolean).join(" · ");
}

function teamNames(u: UserRow) {
  return u.teamMemberships?.map(m => m.team.name).join("、") || "未分配团队";
}

export function UsersView({
  users,
  currentUserId,
  customRoles = [],
  builtinNames = {}
}: {
  users: UserRow[];
  currentUserId: string;
  customRoles?: CustomRoleOption[];
  builtinNames?: Record<string, string>;
}) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [editingId, setEditingId] = useState<string | null>(null);
  const editing = users.find(user => user.id === editingId) ?? null;
  const [sheetOpen, setSheetOpen] = useState(false);
  const [resetUser, setResetUser] = useState<UserRow | null>(null);
  const [adminDutyUser, setAdminDutyUser] = useState<UserRow | null>(null);

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="用户与岗位"
        sub={<>共 <b>{users.length}</b> 个账号 · 岗位决定功能范围，审批资格在「审批权限」单独分配</>}
        actions={<Button onClick={() => setSheetOpen(true)} size="sm"><Plus />新增用户</Button>}
      />

      <div className="flex flex-wrap items-center gap-3">
        <Input aria-label="搜索账号" className="max-w-sm bg-card" placeholder="按姓名、邮箱、岗位、团队或权限组搜索" value={query} onChange={e => setQuery(e.target.value)} />
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger aria-label="账号状态" className="w-44 bg-card">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部状态</SelectItem>
            <SelectItem value="active">已启用</SelectItem>
            <SelectItem value="inactive">已停用</SelectItem>
            <SelectItem value="new">启用未登录</SelectItem>
            <SelectItem value="review">停用待交接（{users.filter(needsReview).length}）</SelectItem>
          </SelectContent>
        </Select>
        <a className="shrink-0 self-center text-sm text-primary hover:underline" href="/admin/teams">管理团队</a>
        <a className="shrink-0 self-center text-sm text-primary hover:underline" href="/admin/roles">管理角色</a>
        <a className="shrink-0 self-center text-sm text-primary hover:underline" href="/admin/approval-permissions">管理审批权限</a>
      </div>
      <p className="text-xs text-muted-foreground md:hidden">左右滑动表格查看状态和操作</p>
      <div className="overflow-x-auto card">
        <table data-stack="" className="w-full text-sm">
          <thead className="border-b border-border bg-popover">
            <tr className="text-left text-xs uppercase tracking-wider text-muted-foreground">
              <th className="px-5 py-3 font-medium">姓名 / 邮箱</th>
              <th className="px-5 py-3 font-medium">角色</th>
              <th className="px-5 py-3 font-medium">系统管理</th>
              <th className="px-5 py-3 font-medium">案件</th>
              <th className="px-5 py-3 font-medium">最近登录</th>
              <th className="px-5 py-3 font-medium">状态</th>
              <th className="px-5 py-3 font-medium">登录安全</th>
              <th className="px-5 py-3 font-medium">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {users.filter(u => (status === "review" ? needsReview(u)
              : status === "new" ? !u.lastLoginAt && u.active && u.roleActive !== false
              : status === "all" || u.active === (status === "active")) && `${teamNames(u)} ${u.name} ${u.email} ${u.roleName ?? userRoleLabel[u.role]} ${u.adminTitle ?? ""} ${u.systemRole === "SUPER_ADMIN" ? "系统超级管理员" : "普通账号"} ${u.approvalMemberships.map(m => m.group.name).join(" ")}`.toLowerCase().includes(query.toLowerCase())).map((u) => (
              <UserRow
                key={u.id}
                user={u}
                customRoles={customRoles} builtinNames={builtinNames}
                isSelf={u.id === currentUserId}
                onResetPassword={() => setResetUser(u)}
                onEdit={() => setEditingId(u.id)}
                onEditAdminDuty={() => setAdminDutyUser(u)}
              />
            ))}
          </tbody>
        </table>
      </div>

      <Dialog open={!!editing} onOpenChange={open => { if (!open) setEditingId(null); }}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-xl">
          <DialogHeader><DialogTitle>编辑账号资料</DialogTitle><DialogDescription>维护基本资料，或核对并更正身份证件及照片。</DialogDescription></DialogHeader>
          {editing && <div className="space-y-5">
            <ProfileBasicsForm key={`${editing.id}-${editing.updatedAt}`} adminTargetId={editing.id} isSelf={editing.id === currentUserId}
              profile={{ name: editing.name, email: editing.email, phone: editing.phone, updatedAt: new Date(editing.updatedAt).toISOString() }} onSaved={() => setEditingId(null)} />
            <IdentityForm key={`${editing.id}-${editing.updatedAt}`} adminTargetId={editing.id} />
          </div>}
        </DialogContent>
      </Dialog>
      <CreateUserSheet customRoles={customRoles} builtinNames={builtinNames} open={sheetOpen} onOpenChange={setSheetOpen} />
      <ResetPasswordDialog
        user={resetUser}
        onClose={() => setResetUser(null)}
      />
      <AdminDutyDialog
        key={adminDutyUser ? `${adminDutyUser.id}-${adminDutyUser.managerAuthorized}-${adminDutyUser.adminTitle ?? ""}` : "closed"}
        user={adminDutyUser}
        onClose={() => setAdminDutyUser(null)}
      />
    </div>
  );
}

function UserRow({
  user,
  customRoles,
  builtinNames,
  isSelf,
  onResetPassword,
  onEdit,
  onEditAdminDuty
}: {
  user: UserRow;
  customRoles: CustomRoleOption[];
  builtinNames: Record<string, string>;
  isSelf: boolean;
  onResetPassword: () => void;
  onEdit: () => void;
  onEditAdminDuty: () => void;
}) {
  const [isPending, startTransition] = useTransition();

  async function handleRoleChange(value: string) {
    if (value === (user.roleDefinitionId ?? user.role)) return;
    const target = customRoles.find(r => r.id === value)?.name ?? builtinNames[value] ?? userRoleLabel[value as UserRole];
    if (!(await confirmDialog({ title: `调整 ${user.name} 的岗位？`, description: `将从「${user.roleName ?? userRoleLabel[user.role]}」改为「${target}」，该账号需重新登录。${handoverText(user)}。请核对新岗位是否能继续办理。`, confirmText: "调整" }))) return;
    startTransition(async () => {
      try {
        await updateUserRole({ id: user.id, ...assignment(value), expectedRole: user.role, expectedRoleDefinitionId: user.roleDefinitionId ?? null });
        toast.success("角色已更新");
      } catch (err) {
        toast.error("更新失败", { description: actionErrorMessage(err) });
      }
    });
  }

  // v1.x P0-3: 解除登录锁定
  async function handleUnlock() {
    if (!(await confirmDialog({ title: `解除 ${user.name} 的登录锁定？`, confirmText: "解除锁定" }))) return;
    startTransition(async () => {
      try {
        await unlockUserLogin({ id: user.id });
        toast.success("已解除锁定");
      } catch (err) {
        toast.error("操作失败", { description: actionErrorMessage(err) });
      }
    });
  }

  async function handleToggleActive() {
    if (
      !(await confirmDialog(user.active ? { title: `禁用 ${user.name}？`, description: `${handoverText(user)}。禁用后现有会话失效，案件、审批和团队负责人不会自动改派。请另行安排交接。`, confirmText: "禁用", danger: true } : { title: `重新激活 ${user.name}？`, description: `${teamNames(user)}。原岗位、团队关系、单案授权和审批配置仍保留，请先核对${user.systemRole === "SUPER_ADMIN" ? "系统管理资格、" : ""}${user.managerAuthorized ? "行政职务、" : ""}权限范围和双步验证。`, confirmText: "激活" }))
    )
      return;
    startTransition(async () => {
      try {
        const res = await setUserActive({ id: user.id, active: !user.active, expectedUpdatedAt: user.updatedAt });
        toast.success(res.active ? "已激活" : "已禁用");
      } catch (err) {
        toast.error("操作失败", { description: actionErrorMessage(err) });
      }
    });
  }

  async function handleSystemRoleChange() {
    const next: SystemRole = user.systemRole === "SUPER_ADMIN" ? "NONE" : "SUPER_ADMIN";
    const action = next === "SUPER_ADMIN" ? "授予系统超级管理员资格" : "撤销系统超级管理员资格";
    if (!(await confirmDialog({ title: `${action}：${user.name}？`, description: "该账号的现有会话将失效。", confirmText: "确认", danger: next !== "SUPER_ADMIN" }))) return;
    startTransition(async () => {
      try {
        await updateUserSystemRole({ id: user.id, systemRole: next, expectedSystemRole: user.systemRole });
        toast.success(next === "SUPER_ADMIN" ? "已授予系统管理资格" : "已撤销系统管理资格");
      } catch (err) {
        toast.error("操作失败", { description: actionErrorMessage(err) });
      }
    });
  }

  // 利益冲突放行复核人（2026-12-24）：按人指定，即时生效；承办人本人不能签核自己经办的收案 / 案件
  async function handleConflictReviewerChange() {
    const next = !user.conflictReviewer;
    const action = next ? "指定为冲突放行复核人" : "取消冲突放行复核人";
    if (!(await confirmDialog({
      title: `${action}：${user.name}？`,
      description: next
        ? "该账号可处理全所收案与案件的利益冲突放行（书面豁免、非同一主体认定），并能看到待复核队列中的主体证件信息。承办人本人不能签核自己经办的收案或案件。指定即时生效并记录审计。"
        : "取消后该账号即时失去冲突放行复核资格；其已签核的记录随之失效，须由其他复核人重新处理。",
      confirmText: "确认",
      danger: !next
    }))) return;
    startTransition(async () => {
      try {
        await setUserConflictReviewer({ id: user.id, designated: next });
        toast.success(next ? "已指定为冲突放行复核人" : "已取消冲突放行复核人");
      } catch (err) {
        toast.error("操作失败", { description: actionErrorMessage(err) });
      }
    });
  }

  // v1.x P1 收尾 c: 管理员强制账号开启双步验证（TOTP）
  async function handleToggleTotpEnforce() {
    const next = !user.totpEnforced;
    if (isSelf && next && !user.totpEnabled) {
      toast.warning("你自己尚未绑定动态码：强制后将无法登录，请先在「个人设置 → 登录安全」完成绑定");
      return;
    }
    const warning = next
      ? user.totpEnabled
        ? `要求 ${user.name} 登录时使用双步验证？该账号已绑定动态码，每次登录都须验证。`
        : `要求 ${user.name} 开启双步验证？该账号尚未绑定动态码，完成绑定前将无法登录（需线下协助绑定）。`
      : `解除 ${user.name} 的双步验证强制要求？已绑定的动态码不受影响。`;
    if (!(await confirmDialog({ title: next ? "要求双步验证" : "解除双步验证强制", description: warning, confirmText: "确认" }))) return;
    startTransition(async () => {
      try {
        const res = await forceEnforceTotp({ id: user.id, enabled: next });
        toast.success(res.enforced ? "已要求开启双步验证" : "已解除强制要求");
      } catch (err) {
        toast.error("操作失败", { description: actionErrorMessage(err) });
      }
    });
  }

  const activeQualifications: { key: string; label: string; highlight?: boolean }[] = [];
  if (user.systemRole === "SUPER_ADMIN") {
    activeQualifications.push({ key: "super", label: "系统超级管理员" });
  }
  if (user.managerAuthorized) {
    activeQualifications.push({
      key: "duty",
      label: user.adminTitle ? `行政职务 · ${user.adminTitle}` : "行政职务",
      highlight: true
    });
  }
  if (user.conflictReviewer && user.systemRole !== "SUPER_ADMIN") {
    activeQualifications.push({
      key: "conflict",
      label: "冲突放行复核人",
      highlight: true
    });
  }

  return (
    <tr className={user.active ? "" : "opacity-60"}>
      <td data-label="姓名 / 邮箱" className="px-4 py-2.5">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="shrink-0 whitespace-nowrap font-medium">{user.name}</span>
          <span className="font-mono text-xs text-muted-foreground">{user.email}</span>
        </div>
        <div className="mt-1 text-xs text-muted-foreground">{teamNames(user)} · <a className="text-primary hover:underline" href={`/admin/audit?targetUserId=${user.id}`}>账号记录</a></div>
        {Boolean(user.openResponsibilityCount) && <div className="mt-1 text-xs text-muted-foreground">{handoverText(user)}</div>}
        {user.lockedUntil && new Date(user.lockedUntil) > new Date() && (
          <div className="mt-0.5 text-xs text-[var(--amber)]">登录锁定至 {formatDateTime(new Date(user.lockedUntil))}</div>
        )}
        {user.approvalMemberships.length > 0 && (
          <div className="mt-0.5 text-xs text-muted-foreground">
            权限组：{user.approvalMemberships.map(m => m.group.name).join("、")}
          </div>
        )}
      </td>
      <td data-label="角色" className="px-4 py-2.5">
        {isSelf ? (
          <Badge variant="secondary" className="text-[10px]">
            {user.roleName ?? userRoleLabel[user.role]}（自己）
          </Badge>
        ) : (
          <Select
            value={user.roleDefinitionId ?? user.role}
            onValueChange={(v) => handleRoleChange(v)}
            disabled={isPending}
          >
            <SelectTrigger className="h-8 w-32 bg-card text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ROLES.map((r) => (
                <SelectItem key={r} value={r}>
                  {builtinNames[r] ?? userRoleLabel[r]}
                </SelectItem>
              ))}
              {customRoles.filter(r => r.active || r.id === user.roleDefinitionId).map(r => <SelectItem key={r.id} value={r.id} disabled={!r.active}>{r.name}{!r.active ? "（已停用）" : ""}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
      </td>
      <td data-label="系统管理" className="px-4 py-2.5">
        {activeQualifications.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1">
            {activeQualifications.map((q) => (
              <Badge
                key={q.key}
                variant="secondary"
                className={`text-[10px] ${q.highlight ? "text-[#1A7F45]" : ""}`}
              >
                {q.label}
              </Badge>
            ))}
          </div>
        ) : (
          <span className="text-xs text-muted-foreground">—</span>
        )}
      </td>
      <td data-label="案件" className="whitespace-nowrap px-4 py-2.5 font-mono text-xs tabular text-muted-foreground">
        主办 {user._count.ownedMatters} · 参与 {user._count.memberships}
      </td>
      <td data-label="最近登录" className="whitespace-nowrap px-4 py-2.5 font-mono text-xs text-muted-foreground tabular">
        {user.lastLoginAt
          ? formatDate(new Date(user.lastLoginAt))
          : "从未登录"}
      </td>
      <td data-label="状态" className="whitespace-nowrap px-4 py-2.5">
        <Badge
          variant={user.active ? "secondary" : "outline"}
          className="text-[10px]"
        >
          {user.active ? "已激活" : "已禁用"}
        </Badge>
        {user.roleActive === false && <p className="text-xs text-destructive">岗位停用</p>}
        {needsReview(user) && <p className="mt-1 text-xs text-amber-700">{user.openResponsibilityCount} 项责任待交接</p>}
      </td>
      <td data-label="登录安全" className="whitespace-nowrap px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-1">
          <Badge
            variant={user.totpEnabled ? "secondary" : "outline"}
            className={`text-[10px] ${user.totpEnabled ? "text-[#1A7F45]" : "text-muted-foreground"}`}
          >
            <Smartphone className="mr-1 h-3 w-3" />
            {user.totpEnabled ? "双步已绑定" : "未开启"}
          </Badge>
          {user.totpEnforced && (
            <span className="rounded-full border border-[#96650B]/35 bg-[#96650B]/10 px-1.5 py-px text-[10px] text-[#7A5205]">
              强制
            </span>
          )}
        </div>
      </td>
      <td data-label="操作" className="whitespace-nowrap px-4 py-2.5">
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="sm" onClick={onEdit} className="h-7 px-2 text-xs">资料</Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={onResetPassword}
            disabled={isPending}
            className="h-7 gap-1 px-2 text-xs"
          >
            <KeyRound className="h-3.5 w-3.5" />
            改密码
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                disabled={isPending}
                aria-label={`更多操作：${user.name}`}
                className="h-7 gap-1 px-2 text-xs"
              >
                <MoreHorizontal className="h-3.5 w-3.5" />
                更多
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuItem onSelect={onEditAdminDuty}>
                {user.managerAuthorized ? "行政职务" : "授行政职务"}
              </DropdownMenuItem>
              {user.systemRole !== "SUPER_ADMIN" && (
                <DropdownMenuItem onSelect={() => void handleConflictReviewerChange()}>
                  {user.conflictReviewer ? "取消冲突复核人" : "设为冲突复核人"}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => void handleToggleTotpEnforce()}>
                <Smartphone className="h-3.5 w-3.5" />
                {user.totpEnforced ? "解除强制" : "强制双步"}
              </DropdownMenuItem>
              {!isSelf && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => void handleSystemRoleChange()}>
                    {user.systemRole === "SUPER_ADMIN" ? <ShieldOff className="h-3.5 w-3.5" /> : <ShieldCheck className="h-3.5 w-3.5" />}
                    {user.systemRole === "SUPER_ADMIN" ? "撤销管理" : "授予管理"}
                  </DropdownMenuItem>
                  {user.lockedUntil && new Date(user.lockedUntil) > new Date() && (
                    <DropdownMenuItem onSelect={() => void handleUnlock()} className="text-[var(--amber)]">
                      <LockOpen className="h-3.5 w-3.5" />
                      解锁
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem
                    onSelect={() => void handleToggleActive()}
                    className={user.active ? "text-destructive focus:text-destructive" : "text-[#1A7F45]"}
                  >
                    {user.active ? <><CircleOff className="h-3.5 w-3.5" />禁用</> : <><CircleDot className="h-3.5 w-3.5" />激活</>}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </td>
    </tr>
  );
}

function CreateUserSheet({
  customRoles,
  builtinNames,
  open,
  onOpenChange
}: {
  customRoles: CustomRoleOption[];
  builtinNames: Record<string, string>;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const [isPending, startTransition] = useTransition();
  const [identity, setIdentity] = useState<IdentityDocumentDraft>({
    documentType: "PRC_RESIDENT_ID",
    documentName: "",
    documentNumber: "",
    primaryFile: null,
    secondaryFile: null
  });
  const [identityErrors, setIdentityErrors] = useState<Partial<Record<"documentType" | "documentName" | "documentNumber" | "primaryFile", string>>>({});
  const {
    register,
    control,
    handleSubmit,
    setValue,
    reset,
    formState: { errors }
  } = useForm<CreateValues>({
    resolver: zodResolver(createSchema),
    defaultValues: {
      name: "",
      email: "",
      password: "",
      role: "LAWYER",
      phone: ""
    }
  });
  const role = useWatch({ control, name: "role" });

  function onSubmit(values: CreateValues) {
    const parsedIdentity = identityDocumentInputSchema.safeParse({
      identityDocumentType: identity.documentType,
      identityDocumentName: identity.documentName,
      identityDocumentNumber: identity.documentNumber
    });
    const nextErrors: typeof identityErrors = {};
    if (!parsedIdentity.success) {
      for (const issue of parsedIdentity.error.issues) {
        if (issue.path[0] === "identityDocumentName") nextErrors.documentName = issue.message;
        if (issue.path[0] === "identityDocumentNumber") nextErrors.documentNumber = issue.message;
        if (issue.path[0] === "identityDocumentType") nextErrors.documentType = issue.message;
      }
    }
    setIdentityErrors(nextErrors);
    if (!parsedIdentity.success) return;
    startTransition(async () => {
      try {
        const roleAssignment = assignment(values.role);
        const formData = new FormData();
        formData.set("name", values.name);
        formData.set("email", values.email);
        formData.set("password", values.password);
        formData.set("phone", values.phone ?? "");
        formData.set("role", roleAssignment.role);
        if (roleAssignment.roleDefinitionId) formData.set("roleDefinitionId", roleAssignment.roleDefinitionId);
        formData.set("identityDocumentType", parsedIdentity.data.identityDocumentType);
        formData.set("identityDocumentName", parsedIdentity.data.identityDocumentName ?? "");
        formData.set("identityDocumentNumber", parsedIdentity.data.identityDocumentNumber);
        if (identity.primaryFile) formData.set("identityImagePrimary", identity.primaryFile);
        if (identity.secondaryFile) formData.set("identityImageSecondary", identity.secondaryFile);
        await createUser(formData);
        toast.success("用户已创建", { description: "请按需分配团队、配置审批资格，并提醒本人首次登录后修改密码、绑定双步验证。" });
        reset();
        setIdentity({ documentType: "PRC_RESIDENT_ID", documentName: "", documentNumber: "", primaryFile: null, secondaryFile: null });
        setIdentityErrors({});
        onOpenChange(false);
      } catch (err) {
        toast.error("创建失败", { description: actionErrorMessage(err) });
      }
    });
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full max-w-2xl flex-col gap-0 p-0">
        <SheetHeader className="border-b border-border bg-background px-6 py-4">
          <SheetTitle>新增用户</SheetTitle>
          <SheetDescription className="text-xs">
            登记基本资料和身份证件（类型与号码必填，照片可选、可稍后在「资料 → 身份证件」补充）；初始密码可让用户登录后自行修改
          </SheetDescription>
        </SheetHeader>

        <form onSubmit={handleSubmit(onSubmit)} className="flex flex-1 flex-col">
          <div className="flex-1 space-y-3 overflow-y-auto px-6 py-5">
            <SheetField label="姓名" required error={errors.name?.message}>
              <Input {...register("name")} />
            </SheetField>
            <SheetField label="邮箱" required error={errors.email?.message}>
              <Input type="email" className="font-mono" {...register("email")} />
            </SheetField>
            <SheetField label="初始密码（至少 8 位）" required error={errors.password?.message}>
              <Input type="password" className="font-mono" {...register("password")} />
            </SheetField>
            <SheetField label="角色" required>
              <Select
                value={role}
                onValueChange={(v) =>
                  setValue("role", v as CreateValues["role"], { shouldDirty: true })
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ROLES.map((r) => (
                    <SelectItem key={r} value={r}>
                      {builtinNames[r] ?? userRoleLabel[r]}
                    </SelectItem>
                  ))}
                  {customRoles.filter(r => r.active).map(r => <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </SheetField>
            <SheetField label="电话">
              <Input className="font-mono" {...register("phone")} />
            </SheetField>
            {Object.keys(identityErrors).length > 0 && <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">请补全并核对身份证件信息。</div>}
            <IdentityDocumentFields
              value={identity}
              disabled={isPending}
              errors={identityErrors}
              onChange={next => { setIdentity(next); setIdentityErrors({}); }}
              onRecognizedName={name => setValue("name", name, { shouldDirty: true, shouldValidate: true })}
            />
          </div>

          <SheetFooter className="border-t border-border bg-background px-6 py-4">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isPending}
            >
              取消
            </Button>
            <Button type="submit" disabled={isPending} className="gap-1.5">
              {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              创建
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}

function ResetPasswordDialog({
  user,
  onClose
}: {
  user: UserRow | null;
  onClose: () => void;
}) {
  const [isPending, startTransition] = useTransition();
  const [pwd, setPwd] = useState("");

  function handleReset() {
    if (!user) return;
    if (pwd.length < 8) {
      toast.warning("密码至少 8 位");
      return;
    }
    startTransition(async () => {
      try {
        await resetUserPassword({ id: user.id, newPassword: pwd });
        toast.success(`已重置 ${user.name} 的密码`);
        setPwd("");
        onClose();
      } catch (err) {
        toast.error("失败", { description: actionErrorMessage(err) });
      }
    });
  }

  return (
    <Dialog open={!!user} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>重置 {user?.name} 的密码</DialogTitle>
          <DialogDescription>
            管理员重置后，用户使用新密码登录。建议线下告知用户。
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label className="text-xs">新密码（至少 8 位）</Label>
          <Input
            type="password"
            className="font-mono"
            value={pwd}
            onChange={(e) => setPwd(e.target.value)}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={isPending}>
            取消
          </Button>
          <Button onClick={handleReset} disabled={isPending}>
            {isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
            重置
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AdminDutyDialog({
  user,
  onClose
}: {
  user: UserRow | null;
  onClose: () => void;
}) {
  const [isPending, startTransition] = useTransition();
  const [enabled, setEnabled] = useState(user?.managerAuthorized === true);
  const [title, setTitle] = useState(user?.adminTitle ?? "");

  function handleSave() {
    if (!user) return;
    startTransition(async () => {
      try {
        await setUserManagerAuthorized({
          id: user.id,
          managerAuthorized: enabled,
          expectedManagerAuthorized: user.managerAuthorized === true,
          adminTitle: enabled ? title : ""
        });
        toast.success(enabled ? "已更新行政职务" : "已撤销行政职务");
        onClose();
      } catch (err) {
        toast.error("保存失败", { description: actionErrorMessage(err) });
      }
    });
  }

  return (
    <Dialog open={!!user} onOpenChange={(o) => !o && !isPending && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>行政职务设置：{user?.name}</DialogTitle>
          <DialogDescription>
            合伙人岗位不再自带管理权。授予行政职务后可管理全所收案、客户与财务，进入报表、公告、公共资料、联系人审核及后台保留项；案件详情仍按经办、团队与单案授权查看。头衔仅作展示，不区分权限。
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="flex items-center gap-2 text-sm">
            <Checkbox id="admin-duty-enabled" checked={enabled} onCheckedChange={(v) => setEnabled(v === true)} />
            <label htmlFor="admin-duty-enabled" className="cursor-pointer">授予行政职务（所务管理权）</label>
          </div>
          {enabled && (
            <div className="space-y-1.5">
              <Label className="text-xs">职务头衔（选填）</Label>
              <Input
                maxLength={40}
                placeholder="如：律所主任、管委会主任、管委会成员"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={isPending}>
            取消
          </Button>
          <Button onClick={handleSave} disabled={isPending}>
            {isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SheetField({
  label,
  required,
  error,
  children
}: {
  label: string;
  required?: boolean;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label className="flex items-center gap-1 text-xs">
        {label}
        {required && <span className="text-destructive">*</span>}
      </Label>
      {children}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
