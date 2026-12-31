import { Metadata } from "next";
import { Suspense } from "react";
import { Loader2 } from "lucide-react";
import { getFirmProfile } from "@/server/settings/firm-profile";
import { LoginForm } from "./login-form";

export const metadata: Metadata = {
  title: "登录 — LawLink"
};

/** 墨案 01 效果图：左侧深墨品牌面板 + 右侧表单面板，全屏分栏 */
export default async function LoginPage() {
  const profile = await getFirmProfile().catch(() => null);
  const firmName = profile?.firmName && profile.firmName !== "LawLink" ? profile.firmName : null;

  return (
    <div className="mo-login">
      <div className="login">
        <div className="brand-panel">
          <div className="bp-brand">
            <div className="bp-mark">
              <svg width="19" height="19" viewBox="0 0 16 16" fill="none" aria-hidden>
                <rect x="3" y="2.6" width="2.7" height="10.8" rx="1.1" fill="#fff" />
                <rect x="8.4" y="2.6" width="2.7" height="10.8" rx="1.1" fill="#fff" />
                <rect x="3" y="6.8" width="8.1" height="2.4" rx="1.1" fill="#00A6A6" />
              </svg>
            </div>
            <div>
              <div className="bp-name">LawLink</div>
              <div className="bp-sub">律所业务工作台</div>
            </div>
          </div>

          <div className="bp-hero">
            <h1 className="bp-title">事有经纬，案有始终。</h1>
            <p className="bp-desc">{firmName ?? "LawLink"} · 业务工作台</p>
          </div>
          <svg className="oa-lines" viewBox="0 0 640 400" aria-hidden="true" fill="none">
            {Array.from({ length: 32 }, (_, i) => (
              <path key={i} d={`M-40 ${i * 11 + 90} Q200 ${i * 4 - 50} 340 ${i * 10 + 120} T710 ${i * 4 + 80}`} />
            ))}
          </svg>
          <div className="bp-foot">
            <span>自部署 · 单所实例 · 数据自托管</span>
            <span>MIT License</span>
          </div>
        </div>

        <div className="form-panel">
          <div className="fp-body">
            <h2 className="fp-title">登录 LawLink</h2>
            <p className="fp-sub">使用你的工作账号进入本所工作台</p>
            <Suspense fallback={<LoginFallback />}>
              <LoginForm />
            </Suspense>
            <div className="fp-protect">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
                <path d="M12 3l7 4v5c0 4.4-3 8-7 9-4-1-7-4.6-7-9V7z" />
                <path d="M12 11v4M12 8h.01" />
              </svg>
              <span>登录保护已开启：连续 5 次失败将临时锁定 15 分钟；管理员可要求两步验证。</span>
            </div>
          </div>
          <div className="fp-foot">
            遇到登录问题请联系所内管理员<span className="sep">·</span>登录行为将被记录审计
          </div>
        </div>
      </div>
    </div>
  );
}

function LoginFallback() {
  return (
    <div className="flex h-56 items-center justify-center text-[var(--t-muted)]">
      <Loader2 className="h-4 w-4 animate-spin" />
    </div>
  );
}
