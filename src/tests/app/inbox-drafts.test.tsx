import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { InboxView } from "@/app/(app)/inbox/_components/inbox-view";
import type { SmsRow } from "@/app/(app)/inbox/_components/sms-types";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("@/components/layout/topbar-action", () => ({ useTopbarAction: vi.fn() }));
vi.mock("@/server/sms/actions", () => ({}));
vi.mock("@/server/sms/confirm-actions", () => ({}));
vi.mock("@/app/(app)/inbox/_components/sms-paste-dialog", () => ({ SmsPasteDialog: () => null }));
vi.mock("@/app/(app)/inbox/_components/sms-actions-dialogs", () => ({
  BackfillCaseNumberDialog: () => null,
  GenerateHearingDialog: () => null,
  GenerateDeadlineDialog: () => null,
}));
vi.mock("@/components/matters/source-service-event-dialog", () => ({ SourceServiceEventDialog: () => null }));
afterEach(cleanup);

function sample(id: string) {
  return {
    id,
    smsType: "HEARING_NOTICE",
    rawText: "开庭来件" + id,
    receivedAt: new Date("2026-12-01"),
    parsedJson: { court: "示范法院" + id, summary: "摘要" + id, caseNumbers: ["示例案号" + id] },
    receivedBy: { id: "u1", name: "测试人员" },
    inboundFiles: [],
    suggestions: [],
    matchedMatter: null,
    processed: false,
  } as unknown as SmsRow;
}
const note = () => screen.getByRole("textbox", { name: "来件处理说明" });
const filter = (value: string) =>
  fireEvent.change(screen.getByLabelText("筛选法院来件"), { target: { value } });

it("筛选无结果或切换队列后，来件说明仍按短信分别保存", () => {
  render(
    <InboxView unprocessed={[sample("甲"), sample("乙")]} needsManual={[]} processed={[]} matters={[]} />,
  );
  fireEvent.change(note(), { target: { value: "甲的说明" } });
  filter("无结果");
  expect(screen.getByText(/没有匹配的来件/)).toBeVisible();
  filter("示范法院乙");
  expect(note()).toHaveValue("");
  fireEvent.change(note(), { target: { value: "乙的说明" } });
  fireEvent.click(screen.getByRole("button", { name: /^已处理/ }));
  fireEvent.click(screen.getByRole("button", { name: /^待处理/ }));
  filter("示例案号甲");
  expect(note()).toHaveValue("甲的说明");
  filter("摘要乙");
  expect(note()).toHaveValue("乙的说明");
});

it("多程序建议在筛选后保留选择，程序失效时恢复为待指定", () => {
  const procedures = ["甲", "乙"].map((id) => ({
    id,
    type: "FIRST_INSTANCE" as const,
    customLabel: "程序" + id,
    caseNumber: null,
  }));
  const sms = sample("甲");
  sms.matchedMatter = { id: "m", internalCode: "LL-1", title: "演示案", procedures };
  sms.suggestions = [
    {
      id: "s",
      kind: "HEARING",
      status: "PENDING",
      suggestedValue: "开庭",
      fieldKey: null,
      currentValue: null,
      sourcePage: null,
      sourceExcerpt: null,
      payload: {},
      fileId: "file",
    },
  ];
  const view = () => <InboxView unprocessed={[sms]} needsManual={[]} processed={[]} matters={[]} />;
  const { rerender } = render(view());
  const accept = () => screen.getByRole("button", { name: "核对并采用" });
  expect(accept()).toBeDisabled();
  fireEvent.click(screen.getByLabelText("选择程序"));
  fireEvent.click(screen.getByRole("option", { name: /程序甲/ }));
  filter("无匹配结果");
  filter("");
  expect(screen.getByLabelText("选择程序")).toHaveTextContent("程序甲");
  expect(accept()).toBeEnabled();
  sms.matchedMatter.procedures = [procedures[1], { ...procedures[0], id: "丙", customLabel: "程序丙" }];
  rerender(view());
  expect(accept()).toBeDisabled();
  expect(screen.getByLabelText("选择程序")).not.toHaveTextContent("程序甲");
});
