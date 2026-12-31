"use client";

import { useEffect, useRef, useState } from "react";
import { getMatterInvoiceContext } from "@/server/finance/actions";
import { uploadDocument } from "@/server/documents/actions";
import { formatDate } from "@/lib/utils";
import { actionErrorMessage } from "@/lib/action-error";
import { toast } from "sonner";

type Context = Awaited<ReturnType<typeof getMatterInvoiceContext>>;
type Buyer = Context["clientOptions"][number];

export function useInvoiceContext(open: boolean, matterId?: string) {
  const [ctx, setCtx] = useState<Context | null>(null);
  const [ctxLoading, setLoading] = useState(false);
  const [buyerClientId, setClientId] = useState("");
  const [buyerName, setBuyerName] = useState("");
  const [buyerTaxNo, setBuyerTaxNo] = useState("");
  const [buyerAddress, setBuyerAddress] = useState("");
  const [buyerPhone, setBuyerPhone] = useState("");
  const [buyerBank, setBuyerBank] = useState("");
  const [buyerBankAccount, setBuyerBankAccount] = useState("");
  const [evidenceFiles, setEvidenceFiles] = useState<File[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const uploads = useRef(new WeakMap<File, string>());

  function chooseBuyer(buyer?: Buyer) {
    setClientId(buyer?.id ?? "");
    setBuyerName(buyer?.name ?? "");
    setBuyerTaxNo(buyer?.taxNo ?? "");
    setBuyerAddress(buyer?.address ?? "");
    setBuyerPhone(buyer?.phone ?? "");
    setBuyerBank("");
    setBuyerBankAccount("");
  }

  useEffect(() => {
    let active = true;
    setCtx(null);
    chooseBuyer();
    setEvidenceFiles([]);
    setSelected([]);
    uploads.current = new WeakMap();
    setLoading(!!open && !!matterId);
    if (open && matterId) {
      getMatterInvoiceContext(matterId).then(data => {
        if (!active) return;
        setCtx(data);
        if (data.clientOptions.length === 1) chooseBuyer(data.clientOptions[0]);
      }).catch(err => {
        if (active) toast.error("未能读取本案开票信息", { description: actionErrorMessage(err) });
      }).finally(() => { if (active) setLoading(false); });
    }
    return () => { active = false; };
  }, [open, matterId]);

  async function collectEvidence() {
    if (!matterId) return [];
    const ids = new Set(selected);
    // 提交失败重试时复用当前表单内已上传的文件，不跨案件复用。
    const cache = uploads.current;
    for (const file of evidenceFiles) {
      let id = cache.get(file);
      if (!id) {
        const fd = new FormData();
        fd.set("matterId", matterId);
        fd.set("name", file.name);
        fd.set("category", "OTHER");
        fd.set("encrypted", "true");
        fd.set("tags", "开票依据");
        fd.set("file", file);
        id = (await uploadDocument(fd)).id;
        cache.set(file, id);
      }
      ids.add(id);
    }
    return [...ids];
  }

  const clientOptions = ctx?.clientOptions ?? [];
  const pickClient = (id: string) => chooseBuyer(clientOptions.find(c => c.id === id));
  const evidencePicker = ctx?.evidence?.length ? (
    <fieldset className="max-h-36 space-y-1 overflow-y-auto text-xs">
      <legend className="mb-1 font-medium">选用本案近期材料 · 已选 {selected.length} 份</legend>
      {ctx.evidence.map(doc => (
        <label key={doc.id} className="flex cursor-pointer items-start gap-2 py-1">
          <input type="checkbox" checked={selected.includes(doc.id)}
            onChange={e => setSelected(e.target.checked ? [...selected, doc.id] : selected.filter(id => id !== doc.id))} />
          <span className="min-w-0 break-words">{doc.name}
            <span className="ml-2 text-muted-foreground">{doc.sealCode && "盖章件 " + doc.sealCode + " · "}{formatDate(doc.createdAt)}</span>
          </span>
        </label>
      ))}
    </fieldset>
  ) : null;
  return {
    ctx, ctxLoading, buyerClientId, clientOptions, pickClient, buyerName, setBuyerName,
    buyerTaxNo, setBuyerTaxNo, buyerAddress, setBuyerAddress, buyerPhone, setBuyerPhone,
    buyerBank, setBuyerBank, buyerBankAccount, setBuyerBankAccount,
    evidenceFiles, setEvidenceFiles, collectEvidence, evidencePicker, hasEvidence: !!(selected.length || evidenceFiles.length)
  };
}
