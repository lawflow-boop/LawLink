"use client";
import Link from "next/link";

import { useState, useTransition, useCallback } from "react";
import { useRouter } from "next/navigation";
import { Search, X } from "lucide-react";
import type { Client, ClientType, Contact } from "@prisma/client";
import { PageHeader, Pager, Segmented } from "@/components/patterns/moan";
import { ClientSheet } from "./client-sheet";
import { ClientsTable } from "./clients-table";
import { useTopbarAction } from "@/components/layout/topbar-action";

const TYPE_TABS: { key: ClientType | "ALL"; label: string }[] = [
  { key: "ALL", label: "全部客户" },
  { key: "COMPANY", label: "公司" },
  { key: "ORGANIZATION", label: "其他组织" },
  { key: "INDIVIDUAL", label: "自然人" }
];

type ClientRow = Client & {
  contacts: Contact[];
  _count: { matters: number; intakes: number };
};

type Props = {
  initialData: {
    items: ClientRow[];
    total: number;
    page: number;
    pageSize: number;
  };
  initialFilters: {
    search: string;
    business?: "active" | "intake";
    type: ClientType | "ALL";
  };
};

export function ClientsView({ initialData, initialFilters }: Props) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [search, setSearch] = useState(initialFilters.search);
  const [type, setType] = useState<ClientType | "ALL">(initialFilters.type);

  const [sheetOpen, setSheetOpen] = useState(false);
  useTopbarAction({ label: "新建客户", onClick: () => handleNew() }, []);
  const [editingClient, setEditingClient] = useState<ClientRow | null>(null);

  const updateUrl = useCallback(
    (next: { search?: string; type?: string; business?: string }) => {
      const params = new URLSearchParams();
      const s = next.search ?? search;
      const t = next.type ?? type;
      const business = next.business ?? initialFilters.business;
      if (business) params.set("business",business);
      if (s) params.set("search", s);
      if (t && t !== "ALL") params.set("type", t);
      startTransition(() => {
        router.replace(`/clients${params.toString() ? `?${params.toString()}` : ""}`);
      });
    },
    [router, search, type, initialFilters.business]
  );

  function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    updateUrl({ search });
  }

  function clearFilters() {
    setSearch("");
    setType("ALL");
    startTransition(() => router.replace("/clients"));
  }

  function handleNew() {
    setEditingClient(null);
    setSheetOpen(true);
  }

  function handleEdit(client: ClientRow) {
    setEditingClient(client);
    setSheetOpen(true);
  }

  const totalPages = Math.max(1, Math.ceil(initialData.total / initialData.pageSize));
  const hrefFor = (page: number) => {
    const params = new URLSearchParams();
    if (initialFilters.business) params.set("business",initialFilters.business);
    if (initialFilters.search) params.set("search", initialFilters.search);
    if (initialFilters.type !== "ALL") params.set("type", initialFilters.type);
    if (page > 1) params.set("page", String(page));
    return `/clients${params.toString() ? `?${params.toString()}` : ""}`;
  };
  const from = initialData.total === 0 ? 0 : (initialData.page - 1) * initialData.pageSize + 1;
  const to = Math.min(initialData.total, initialData.page * initialData.pageSize);

  return (
    <div className="mo-list">
      <PageHeader
        title="客户"
        actions={<Link className="btn btn-secondary" href="/contacts">通讯录</Link>}
        sub={<>共 <span className="font-mono">{initialData.total}</span> 位客户</>}
      />

      <Segmented
        className="mb-3"
        items={TYPE_TABS}
        value={type}
        onChange={(key) => {
          setType(key);
          updateUrl({ type: key });
        }}
      />

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <form className="mo-toolbar-input" onSubmit={handleSearchSubmit}>
          <Search aria-hidden />
          <input value={search} onChange={(e) => setSearch(e.target.value)} type="search" onBlur={e => { if (!e.relatedTarget && initialFilters.search !== search) updateUrl({search}); }} placeholder="搜索客户名称 / 证件号 / 电话 / 邮箱" aria-label="搜索客户" />
          <button type="submit" className="t-teal text-xs shrink-0">搜索</button>
        </form>
        <select aria-label="关联业务" value={initialFilters.business ?? ""} onChange={e=>updateUrl({business:e.target.value})}>
          <option value="">全部业务</option>
          <option value="active">在办案件客户</option>
          <option value="intake">收案中客户</option>
        </select>
        {search || type !== "ALL" || initialFilters.business ? (
          <button type="button" className="btn btn-ghost btn-sm" onClick={clearFilters}>
            <X />
            清除筛选
          </button>
        ) : null}
      </div>

      <div className="card" style={{ overflow: "hidden" }}>
        <ClientsTable items={initialData.items} onEdit={handleEdit} />
        {initialData.total > 0 ? (
          <div className="border-t border-[var(--bd-hair)]">
            <Pager page={initialData.page} totalPages={totalPages} hrefFor={hrefFor} summary={<>第 {from}–{to} 条，共 {initialData.total} 条</>} />
          </div>
        ) : null}
      </div>

      <ClientSheet open={sheetOpen} onOpenChange={setSheetOpen} editingClient={editingClient} />
    </div>
  );
}
