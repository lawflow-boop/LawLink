"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Stamp } from "lucide-react";
import { EmptyState } from "@/components/patterns/moan";
import { SealRequestSheet } from "@/app/(app)/approvals/seals/_components/seal-request-sheet";
import type { SealTypeConfigRow } from "@/app/(app)/approvals/seals/_components/seal-types";
import { listSealTypeConfigs } from "@/server/seals/actions";
import { actionErrorMessage } from "@/lib/action-error";
import { formatDate } from "@/lib/utils";
import type { SealContractItem } from "./info-extras";

const SEAL_STATUS: Record<string, { label: string; tone: string }> = {
  PENDING: { label: "待审批", tone: "b-amber" },
  APPROVED: { label: "已批准，待盖章", tone: "b-blue" },
  STAMPED: { label: "已盖章", tone: "b-green" },
  REJECTED: { label: "已驳回", tone: "b-outline-red" },
  CANCELLED: { label: "已撤销", tone: "b-slate" }
};

/** 发起用印：锁定当前案件。审批与用印卡头及页头快捷办理面板共用 */
export function SealRequestButton({
  matterId,
  matterTitle,
  companion,
  externalOpenSeq
}: {
  matterId: string;
  matterTitle: string;
  companion?: { id: string; label: string; files: { id: string; name: string }[] };
  externalOpenSeq?: number;
}) {
  const [open, setOpen] = useState(false);
  const [configs, setConfigs] = useState<SealTypeConfigRow[] | null>(null);
  const [loading, setLoading] = useState(false);

  const handleOpen = useCallback(async () => {
    if (configs) return setOpen(true);
    setLoading(true);
    try {
      setConfigs(await listSealTypeConfigs());
      setOpen(true);
    } catch (err) {
      toast.error("读取印章配置失败", { description: actionErrorMessage(err) });
    } finally {
      setLoading(false);
    }
  }, [configs]);

  useEffect(() => {
    if (externalOpenSeq && externalOpenSeq > 0) {
      void handleOpen();
    }
  }, [externalOpenSeq, handleOpen]);

  return (
    <>
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => void handleOpen()} disabled={loading}>
        <Stamp />
        {companion?"发起本项用印":"申请用印"}
      </button>
      {configs ? (
        <SealRequestSheet
          open={open}
          onOpenChange={setOpen}
          configs={configs}
          matters={[{ id: matterId, internalCode: "", title: matterTitle }]}
          preset={{ matterId,companion }}
        />
      ) : null}
    </>
  );
}

/** 案件下的用印申请；开票申请在委托与财务，此处不重复 */
export function ApprovalsPanel({
  matterId,
  matterTitle,
  sealContracts,
  canRequest
}: {
  matterId: string;
  matterTitle: string;
  sealContracts: SealContractItem[];
  canRequest: boolean;
}) {
  return (
    <section className="card" aria-label="用印">
      <div className="panel-head">
        <div className="panel-title">
          <Stamp className="ic" strokeWidth={1.8} />
          用印
        </div>
        {canRequest ? <SealRequestButton matterId={matterId} matterTitle={matterTitle} /> : null}
      </div>
      {sealContracts.length ? (
        sealContracts.map((seal) => {
          const status = SEAL_STATUS[seal.status] ?? { label: seal.status, tone: "b-slate" };
          return (
            <div key={seal.id} className="nd-line">
              <span className="k mono">{seal.code}</span>
              <span className="v">{seal.documentTitle}</span>
              <span className="r">
                <span className={`badge ${status.tone}`}>{status.label}</span>
                <span className="mono t-mute">{formatDate(seal.createdAt)}</span>
                <Link href={`/approvals/seals?id=${seal.id}`} className="btn btn-ghost btn-sm" aria-label={`查看用印申请 ${seal.code}`}>
                  查看
                </Link>
              </span>
            </div>
          );
        })
      ) : (
        <EmptyState compact icon={Stamp} title="暂无用印申请" />
      )}
    </section>
  );
}
