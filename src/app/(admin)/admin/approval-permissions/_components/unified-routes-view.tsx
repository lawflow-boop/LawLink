"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ApprovalAction, ApprovalSignMode, MatterCategory, SealType } from "@prisma/client";
import { AlertTriangle, ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { ACTION_LABELS } from "@/lib/approvals/rules";
import {
  ALL_APPROVAL_ACTIONS,
  SEAL_TYPE_LABELS,
  SIGN_MODE_LABELS
} from "@/lib/approvals/unified-types";
import { matterCategoryLabel } from "@/lib/enums";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { confirmDialog } from "@/components/patterns/confirm-dialog";
import { actionErrorMessage } from "@/lib/action-error";
import {
  deleteApprovalRoute,
  getUnifiedApprovalAdminData,
  reorderApprovalRoutes,
  saveApprovalRoute,
  saveFirmDirector,
  saveSealDocType,
  saveUnifiedApprovalToggles,
  type ApprovalRouteInput,
  type SealDocTypeInput
} from "@/server/approvals/route-actions";
import { saveApprovalSettings } from "@/server/approval-permissions/actions";

type AdminData = Awaited<ReturnType<typeof getUnifiedApprovalAdminData>>;

function blankRoute(action: ApprovalAction, isDefault = false): ApprovalRouteInput {
  return {
    action,
    name: isDefault ? `${ACTION_LABELS[action]}默认规则` : "",
    priority: isDefault ? 9999 : 50,
    isDefault,
    sealTypes: [],
    sealDocTypeIds: [],
    matterCategories: [],
    isTeamAffair: null,
    signMode: "OR",
    approverUserIds: [],
    useDirectorDefault: false,
    active: true
  };
}

export function UnifiedRoutesView({ data }: { data: AdminData }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [activeAction, setActiveAction] = useState<ApprovalAction>("SEAL_APPROVE");
  const [directorId, setDirectorId] = useState<string>(data.director.configuredUserId ?? "");
  const [allowSelf, setAllowSelf] = useState(data.settings.allowSelfApproval);
  const [toggles, setToggles] = useState(data.toggles);
  const [editingRoute, setEditingRoute] = useState<ApprovalRouteInput | null>(null);
  const [editingDocType, setEditingDocType] = useState<SealDocTypeInput | null>(null);

  const userMap = new Map(data.users.map((u) => [u.id, u]));
  const docTypeMap = new Map(data.sealDocTypes.map((d) => [d.id, d]));

  function run(fn: () => Promise<unknown>, onSuccess?: () => void) {
    start(async () => {
      try {
        await fn();
        onSuccess?.();
        router.refresh();
        toast.success("已保存");
      } catch (e) {
        toast.error(e instanceof Error ? actionErrorMessage(e) : "操作失败");
      }
    });
  }

  const actionRoutes = data.routes.filter((r) => r.action === activeAction);
  const conditionalRoutes = actionRoutes.filter((r) => !r.isDefault);
  const defaultRoute = actionRoutes.find((r) => r.isDefault) ?? null;

  function moveRoute(index: number, delta: -1 | 1) {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= conditionalRoutes.length) return;
    const copy = [...conditionalRoutes];
    const [item] = copy.splice(index, 1);
    copy.splice(nextIdx, 0, item);
    run(() => reorderApprovalRoutes(activeAction, copy.map((r) => r.id)));
  }

  function moveApprover(index: number, delta: -1 | 1) {
    if (!editingRoute) return;
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= editingRoute.approverUserIds.length) return;
    const copy = [...editingRoute.approverUserIds];
    const [uid] = copy.splice(index, 1);
    copy.splice(nextIdx, 0, uid);
    setEditingRoute({ ...editingRoute, approverUserIds: copy });
  }

  async function removeRoute(id: string, name: string) {
    const ok = await confirmDialog({
      title: `删除或停用路由「${name}」`,
      description: "若该路由已被历史审批引用将自动停用保留审计，未被引用则直接删除。",
      confirmText: "确认"
    });
    if (!ok) return;
    run(() => deleteApprovalRoute(id));
  }

  const isSealEditing = editingRoute?.action === "SEAL_APPROVE" || editingRoute?.action === "SEAL_STAMP";

  return (
    <div className="space-y-6">
      {data.warnings.length > 0 && (
        <section className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-4 space-y-1.5">
          <div className="flex items-center gap-2 text-sm font-medium text-amber-800">
            <AlertTriangle className="h-4 w-4" />
            <span>审批配置巡检提醒（{data.warnings.length} 项）</span>
          </div>
          <ul className="list-disc space-y-1 pl-5 text-xs text-amber-900/90">
            {data.warnings.map((w, i) => (
              <li key={i} className={w.level === "error" ? "font-medium text-destructive" : ""}>
                {w.message}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* 律所主任 + 事项级回退开关 */}
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-xl border bg-card p-5 space-y-3">
          <h3 className="font-semibold">律所主任（主任章默认审批人）</h3>
          <p className="text-xs text-muted-foreground">
            主任章默认路由将优先解析到此人；未指定时自动由系统管理员（SUPER_ADMIN）审批，多名系统管理员按或签处理。路由表中仍可随时指定他人改派。
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={directorId || "__NONE__"}
              onValueChange={(v) => setDirectorId(v === "__NONE__" ? "" : v)}
            >
              <SelectTrigger aria-label="律所主任" className="max-w-xs bg-card">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__NONE__">未指定（默认取系统管理员）</SelectItem>
                {data.users.filter((u) => u.available || u.id === directorId).map((u) => (
                  <SelectItem key={u.id} value={u.id} disabled={!u.available}>
                    {u.name}{!u.available && "（不可用）"}{u.systemRole === "SUPER_ADMIN" ? "（系统管理员）" : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button size="sm" disabled={pending} onClick={() => run(() => saveFirmDirector(directorId || null))}>
              保存主任设置
            </Button>
          </div>
          <div className="border-t pt-3 space-y-2">
            <div className="flex items-center gap-2 text-xs">
              <Checkbox id="unified-allow-self" checked={allowSelf} onCheckedChange={(v) => setAllowSelf(v === true)} />
              <label htmlFor="unified-allow-self" className="cursor-pointer">
                允许审批本人申请（全所唯一自审开关；报销硬性禁止自审，不受此开关影响）
              </label>
            </div>
            <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => saveApprovalSettings({ allowSelfApproval: allowSelf }))}>
              保存自审开关
            </Button>
          </div>
        </section>

        <section className="rounded-xl border bg-card p-5 space-y-3">
          <h3 className="font-semibold">事项级统一审批开关（紧急回退用）</h3>
          <p className="text-xs text-muted-foreground">
            7 类事项默认全开走统一审批路由；仅当单类事项出现异常时可关闭对应开关，临时回退至下方旧权限组逻辑。
          </p>
          <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
            {ALL_APPROVAL_ACTIONS.map((act) => (
              <div key={act} className="flex items-center gap-1.5">
                <Checkbox
                  id={`unified-toggle-${act}`}
                  checked={toggles[act]}
                  onCheckedChange={(v) => setToggles({ ...toggles, [act]: v === true })}
                />
                <label htmlFor={`unified-toggle-${act}`} className="cursor-pointer">
                  {ACTION_LABELS[act]}
                </label>
              </div>
            ))}
          </div>
          <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => saveUnifiedApprovalToggles(toggles))}>
            保存事项开关
          </Button>
        </section>
      </div>

      {/* 优先级路由表 */}
      <section className="rounded-xl border bg-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-semibold">统一审批路由表</h3>
            <p className="text-xs text-muted-foreground">
              同一事项按优先级从上到下匹配，第一条命中生效，均不命中走默认规则；属于团队事务时自动前置团队负责人（有案取案件团队，无案取申请人团队，本人即负责人自动跳过）。
            </p>
          </div>
          <div className="flex gap-2">
            {!defaultRoute && (
              <Button size="sm" variant="outline" onClick={() => setEditingRoute(blankRoute(activeAction, true))}>
                <Plus className="mr-1 h-3.5 w-3.5" />配置默认规则
              </Button>
            )}
            <Button size="sm" onClick={() => setEditingRoute(blankRoute(activeAction, false))}>
              <Plus className="mr-1 h-3.5 w-3.5" />新增条件路由
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5 border-b pb-3">
          {ALL_APPROVAL_ACTIONS.map((act) => {
            const count = data.routes.filter((r) => r.active && r.action === act).length;
            return (
              <button
                key={act}
                type="button"
                onClick={() => setActiveAction(act)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  activeAction === act
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted/50 text-muted-foreground hover:bg-muted"
                }`}
              >
                {ACTION_LABELS[act]}（{count}）
              </button>
            );
          })}
        </div>

        <div className="space-y-2">
          {conditionalRoutes.map((r, idx) => (
            <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-sm">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">#{idx + 1}</span>
                  <span className="font-medium">{r.name}</span>
                  {!r.active && <span className="text-xs text-muted-foreground">· 已停用</span>}
                  <span className="rounded bg-primary/10 px-1.5 py-0.5 text-xs text-primary">
                    {r.useDirectorDefault ? "律所主任默认" : SIGN_MODE_LABELS[r.signMode]}
                  </span>
                </div>
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  {r.sealTypes.length > 0 && <span>章种：{r.sealTypes.map((t) => SEAL_TYPE_LABELS[t]).join("、")}</span>}
                  {r.sealDocTypeIds.length > 0 && <span>文书类型：{r.sealDocTypeIds.map((id) => docTypeMap.get(id)?.name ?? id).join("、")}</span>}
                  {r.matterCategories.length > 0 && <span>案件类型：{r.matterCategories.map((c) => matterCategoryLabel[c]).join("、")}</span>}
                  {r.isTeamAffair !== null && <span>团队事务：{r.isTeamAffair ? "仅团队事务" : "仅非团队事务"}</span>}
                  {!r.sealTypes.length && !r.sealDocTypeIds.length && !r.matterCategories.length && r.isTeamAffair === null && <span>条件：不限</span>}
                </div>
                <div className="text-xs">
                  所级审批人：
                  {r.useDirectorDefault
                    ? "律所主任（未指定时取系统管理员）"
                    : r.approverUserIds
                        .map((id) => userMap.get(id)?.name ?? "未知")
                        .join(r.signMode === "SERIAL" ? " → " : "、")}
                </div>
              </div>
              <div className="flex items-center gap-1">
                <Button size="icon" variant="ghost" disabled={pending || idx === 0} aria-label="上移" onClick={() => moveRoute(idx, -1)}>
                  <ArrowUp className="h-3.5 w-3.5" />
                </Button>
                <Button size="icon" variant="ghost" disabled={pending || idx === conditionalRoutes.length - 1} aria-label="下移" onClick={() => moveRoute(idx, 1)}>
                  <ArrowDown className="h-3.5 w-3.5" />
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setEditingRoute({
                      id: r.id,
                      action: r.action,
                      name: r.name,
                      priority: r.priority,
                      isDefault: false,
                      sealTypes: r.sealTypes,
                      sealDocTypeIds: r.sealDocTypeIds,
                      matterCategories: r.matterCategories,
                      isTeamAffair: r.isTeamAffair,
                      signMode: r.signMode,
                      approverUserIds: r.approverUserIds,
                      useDirectorDefault: r.useDirectorDefault,
                      active: r.active
                    })
                  }
                >
                  编辑
                </Button>
                <Button size="icon" variant="ghost" disabled={pending} aria-label="删除" onClick={() => removeRoute(r.id, r.name)}>
                  <Trash2 className="h-3.5 w-3.5 text-destructive" />
                </Button>
              </div>
            </div>
          ))}

          {defaultRoute ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed bg-muted/20 p-3 text-sm">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded bg-primary/15 px-1.5 py-0.5 text-xs font-medium text-primary">默认兜底</span>
                  <span className="font-medium">{defaultRoute.name}</span>
                  <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                    {defaultRoute.useDirectorDefault ? "律所主任默认" : SIGN_MODE_LABELS[defaultRoute.signMode]}
                  </span>
                </div>
                <div className="text-xs">
                  所级审批人：
                  {defaultRoute.useDirectorDefault
                    ? "律所主任（未指定时取系统管理员）"
                    : defaultRoute.approverUserIds
                        .map((id) => userMap.get(id)?.name ?? "未知")
                        .join(defaultRoute.signMode === "SERIAL" ? " → " : "、")}
                </div>
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  setEditingRoute({
                    id: defaultRoute.id,
                    action: defaultRoute.action,
                    name: defaultRoute.name,
                    priority: 9999,
                    isDefault: true,
                    sealTypes: [],
                    sealDocTypeIds: [],
                    matterCategories: [],
                    isTeamAffair: null,
                    signMode: defaultRoute.signMode,
                    approverUserIds: defaultRoute.approverUserIds,
                    useDirectorDefault: defaultRoute.useDirectorDefault,
                    active: defaultRoute.active
                  })
                }
              >
                编辑默认规则
              </Button>
            </div>
          ) : (
            <p className="rounded-lg border border-dashed p-4 text-xs text-muted-foreground">
              {ACTION_LABELS[activeAction]} 尚未设置默认规则，请点击右上角「配置默认规则」。
            </p>
          )}
        </div>
      </section>

      {/* 用章文书类型清单 */}
      <section className="rounded-xl border bg-card p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="font-semibold">用章文书类型清单</h3>
            <p className="text-xs text-muted-foreground">
              律师发起用章时选择文书类型（替代旧用章事项），路由表可按文书类型指派不同审批人。
            </p>
          </div>
          <Button size="sm" variant="outline" onClick={() => setEditingDocType({ name: "", sortOrder: 100, active: true })}>
            <Plus className="mr-1 h-3.5 w-3.5" />新增文书类型
          </Button>
        </div>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {data.sealDocTypes.map((dt) => (
            <div key={dt.id} className="flex items-center justify-between rounded-lg border px-3 py-2 text-sm">
              <span>
                {dt.name}
                {!dt.active && <span className="ml-1 text-xs text-muted-foreground">（停用）</span>}
              </span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setEditingDocType({ id: dt.id, name: dt.name, sortOrder: dt.sortOrder, active: dt.active })}
              >
                编辑
              </Button>
            </div>
          ))}
        </div>
      </section>

      {/* 编辑路由弹窗 */}
      <Dialog open={!!editingRoute} onOpenChange={(o) => { if (!o && !pending) setEditingRoute(null); }}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingRoute?.id ? "编辑审批路由" : "新增审批路由"} · {editingRoute ? ACTION_LABELS[editingRoute.action] : ""}</DialogTitle><DialogDescription className="sr-only">核对适用条件、审批顺序及每一步的审批人。</DialogDescription>
          </DialogHeader>
          {editingRoute && (
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                run(() => saveApprovalRoute(editingRoute), () => setEditingRoute(null));
              }}
            >
              <div className="grid gap-3 sm:grid-cols-2">
                <Label className="block space-y-1.5">
                  <span>规则名称</span>
                  <Input required maxLength={80} value={editingRoute.name} onChange={(e) => setEditingRoute({ ...editingRoute, name: e.target.value })} placeholder="例如：法律意见书用章双审" />
                </Label>
                {!editingRoute.isDefault && (
                  <Label className="block space-y-1.5">
                    <span>优先级（数字越小越先命中）</span>
                    <Input type="number" min={1} max={9998} value={editingRoute.priority} onChange={(e) => setEditingRoute({ ...editingRoute, priority: Number(e.target.value) || 100 })} />
                  </Label>
                )}
              </div>

              {!editingRoute.isDefault && (
                <div className="space-y-3 rounded-lg border p-3.5">
                  <div className="text-xs font-medium text-muted-foreground">匹配条件（全部留空表示不限）</div>
                  {isSealEditing && (
                    <fieldset className="space-y-1.5">
                      <legend className="text-xs font-medium">章种</legend>
                      <div className="flex flex-wrap gap-3 text-xs">
                        {Object.values(SealType).map((st) => (
                          <div key={st} className="flex items-center gap-1.5">
                            <Checkbox
                              id={`route-seal-${st}`}
                              checked={editingRoute.sealTypes.includes(st)}
                              onCheckedChange={(v) =>
                                setEditingRoute({
                                  ...editingRoute,
                                  sealTypes: v === true
                                    ? [...editingRoute.sealTypes, st]
                                    : editingRoute.sealTypes.filter((x) => x !== st)
                                })
                              }
                            />
                            <label htmlFor={`route-seal-${st}`} className="cursor-pointer">{SEAL_TYPE_LABELS[st]}</label>
                          </div>
                        ))}
                      </div>
                    </fieldset>
                  )}

                  {isSealEditing && (
                    <fieldset className="space-y-1.5">
                      <legend className="text-xs font-medium">文书类型</legend>
                      <div className="flex flex-wrap gap-3 text-xs">
                        {data.sealDocTypes.filter((d) => d.active).map((dt) => (
                          <div key={dt.id} className="flex items-center gap-1.5">
                            <Checkbox
                              id={`route-doctype-${dt.id}`}
                              checked={editingRoute.sealDocTypeIds.includes(dt.id)}
                              onCheckedChange={(v) =>
                                setEditingRoute({
                                  ...editingRoute,
                                  sealDocTypeIds: v === true
                                    ? [...editingRoute.sealDocTypeIds, dt.id]
                                    : editingRoute.sealDocTypeIds.filter((x) => x !== dt.id)
                                })
                              }
                            />
                            <label htmlFor={`route-doctype-${dt.id}`} className="cursor-pointer">{dt.name}</label>
                          </div>
                        ))}
                      </div>
                    </fieldset>
                  )}

                  <fieldset className="space-y-1.5">
                    <legend className="text-xs font-medium">案件类型</legend>
                    <div className="flex flex-wrap gap-3 text-xs">
                      {Object.values(MatterCategory).map((cat) => (
                        <div key={cat} className="flex items-center gap-1.5">
                          <Checkbox
                            id={`route-cat-${cat}`}
                            checked={editingRoute.matterCategories.includes(cat)}
                            onCheckedChange={(v) =>
                              setEditingRoute({
                                ...editingRoute,
                                matterCategories: v === true
                                  ? [...editingRoute.matterCategories, cat]
                                  : editingRoute.matterCategories.filter((x) => x !== cat)
                              })
                            }
                          />
                          <label htmlFor={`route-cat-${cat}`} className="cursor-pointer">{matterCategoryLabel[cat]}</label>
                        </div>
                      ))}
                    </div>
                  </fieldset>

                  <div className="space-y-1">
                    <Label htmlFor="route-team-affair" className="text-xs font-medium">是否团队事务</Label>
                    <Select
                      value={editingRoute.isTeamAffair === null ? "ANY" : editingRoute.isTeamAffair ? "TEAM" : "FIRM"}
                      onValueChange={(v) =>
                        setEditingRoute({
                          ...editingRoute,
                          isTeamAffair: v === "ANY" ? null : v === "TEAM"
                        })
                      }
                    >
                      <SelectTrigger id="route-team-affair" className="bg-card">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="ANY">不限</SelectItem>
                        <SelectItem value="TEAM">仅团队事务（有案件/申请人所属团队）</SelectItem>
                        <SelectItem value="FIRM">仅非团队事务（无团队 / 独立律师）</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              )}

              <div className="space-y-3 rounded-lg border p-3.5">
                <div className="flex items-center gap-2 text-sm">
                  <Checkbox
                    id="route-director-default"
                    checked={editingRoute.useDirectorDefault}
                    onCheckedChange={(v) =>
                      setEditingRoute({
                        ...editingRoute,
                        useDirectorDefault: v === true,
                        approverUserIds: v === true ? [] : editingRoute.approverUserIds
                      })
                    }
                  />
                  <label htmlFor="route-director-default" className="cursor-pointer">
                    使用「律所主任」默认路由（未指定主任时自动由系统管理员审批）
                  </label>
                </div>

                {!editingRoute.useDirectorDefault && (
                  <>
                    <div className="space-y-1">
                      <Label htmlFor="route-sign-mode" className="text-xs font-medium">所级签署方式</Label>
                      <Select
                        value={editingRoute.signMode}
                        onValueChange={(v) => setEditingRoute({ ...editingRoute, signMode: v as ApprovalSignMode })}
                      >
                        <SelectTrigger id="route-sign-mode" className="bg-card">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {Object.entries(SIGN_MODE_LABELS).map(([k, label]) => (
                            <SelectItem key={k} value={k}>{label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="space-y-2">
                      <div className="text-xs font-medium">选择所级审批人</div>
                      <div className="flex flex-wrap gap-3 text-xs">
                        {data.users.filter((u) => u.available || editingRoute.approverUserIds.includes(u.id)).map((u) => {
                          const checked = editingRoute.approverUserIds.includes(u.id);
                          return (
                            <div key={u.id} className="flex items-center gap-1.5">
                              <Checkbox
                                id={`route-approver-${u.id}`}
                                checked={checked}
                                onCheckedChange={(v) =>
                                  setEditingRoute({
                                    ...editingRoute,
                                    approverUserIds: v === true
                                      ? [...editingRoute.approverUserIds, u.id]
                                      : editingRoute.approverUserIds.filter((x) => x !== u.id)
                                  })
                                }
                              />
                              <label htmlFor={`route-approver-${u.id}`} className="cursor-pointer">{u.name}{!u.available && "（不可用，请移除）"}</label>
                            </div>
                          );
                        })}
                      </div>

                      {editingRoute.signMode === "SERIAL" && editingRoute.approverUserIds.length > 1 && (
                        <div className="space-y-1 rounded bg-muted/30 p-2.5">
                          <div className="text-xs text-muted-foreground">串行审批顺序（自上而下依次审批）：</div>
                          {editingRoute.approverUserIds.map((uid, idx) => (
                            <div key={uid} className="flex items-center justify-between rounded bg-background px-2.5 py-1 text-xs">
                              <span>第 {idx + 1} 顺位：{userMap.get(uid)?.name ?? uid}</span>
                              <div className="flex gap-1">
                                <Button type="button" size="icon" variant="ghost" className="h-6 w-6" disabled={idx === 0} onClick={() => moveApprover(idx, -1)}>
                                  <ArrowUp className="h-3 w-3" />
                                </Button>
                                <Button type="button" size="icon" variant="ghost" className="h-6 w-6" disabled={idx === editingRoute.approverUserIds.length - 1} onClick={() => moveApprover(idx, 1)}>
                                  <ArrowDown className="h-3 w-3" />
                                </Button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>

              <div className="flex items-center gap-2 text-sm">
                <Checkbox id="route-active" checked={editingRoute.active} onCheckedChange={(v) => setEditingRoute({ ...editingRoute, active: v === true })} />
                <label htmlFor="route-active" className="cursor-pointer">启用此路由规则</label>
              </div>
              <Button type="submit" disabled={pending}>保存路由</Button>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* 编辑文书类型弹窗 */}
      <Dialog open={!!editingDocType} onOpenChange={(o) => { if (!o && !pending) setEditingDocType(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingDocType?.id ? "编辑文书类型" : "新增文书类型"}</DialogTitle><DialogDescription className="sr-only">设置文书类型的名称和适用范围。</DialogDescription>
          </DialogHeader>
          {editingDocType && (
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                run(() => saveSealDocType(editingDocType), () => setEditingDocType(null));
              }}
            >
              <Label className="block space-y-1.5">
                <span>文书类型名称</span>
                <Input required maxLength={60} value={editingDocType.name} onChange={(e) => setEditingDocType({ ...editingDocType, name: e.target.value })} placeholder="例如：法律意见书" />
              </Label>
              <Label className="block space-y-1.5">
                <span>排序值（越小越靠前）</span>
                <Input type="number" min={0} max={9999} value={editingDocType.sortOrder} onChange={(e) => setEditingDocType({ ...editingDocType, sortOrder: Number(e.target.value) || 0 })} />
              </Label>
              <div className="flex items-center gap-2 text-sm">
                <Checkbox id="doctype-active" checked={editingDocType.active} onCheckedChange={(v) => setEditingDocType({ ...editingDocType, active: v === true })} />
                <label htmlFor="doctype-active" className="cursor-pointer">启用此类型</label>
              </div>
              <Button type="submit" disabled={pending}>保存</Button>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
