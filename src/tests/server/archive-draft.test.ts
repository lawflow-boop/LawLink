// @vitest-environment node
import { expect, it } from "vitest";
import { restoreDraft } from "@/server/archive/drafts";
import type { ArchiveFile } from "@/lib/archive/matching";
import { draftSchema } from "@/server/archive/schemas";
import { archiveForm } from "@/server/archive/forms";
import PizZip from "pizzip";
const id = "cm00000000000000000000002";
const doc = { id, isLatest: true, sha256: "original", version: 1 } as ArchiveFile;
const draft = {
  status: "CLOSED",
  assignments: { judgment: [id] },
  versions: { [id]: "1-original" },
  order: [id],
  details: {
    summary: "说明",
    closedReason: "OTHER",
    completedAt: "2026-01-01",
    judgmentSummary: "",
    itemNotes: {},
    manualNotes: {},
    itemStatuses: {},
    change: { kind: "ADD", reason: "", target: "" },
  },
  verification: { fingerprint: "a".repeat(64), manualChecks: { catalog: true } },
  forceWithMissing: true,
};
it("恢复目录和本人的核验，不恢复例外申请", () => {
  const restored = restoreDraft(draft, [doc], true, true, "CLOSED");
  expect(restored?.verification).toEqual(draft.verification);
  expect(restored?.order).toEqual([id]);
  expect(draftSchema.parse(draft)).not.toHaveProperty("forceWithMissing");
});
it.each([[], [{ ...doc, isLatest: false }], [{ ...doc, version: 2 }], [{ ...doc, sha256: "changed" }]])(
  "失效材料不再入选 %j",
  (...files) => {
    const restored = restoreDraft(draft, files, true, true, "CLOSED");
    expect(restored?.skipped).toBe(1);
    expect(restored?.order).toEqual([]);
    expect(restored?.assignments.judgment).toEqual([]);
    expect(restored?.verification).toBeUndefined();
  },
);
it("协助整理不读结案意见，换人及状态变化不能继承核验", () => {
  expect(restoreDraft(draft, [doc], false, false, "CLOSED")?.details).toBeUndefined();
  expect(restoreDraft(draft, [doc], false, true, "CLOSED")?.verification).toBeUndefined();
  expect(restoreDraft(draft, [doc], true, true, "ARCHIVED")?.verification).toBeUndefined();
  expect(restoreDraft({ submitted: true }, [doc], true, true, "CLOSED")).toBeNull();
});
it("同一批次重复生成的说明保持一致", async () => {
  const build = () => archiveForm("补充说明", ["补充原因　新增材料"], new Date("2026-12-27"));
  const bytes = await build();
  expect(new PizZip(bytes).file("word/document.xml")?.asText()).toContain("新增材料");
  expect(bytes.equals(await build())).toBe(true);
});
