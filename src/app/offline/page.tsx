import Link from "next/link";
import { CloudOff, RotateCw, ShieldCheck } from "lucide-react";

export default function OfflinePage() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-[var(--bg-page)] p-5">
      <section className="card w-full max-w-md p-6 text-center">
        <div className="mx-auto mb-4 flex size-14 items-center justify-center rounded-full bg-[var(--amber-bg)] text-[var(--amber)]">
          <CloudOff aria-hidden="true" size={26} strokeWidth={1.8} />
        </div>
        <h1 className="text-xl font-semibold text-foreground">当前无法连接 LawLink</h1>
        <p className="mt-2 text-sm leading-6 text-[var(--t-secondary)]">
          客户资料与跟进记录不会缓存在此设备。恢复网络后可继续查看和同步。
        </p>
        <div className="mt-5 flex items-start gap-2 rounded-[10px] border border-[var(--bd-default)] bg-[var(--bg-subtle)] p-3 text-left text-xs leading-5 text-[var(--t-secondary)]">
          <ShieldCheck aria-hidden="true" className="mt-0.5 shrink-0" size={16} />
          已保存到本机断网队列的跟进，会在恢复网络、页面重新可见或手动同步时补交。
        </div>
        <Link
          href="/crm"
          className="mt-6 inline-flex min-h-11 items-center justify-center gap-2 rounded-[9px] bg-[var(--teal)] px-5 text-sm font-medium text-white focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[rgba(0,123,127,0.22)]"
        >
          <RotateCw aria-hidden="true" size={16} />
          重试
        </Link>
      </section>
    </main>
  );
}
