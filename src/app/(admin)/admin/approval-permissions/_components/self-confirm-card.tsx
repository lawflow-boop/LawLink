"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { MatterCategory, SealType } from "@prisma/client";
import { ShieldCheck } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/patterns/confirm-dialog";
import { saveSelfConfirmListAdmin } from "@/server/approval-permissions/self-confirm-actions";
import { actionErrorMessage } from "@/lib/action-error";
import { matterCategoryLabel } from "@/lib/enums";
import { SEAL_TYPE_LABELS } from "@/lib/approvals/unified-types";
import type { SelfConfirmItem } from "@/lib/approvals/self-confirm";

const labels = { DOCUMENT_APPROVE: "文书送审", SEAL_APPROVE: "用章申请（单章）" };
type Action = keyof typeof labels;
type Scope = { categories: MatterCategory[]; sealTypes: SealType[] };

function scopeOf(item?: SelfConfirmItem): Scope {
  return { categories: (item?.categories ?? []) as MatterCategory[], sealTypes: (item?.sealTypes ?? []) as SealType[] };
}

function describe(action: Action, scope: Scope) {
  const categories = scope.categories.map(c => matterCategoryLabel[c]).join("、") || "所有案类（含未关联案件）";
  if (action === "DOCUMENT_APPROVE") return categories;
  return categories + "，" + (scope.sealTypes.map(t => SEAL_TYPE_LABELS[t]).join("、") || "全部启用的印章（含律所主任章）");
}

function toggled<T>(list: T[], value: T) {
  return list.includes(value) ? list.filter(v => v !== value) : [...list, value];
}

export function SelfConfirmCard({ initialItems }: { initialItems: SelfConfirmItem[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [items, setItems] = useState(initialItems);
  const [editing, setEditing] = useState<Action | null>(null);
  const [draft, setDraft] = useState<Scope>(scopeOf());
  const [error, setError] = useState("");

  function save(action: Action, after: Scope | null) {
    const current = items.find(item => item.action === action);
    const before = current ? scopeOf(current) : null;
    start(async () => {
      if (after && !await confirmDialog({
        title: "确认自确认范围",
        description: labels[action] + "适用于" + describe(action, after) + "。符合条件的申请将跳过审批队列。",
        confirmText: "确认保存"
      })) return;
      try {
        setItems(await saveSelfConfirmListAdmin({ action, before, after }));
        setError("");
        setEditing(null);
        router.refresh();
      } catch (e) {
        setError(actionErrorMessage(e));
      }
    });
  }

  return <section className="card space-y-3 p-4">
    <h3 className="flex items-center gap-2 text-sm font-medium"><ShieldCheck className="h-4 w-4" />自确认清单</h3>
    <p className="text-xs text-muted-foreground">符合条件的申请直接生效并留痕。单章自确认后仍须回填，多章合单须完整审批。</p>
    {(Object.keys(labels) as Action[]).map(action => {
      const current = items.find(item => item.action === action);
      const edit = () => { setEditing(action); setDraft(scopeOf(current)); setError(""); };
      return <div className="space-y-2 rounded-lg border p-3 text-sm" key={action}>
        <div className="flex items-center justify-between gap-2">
          <label className="flex items-center gap-2"><Checkbox disabled={pending || !!editing} checked={!!current}
            onCheckedChange={() => current ? save(action, null) : edit()} />{labels[action]}</label>
          {current && <Button variant="outline" size="sm" disabled={pending || !!editing} onClick={edit}>调整范围</Button>}
        </div>
        {current && <p className="text-xs text-muted-foreground">{describe(action, scopeOf(current))}</p>}
        {editing === action && <fieldset disabled={pending} className="space-y-2">
          <legend>适用案类（不选则不限案类）</legend>
          <div className="flex flex-wrap gap-3">{Object.values(MatterCategory).map(c =>
            <label key={c} className="flex items-center gap-1"><Checkbox checked={draft.categories.includes(c)}
              onCheckedChange={() => setDraft({ ...draft, categories: toggled(draft.categories, c) })} />{matterCategoryLabel[c]}</label>)}</div>
          {action === "SEAL_APPROVE" && <>
            <p>适用章种（不选则包含全部启用的印章）</p>
            <div className="flex flex-wrap gap-3">{Object.values(SealType).map(t =>
              <label key={t} className="flex items-center gap-1"><Checkbox checked={draft.sealTypes.includes(t)}
                onCheckedChange={() => setDraft({ ...draft, sealTypes: toggled(draft.sealTypes, t) })} />{SEAL_TYPE_LABELS[t]}</label>)}</div>
          </>}
          <p className="text-xs">保存后适用于{describe(action, draft)}。</p>
          <div className="flex gap-2"><Button size="sm" onClick={() => save(action, draft)}>保存范围</Button>
            <Button size="sm" variant="outline" onClick={() => setEditing(null)}>取消</Button></div>
        </fieldset>}
      </div>;
    })}
    <label className="flex items-center gap-2 text-xs text-muted-foreground"><Checkbox disabled checked={false} />收案审批不支持自确认</label>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </section>;
}
