"use client";

import { useState, useTransition } from "react";
import {
  Scale,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Trash2,
  ExternalLink
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  saveYuandianSettingsAction,
  clearYuandianKeyAction,
  testYuandianConnection
} from "@/server/settings/yuandian-actions";
import { confirmDialog } from "@/components/patterns/confirm-dialog";
import { actionErrorMessage } from "@/lib/action-error";

type Initial = {
  configured: boolean;
  baseUrl: string;
  apiKeyMasked: string;
};

export function YuandianSettingsForm({
  initial,
  defaults
}: {
  initial: Initial;
  defaults: { baseUrl: string };
}) {
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState(initial.baseUrl || defaults.baseUrl);
  const [pending, startTransition] = useTransition();
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);

  const save = () => {
    startTransition(async () => {
      try {
        await saveYuandianSettingsAction({ apiKey, baseUrl });
        toast.success("元典配置已保存");
        setApiKey("");
      } catch (e) {
        toast.error(e instanceof Error ? actionErrorMessage(e) : "保存失败");
      }
    });
  };

  const clearKey = async () => {
    if (!(await confirmDialog({ title: "清除元典 API key？", description: "企业信息匹配将停止工作。", confirmText: "清除", danger: true }))) return;
    startTransition(async () => {
      try {
        await clearYuandianKeyAction({ confirm: true });
        toast.success("元典 API key 已清除");
      } catch (e) {
        toast.error(e instanceof Error ? actionErrorMessage(e) : "失败");
      }
    });
  };

  const runTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await testYuandianConnection();
      setTestResult({ ok: res.ok, msg: res.message ?? "" });
    } catch (e) {
      setTestResult({ ok: false, msg: e instanceof Error ? actionErrorMessage(e) : "网络错误" });
    } finally {
      setTesting(false);
    }
  };

  return (
    <section className="ll-surface rounded-lg border border-border p-5">
      <header className="mb-3 flex items-center gap-2">
        <Scale className="h-4 w-4 text-primary" strokeWidth={1.8} />
        <h2 className="text-[14px] font-semibold">元典开放平台 API</h2>
        {initial.configured && (
          <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-[var(--green-bg)] px-2 py-0.5 text-[10px] text-[var(--green)]">
            <CheckCircle2 className="h-3 w-3" /> 已配置
          </span>
        )}
      </header>

      <p className="mb-4 text-[12px] text-muted-foreground">
        元典开放平台（chineselaw.com）API，配置后启用：
        <span className="text-foreground/85"> 客户 / 当事人名称的企业信息匹配与回填</span>。
        按次计费（企业搜索 1 积分/次，企业详情 10 积分/次）。
      </p>

      <div className="space-y-3">
        <div>
          <Label className="text-[11px]">
            接口密钥（API Key）
            {initial.configured && (
              <span className="ml-2 font-mono text-[10px] text-muted-foreground">
                当前：{initial.apiKeyMasked}（留空保留原值）
              </span>
            )}
          </Label>
          <Input
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={initial.configured ? "如需更换粘贴新 key" : "粘贴元典 API key"}
            className="mt-1 font-mono"
            autoComplete="off"
          />
        </div>

        <div>
          <Label className="text-[11px]">接口地址（Base URL）</Label>
          <Input
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder={defaults.baseUrl}
            className="mt-1 font-mono text-[12px]"
          />
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button onClick={save} disabled={pending} className="gap-1.5">
          {pending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          保存配置
        </Button>
        <Button
          variant="outline"
          onClick={runTest}
          disabled={testing || !initial.configured}
          className="gap-1.5"
        >
          {testing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          测试连接（扣 1 积分）
        </Button>
        {initial.configured && (
          <Button
            variant="ghost"
            onClick={clearKey}
            disabled={pending}
            className="ml-auto gap-1 text-destructive"
          >
            <Trash2 className="h-3 w-3" />
            清除密钥
          </Button>
        )}
      </div>

      {testResult && (
        <div
          className={
            "mt-3 flex items-start gap-2 rounded-md border p-3 text-[12px] " +
            (testResult.ok
              ? "border-[var(--green-line)] bg-[var(--green-bg)] text-[var(--green)]"
              : "border-destructive/30 bg-destructive/10 text-destructive")
          }
        >
          {testResult.ok ? (
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          ) : (
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          )}
          <span>{testResult.msg}</span>
        </div>
      )}

      <p className="mt-4 text-[11px] text-muted-foreground">
        申请密钥：
        <a
          href="https://open.chineselaw.com"
          target="_blank"
          rel="noreferrer"
          className="ml-1 inline-flex items-center gap-1 text-primary hover:underline"
        >
          元典开放平台
          <ExternalLink className="h-3 w-3" />
        </a>
      </p>
    </section>
  );
}
