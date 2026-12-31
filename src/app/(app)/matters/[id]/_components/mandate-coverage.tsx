import Link from "next/link";
import type { BillingProcedureScope, MatterProcedure } from "@prisma/client";
import { procedureTypeLabel } from "@/lib/enums";
import { scopeLabels } from "@/lib/finance/contract-labels";

type Contract = {
  id: string;
  title: string;
  procedureScopes: Pick<BillingProcedureScope, "procedureId" | "state" | "note">[];
};

export function MandateCoverage({ matterId, contracts, procedures, compact = false, activeProcedureId }: {
  activeProcedureId?: string;
  compact?: boolean;
  matterId: string;
  contracts: Contract[];
  procedures: Pick<MatterProcedure, "id" | "type" | "customLabel" | "caseNumber">[];
}) {
  if (!procedures.length) return null;
  const rows = procedures.map(procedure => {
    const records = contracts.flatMap(contract => contract.procedureScopes
      .filter(scope => scope.procedureId === procedure.id)
      .map(scope => ({ ...scope, contract })));
    return { procedure, records, pending: !records.length || records.some(r => r.state !== "COVERED") };
  });
  const pending = rows.filter(r => r.pending).length;
  return (
    <details data-pending={pending > 0} open={!compact && pending > 0} className="border-t px-4 py-2 text-sm">
      <summary className="cursor-pointer font-medium">
        委托范围 <span className="ml-1 text-xs text-muted-foreground">
          {pending ? `${pending} 个程序待核对` : `${rows.length} 个程序均已覆盖`}
        </span>
      </summary>
      {rows.map(({ procedure, records }) => (
        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs" key={procedure.id}>
          <strong className="break-all">{procedure.customLabel || procedureTypeLabel[procedure.type]} {procedure.caseNumber}</strong>
          <div className="min-w-0 flex-1 basis-48 space-y-1">
            {!records.length && (contracts.length ? "未登记范围" : "暂无生效合同")}
            {records.map(({ state, note, contract }) => (
              <div key={contract.id} className="break-words">
                <span className={state === "COVERED" ? "text-muted-foreground" : "font-semibold"}>{scopeLabels[state]}</span>
                {" · "}{contract.title}{note && ` · ${note}`}
              </div>
            ))}
          </div>
        </div>
      ))}
      <div className="mt-2 flex flex-wrap gap-3 text-xs">
        <Link className="underline" href={`/finance/reconciliation?matterId=${matterId}&from=matter&tab=contracts` + (activeProcedureId ? "&procedure=" + encodeURIComponent(activeProcedureId) : "")}>合同与代理范围</Link>
      </div>
    </details>
  );
}
