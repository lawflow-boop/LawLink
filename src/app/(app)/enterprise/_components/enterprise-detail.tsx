"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  Building2,
  Eye,
  EyeOff,
  FileBadge2,
  History,
  Link2,
  LoaderCircle,
  MapPin,
  Phone,
  Users,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  FieldGrid,
  FieldItem,
  PageHeader,
  Panel,
} from "@/components/patterns/moan";
import { normalizeEnterpriseWebsite } from "@/lib/enterprise/website";
import { formatDate } from "@/lib/utils";
import type { EnterpriseArchiveDetail } from "@/server/enterprise/detail";
import {
  revealEnterpriseEmailAction,
  revealEnterprisePhoneAction,
} from "@/server/enterprise/client-actions";

type RevealState = {
  loading: boolean;
  value?: string;
  error?: string;
};

type ContactItem = EnterpriseArchiveDetail["phones"][number];

const KIND_LABEL: Record<string, string> = {
  PRIMARY: "主联系方式",
  OTHER: "其他联系方式",
};

function displayCapital(capital: EnterpriseArchiveDetail["registeredCapital"]) {
  if (capital.raw) return capital.raw;
  return [capital.amount, capital.unit, capital.currency]
    .filter(Boolean)
    .join(" ") || "—";
}

export function EnterpriseDetail({ detail }: { detail: EnterpriseArchiveDetail }) {
  const [phoneStates, setPhoneStates] = useState<Record<string, RevealState>>({});
  const [emailStates, setEmailStates] = useState<Record<string, RevealState>>({});
  const revealLocks = useRef(new Set<string>());
  const website = normalizeEnterpriseWebsite(detail.website);

  async function revealContact(
    kind: "phone" | "email",
    id: string,
  ) {
    const states = kind === "phone" ? phoneStates : emailStates;
    const setStates = kind === "phone" ? setPhoneStates : setEmailStates;
    const lockKey = `${kind}:${id}`;
    if (states[id]?.value || revealLocks.current.has(lockKey)) return;
    revealLocks.current.add(lockKey);
    setStates((current) => ({
      ...current,
      [id]: { loading: true },
    }));
    try {
      const value = kind === "phone"
        ? await revealEnterprisePhoneAction(id)
        : await revealEnterpriseEmailAction(id);
      setStates((current) => ({
        ...current,
        [id]: { loading: false, value },
      }));
    } catch {
      setStates((current) => ({
        ...current,
        [id]: {
          loading: false,
          error: "读取失败，请稍后重试",
        },
      }));
    } finally {
      revealLocks.current.delete(lockKey);
    }
  }

  function remaskContact(kind: "phone" | "email", id: string) {
    const setStates = kind === "phone" ? setPhoneStates : setEmailStates;
    setStates((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
  }

  return (
    <div className="min-w-0 max-w-full overflow-x-hidden">
      <PageHeader
        title={detail.name}
        back={{ href: "/enterprise", label: "返回企业档案" }}
        sub={(
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono">{detail.unifiedSocialCreditCode}</span>
            <Badge variant="outline">{detail.registrationStatus ?? "状态未记录"}</Badge>
          </div>
        )}
      />

      <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-4">
          <Panel title="工商信息" icon={Building2}>
            <FieldGrid cols={2}>
              <FieldItem label="法定代表人">{detail.legalRepresentative ?? "—"}</FieldItem>
              <FieldItem label="企业类型">{detail.enterpriseType ?? "—"}</FieldItem>
              <FieldItem label="登记状态">{detail.registrationStatus ?? "—"}</FieldItem>
              <FieldItem label="所属行业">{detail.industry ?? "—"}</FieldItem>
              <FieldItem label="省 / 市 / 区">
                {[detail.province, detail.city, detail.district]
                  .filter(Boolean)
                  .join(" · ") || "—"}
              </FieldItem>
              <FieldItem label="注册资本">{displayCapital(detail.registeredCapital)}</FieldItem>
              <FieldItem label="实缴资本">{displayCapital(detail.paidCapital)}</FieldItem>
              <FieldItem label="成立日期" mono>
                {detail.establishedAt ? formatDate(detail.establishedAt) : "—"}
              </FieldItem>
              <FieldItem label="核准日期" mono>
                {detail.approvedAt ? formatDate(detail.approvedAt) : "—"}
              </FieldItem>
              <FieldItem label="营业期限">{detail.businessTermRaw ?? "—"}</FieldItem>
              <FieldItem label="参保人数" mono>
                {detail.insuredCount ?? "—"}
              </FieldItem>
              <FieldItem label="更新时间" mono>
                {formatDate(detail.updatedAt)}
              </FieldItem>
              <FieldItem label="网站">
                {website.kind === "safe" ? (
                  <a
                    href={website.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="break-all text-[var(--teal-deep)] underline-offset-4 hover:underline"
                  >
                    {website.display}
                  </a>
                ) : website.kind === "invalid" ? (
                  <span className="break-all">
                    {website.display}
                    <span className="ml-2 text-[11.5px] text-[var(--amber)]">
                      地址格式无效
                    </span>
                  </span>
                ) : "—"}
              </FieldItem>
            </FieldGrid>
          </Panel>

          <Panel title="地址与经营范围" icon={MapPin}>
            <FieldGrid cols={1}>
              <FieldItem label="注册地址">
                <span className="whitespace-pre-wrap break-words">
                  {detail.registeredAddress ?? "—"}
                </span>
              </FieldItem>
              <FieldItem label="年报地址">
                <span className="whitespace-pre-wrap break-words">
                  {detail.annualReportAddress ?? "—"}
                </span>
              </FieldItem>
              <FieldItem label="经营范围">
                <p className="max-w-[78ch] whitespace-pre-wrap break-words text-[13px] leading-7 text-[var(--t-secondary)]">
                  {detail.businessScope ?? "—"}
                </p>
              </FieldItem>
            </FieldGrid>
          </Panel>

          <ContactPanel
            title="企业电话"
            icon={Phone}
            items={detail.phones}
            states={phoneStates}
            kind="phone"
            onReveal={(id) => void revealContact("phone", id)}
            onRemask={(id) => remaskContact("phone", id)}
          />
          <ContactPanel
            title="企业邮箱"
            icon={Link2}
            items={detail.emails}
            states={emailStates}
            kind="email"
            onReveal={(id) => void revealContact("email", id)}
            onRemask={(id) => remaskContact("email", id)}
          />
        </div>

        <aside className="min-w-0 space-y-4">
          <Panel title="企业标识" icon={FileBadge2}>
            {detail.identifiers.length ? (
              <ul className="space-y-2">
                {detail.identifiers.map((identifier, index) => (
                  <li
                    key={`${identifier.type}-${identifier.last4}-${index}`}
                    className="rounded-[8px] border border-[var(--bd-hair)] bg-[var(--bg-sunken)] px-3 py-2"
                  >
                    <span className="block text-[11px] text-[var(--t-muted)]">
                      {identifier.label ?? identifier.type}
                    </span>
                    <span className="mt-1 block font-mono text-[12.5px]">
                      {identifier.maskedValue}
                    </span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-[12.5px] text-[var(--t-muted)]">暂无企业标识</p>}
          </Panel>

          <Panel title="曾用名" icon={History}>
            {detail.formerNames.length ? (
              <ul className="space-y-2">
                {detail.formerNames.map((former) => (
                  <li key={former.id} className="break-words text-[13px]">
                    {former.name}
                  </li>
                ))}
              </ul>
            ) : <p className="text-[12.5px] text-[var(--t-muted)]">暂无曾用名</p>}
          </Panel>

          <Panel title="关联客户" icon={Users}>
            {detail.linkedClients.length ? (
              <ul className="space-y-2">
                {detail.linkedClients.map((client) => (
                  <li key={client.id}>
                    <Link
                      href={`/clients/${encodeURIComponent(client.id)}`}
                      className="flex min-h-11 items-center rounded-[8px] px-2 text-[13px] text-[var(--teal-deep)] underline-offset-4 hover:bg-[var(--bg-hover)] hover:underline"
                    >
                      {client.name}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : <p className="text-[12.5px] text-[var(--t-muted)]">尚未关联客户</p>}
          </Panel>

          <Panel title="销售机会" icon={Users}>
            <p className="text-[12.5px] leading-6 text-[var(--t-muted)]">
              销售机会将在后续 CRM 阶段接入。本页不提供未实现的创建或关联操作。
            </p>
          </Panel>
        </aside>
      </div>
    </div>
  );
}

function ContactPanel({
  title,
  icon,
  items,
  states,
  kind,
  onReveal,
  onRemask,
}: {
  title: string;
  icon: React.ComponentType<{ className?: string }>;
  items: ContactItem[];
  states: Record<string, RevealState>;
  kind: "phone" | "email";
  onReveal: (id: string) => void;
  onRemask: (id: string) => void;
}) {
  const kindLabel = kind === "phone" ? "电话" : "邮箱";
  return (
    <Panel title={title} icon={icon}>
      {items.length ? (
        <ul className="space-y-2" aria-label={title}>
          {items.map((item) => {
            const state = states[item.id];
            return (
              <li
                key={item.id}
                aria-label={`${kindLabel} 尾号 ${item.last4}`}
                className="flex min-w-0 flex-col gap-2 rounded-[10px] border border-[var(--bd-hair)] px-3 py-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={item.kind === "PRIMARY" ? "teal" : "outline"}>
                      {KIND_LABEL[item.kind] ?? item.kind}
                    </Badge>
                    {item.verifiedAt ? (
                      <span className="text-[10.5px] text-[var(--t-faint)]">
                        核验于 {formatDate(item.verifiedAt)}
                      </span>
                    ) : null}
                  </div>
                  <p
                    className="mt-1 break-all font-mono text-[13px] text-[var(--t-primary)]"
                    aria-live="polite"
                  >
                    {state?.value ?? item.maskedValue}
                  </p>
                  {state?.error ? (
                    <p role="alert" className="mt-1 text-[11.5px] text-[var(--red)]">
                      {state.error}
                    </p>
                  ) : null}
                </div>
                <ContactAction
                  kindLabel={kindLabel}
                  last4={item.last4}
                  state={state}
                  onReveal={() => onReveal(item.id)}
                  onRemask={() => onRemask(item.id)}
                />
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-[12.5px] text-[var(--t-muted)]">暂无{kindLabel}</p>
      )}
    </Panel>
  );
}

function ContactAction({
  kindLabel,
  last4,
  state,
  onReveal,
  onRemask,
}: {
  kindLabel: string;
  last4: string;
  state?: RevealState;
  onReveal: () => void;
  onRemask: () => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const revealRef = useRef<HTMLButtonElement>(null);
  const remaskRef = useRef<HTMLButtonElement>(null);
  const mode = state?.value ? "remask" : "reveal";
  const isLoading = Boolean(state?.loading);
  const previousState = useRef({ mode, loading: isLoading });
  const focusMovedOutside = useRef(false);

  useEffect(() => {
    if (!isLoading) return;
    focusMovedOutside.current = false;
    const trackFocus = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || target === document.body) return;
      focusMovedOutside.current =
        !containerRef.current?.contains(target);
    };
    document.addEventListener("focusin", trackFocus, true);
    return () => document.removeEventListener("focusin", trackFocus, true);
  }, [isLoading]);

  useEffect(() => {
    const previous = previousState.current;
    const modeChanged = previous.mode !== mode;
    const loadingSettled = previous.loading && !isLoading;
    previousState.current = { mode, loading: isLoading };
    if (!modeChanged && !loadingSettled) return;
    if (focusMovedOutside.current) {
      focusMovedOutside.current = false;
      return;
    }

    const active = document.activeElement;
    const activeWithin = active instanceof Node &&
      containerRef.current?.contains(active);
    if (active !== document.body && !activeWithin) return;

    const target = mode === "remask" ? remaskRef.current : revealRef.current;
    if (target && containerRef.current?.contains(target)) {
      target.focus();
    }
  }, [isLoading, mode]);

  return (
    <div ref={containerRef} className="shrink-0">
      {mode === "remask" ? (
        <Button
          ref={remaskRef}
          type="button"
          variant="outline"
          className="min-h-11"
          onClick={onRemask}
          aria-label={`重新遮挡${kindLabel}，尾号 ${last4}`}
        >
          <EyeOff aria-hidden />
          重新遮挡
        </Button>
      ) : (
        <Button
          ref={revealRef}
          type="button"
          variant="outline"
          className="min-h-11"
          disabled={state?.loading}
          onClick={onReveal}
          aria-label={
            state?.loading
              ? `正在读取完整${kindLabel}，尾号 ${last4}`
              : `查看完整${kindLabel}，尾号 ${last4}`
          }
        >
          {state?.loading ? (
            <LoaderCircle className="animate-spin" aria-hidden />
          ) : (
            <Eye aria-hidden />
          )}
          {state?.loading ? "读取中" : `查看完整${kindLabel}`}
        </Button>
      )}
    </div>
  );
}
