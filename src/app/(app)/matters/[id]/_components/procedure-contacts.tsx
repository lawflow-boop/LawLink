"use client";

import { Copy } from "lucide-react";
import { toast } from "sonner";
import type { MatterProcedure } from "@prisma/client";
import { contactRoleLabels } from "./info-panel";

type Contacts = Pick<MatterProcedure, "type" | "presidingJudge" | "presidingJudgeContact" | "judgeAssistant" | "judgeAssistantContact">;

export function ProcedureContacts({ procedure }: { procedure: Contacts }) {
  const labels = contactRoleLabels(procedure.type);
  return <>
    {([
      [labels.lead, procedure.presidingJudge, procedure.presidingJudgeContact],
      [labels.assistant, procedure.judgeAssistant, procedure.judgeAssistantContact]
    ] as const).map(([label, name, phone]) => (
      <div className="f flex flex-wrap items-baseline gap-2 text-[13px] [overflow-wrap:anywhere]" key={label}>
        <span className="k">{label}</span>
        <span className="v txt">{name || "未登记"}</span>
        {phone && <button type="button" aria-label={`复制${label}电话 ${phone}`}
          className="v teal inline-flex items-center gap-1 font-mono hover:underline"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(phone);
              toast.success("电话已复制");
            } catch { toast.error("复制失败，请手动复制"); }
          }}>
          {phone}<Copy size={13} aria-hidden />
        </button>}
      </div>
    ))}
  </>;
}
