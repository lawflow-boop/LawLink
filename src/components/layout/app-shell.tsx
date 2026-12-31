"use client";

import { useState } from "react";
import { Sidebar, type FirmBrand } from "./sidebar";
import { Topbar } from "./topbar";
import { MobileNav } from "./mobile-nav";
import { ToolsDialog } from "./tools-dialog";
import { TopbarActionProvider } from "./topbar-action";

export function AppShell({
  children,
  banner,
  firm,
  userAvatar
}: {
  children: React.ReactNode;
  /** 全局告警条（如未配置邮件外发通道），挂在顶栏与正文之间 */
  banner?: React.ReactNode;
  /** v0.42 项1: 律所品牌（名称 + 副标题 + Logo Data URL） */
  firm: FirmBrand;
  /** v0.43: 当前用户头像（服务端读最新，供顶栏显示） */
  userAvatar?: string | null;
}) {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);

  return (
    <TopbarActionProvider>
      <div className="oa-shell min-h-screen bg-[var(--bg-canvas)]">
        <Sidebar firm={firm} onOpenTools={() => setToolsOpen(true)} />
        <MobileNav open={mobileNavOpen} onOpenChange={setMobileNavOpen} firm={firm} onOpenTools={() => setToolsOpen(true)} />
        <div className="oa-body md:pl-[228px]">
          <Topbar onMobileMenuToggle={() => setMobileNavOpen(true)} userAvatar={userAvatar ?? null} />
          {banner}
          {/* 墨案 .content：20px 24px 48px，最宽 1440 */}
          <main className="mx-auto w-full max-w-[1440px] px-4 pb-10 pt-4 sm:px-6">{children}</main>
        </div>
        <ToolsDialog open={toolsOpen} onOpenChange={setToolsOpen} />
      </div>
    </TopbarActionProvider>
  );
}
