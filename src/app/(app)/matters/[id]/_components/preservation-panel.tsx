"use client";

/** 案件内的保全台账：登记保全、被保全人与财产。到期、续封与解除在节点清单办理 */
import { useState } from "react";
import { Plus, Shield } from "lucide-react";
import type { GuaranteeType, PreservationType } from "@prisma/client";
import {
  AddPropertyDialog,
  AddTargetDialog,
  PreservationCaseDialog
} from "@/app/(app)/preservation/_components/preservation-dialog";
import { GUARANTEE_TYPE_CN, PRES_STATUS_CN, PRES_TYPE_CN, PROPERTY_TYPE_CN, type MatterOption, type UserOption } from "@/app/(app)/preservation/_components/preservation-types";
import type { NodePreservationCase } from "@/lib/matters/nodes";
import { formatCurrency, formatDate } from "@/lib/utils";

type Target = NodePreservationCase["targets"][number];
export type MatterPreservationCase = {
  id: string;
  type: PreservationType;
  court: string | null;
  rulingNumber: string | null;
  guaranteeType: GuaranteeType | null;
  targets: (Omit<Target, "properties"> & { id: string; properties: (Target["properties"][number] & { amount: number | null })[] })[];
};

const STATUS_TONE = { ACTIVE: "b-teal", RENEWED: "b-teal", EXPIRED: "b-red", LIFTED: "b-slate" } as const;

export function PreservationPanel({
  matter,
  cases,
  users,
  canManage,
  createOpen,
  onCreateOpenChange,
  embedded = false
}: {
  matter: MatterOption;
  cases: MatterPreservationCase[];
  users: UserOption[];
  canManage: boolean;
  createOpen: boolean;
  onCreateOpenChange: (open: boolean) => void;
  /** 嵌入节点卡底部时以紧凑折叠条呈现，不再另起独立白卡 */
  embedded?: boolean;
}) {
  const [targetCaseId, setTargetCaseId] = useState<string | null>(null);
  const [propertyTargetId, setPropertyTargetId] = useState<string | null>(null);
  const propCount = cases.reduce((sum, item) => sum + item.targets.reduce((s, t) => s + t.properties.length, 0), 0);

  const rows = cases.map((item) => (
    <div key={item.id} className="nd-group">
      <div className="nd-group-h">
        <strong>{PRES_TYPE_CN[item.type]}</strong>
        <span className="t-mute">
          {[item.court, item.rulingNumber, item.guaranteeType ? GUARANTEE_TYPE_CN[item.guaranteeType] : null].filter(Boolean).join(" · ")}
        </span>
        {canManage ? (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setTargetCaseId(item.id)}>
            <Plus />
            被保全人
          </button>
        ) : null}
      </div>
      {item.targets.length ? (
        item.targets.map((target) => (
          <div key={target.id}>
            <div className="nd-line">
              <span className="k">被保全人</span>
              <span className="v">{target.name}</span>
              {canManage ? (
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPropertyTargetId(target.id)}>
                  <Plus />
                  财产
                </button>
              ) : null}
            </div>
            {target.properties.map((property) => (
              <div key={property.id} className="nd-line">
                <span className="k">{PROPERTY_TYPE_CN[property.propertyType]}</span>
                <span className="v">{[property.propertyDetail?.trim(), property.amount ? formatCurrency(property.amount) : null].filter(Boolean).join(" · ") || "—"}</span>
                <span className="r">
                  <span className="mono">{formatDate(property.expiryDate)} 到期</span>
                  <span className={`badge ${STATUS_TONE[property.status]}`}>{PRES_STATUS_CN[property.status]}</span>
                </span>
              </div>
            ))}
          </div>
        ))
      ) : (
        <div className="nd-line t-mute">尚未登记被保全人</div>
      )}
    </div>
  ));

  return (
    <>
      {cases.length ? (
        embedded ? (
          <details className="nd-fold">
            <summary className="nd-fold-sum">
              <Shield className="h-3.5 w-3.5 text-[var(--t-muted)]" strokeWidth={1.8} />
              <span>保全台账</span>
              <span className="mo-count">{cases.length}</span>
              <span className="nd-fold-hint">{propCount} 项财产 · 续封与解除在上方节点办理</span>
            </summary>
            <div>{rows}</div>
          </details>
        ) : (
          <section className="card" aria-label="保全台账">
            <div className="panel-head">
              <div className="panel-title">
                <Shield className="ic" strokeWidth={1.8} />
                保全台账
                <span className="t-xs t-mute" style={{ fontWeight: 400 }}>续封与解除在上方节点办理</span>
              </div>
            </div>
            {rows}
          </section>
        )
      ) : null}

      <PreservationCaseDialog open={createOpen} onOpenChange={onCreateOpenChange} matters={[matter]} users={users} initialMatterId={matter.id} />
      {targetCaseId ? <AddTargetDialog open onOpenChange={(open) => !open && setTargetCaseId(null)} caseId={targetCaseId} /> : null}
      {propertyTargetId ? <AddPropertyDialog open onOpenChange={(open) => !open && setPropertyTargetId(null)} targetId={propertyTargetId} /> : null}
    </>
  );
}
