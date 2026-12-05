import Link from "next/link";
import { Building2, Eye, MapPin } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { EnterpriseSearchItem } from "@/server/enterprise/actions";
import { formatDate } from "@/lib/utils";

export function EnterpriseResultAction({
  id,
  name,
}: {
  id: string;
  name?: string;
}) {
  return (
    <Button asChild variant="outline" className="min-h-11 px-3">
      <Link
        href={`/enterprise/${encodeURIComponent(id)}`}
        aria-label={name ? `查看 ${name} 详情` : undefined}
      >
        <Eye aria-hidden />
        查看详情
      </Link>
    </Button>
  );
}

export function EnterpriseResultCard({ item }: { item: EnterpriseSearchItem }) {
  return (
    <article className="card min-w-0 p-4">
      <div className="flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] bg-[var(--teal-soft)] text-[var(--teal-deep)]">
          <Building2 className="h-[18px] w-[18px]" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="break-words text-[15px] font-semibold leading-5 text-[var(--t-primary)]">
            {item.name}
          </h3>
          <p className="mt-1 break-all font-mono text-[11.5px] text-[var(--t-muted)]">
            {item.unifiedSocialCreditCode}
          </p>
        </div>
        <Badge variant="outline">{item.registrationStatus ?? "状态未记录"}</Badge>
      </div>

      <dl className="mt-3 grid gap-2 text-[12px] sm:grid-cols-2">
        <div className="flex gap-1.5">
          <dt className="shrink-0 text-[var(--t-faint)]">法人</dt>
          <dd className="min-w-0 break-words">{item.legalRepresentative ?? "—"}</dd>
        </div>
        <div className="flex items-center gap-1.5">
          <MapPin className="h-3.5 w-3.5 text-[var(--t-faint)]" aria-hidden />
          <dt className="sr-only">地区</dt>
          <dd className="min-w-0 break-words">
            {[item.province, item.city, item.district].filter(Boolean).join(" · ") || "—"}
          </dd>
        </div>
        <div className="flex gap-1.5">
          <dt className="shrink-0 text-[var(--t-faint)]">行业</dt>
          <dd className="min-w-0 break-words">{item.industry ?? "—"}</dd>
        </div>
        <div className="flex gap-1.5">
          <dt className="shrink-0 text-[var(--t-faint)]">电话</dt>
          <dd className="font-mono">{item.maskedPrimaryPhone ?? "—"}</dd>
        </div>
      </dl>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <span className="text-[11px] text-[var(--t-faint)]">
          更新于 {formatDate(item.updatedAt)}
        </span>
        <EnterpriseResultAction id={item.id} name={item.name} />
      </div>
    </article>
  );
}
