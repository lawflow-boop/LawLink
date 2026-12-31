import { expect, it } from "vitest";
import { wrongPurpose, unsuitableReceipt } from "@/lib/service-events/companion-evidence";
import { parseCompanionMarker } from "@/lib/service-events/companion-checklist";
import { buildMatterNodes } from "@/lib/matters/nodes";
it("核验岗位和手续种类必须一致", () => {
  expect(parseCompanionMarker("[配套待办:APPEAL_FEE|gate=HANDLER_RECEIPT|source=DEADLINE:d1]")).toBeNull();
});
it("过滤明确不相关的支出，不限制真实诉讼费", () => {
  expect(wrongPurpose("APPEAL_FEE", "交通费")).toBe(true);
  expect(wrongPurpose("APPEAL_FEE", "诉讼费")).toBe(false);
});
it("排除历史版本和待盖章件", () => {
  const file = { name: "电子回执", isLatest: true, status: "DRAFT", category: "OTHER" };
  expect(unsuitableReceipt(file)).toBe(false);
  expect(unsuitableReceipt({ ...file, isLatest: false })).toBe(true);
  expect(unsuitableReceipt({ ...file, name: "待盖章" })).toBe(true);
});
it("历史续封回执继续独立跟踪，不占用新轮次", () => {
  const at = new Date();
  const { open } = buildMatterNodes({
    procedures: [],
    userName: () => null,
    tasks: [
      {
        id: "t",
        title: "旧回执",
        description:
          "[配套待办:RENEWAL_RECEIPT|gate=HANDLER_RECEIPT|source=PRESERVATION_PROPERTY:p]\n[历史轮次:2026-12-20]",
        completed: false,
        completedAt: null,
        dueAt: at,
        priority: 1,
        assigneeId: null,
      },
    ],
    preservationCases: [
      {
        targets: [
          {
            name: "测试",
            properties: [
              {
                id: "p",
                propertyType: "BANK_DEPOSIT",
                propertyDetail: null,
                expiryDate: at,
                status: "RENEWED",
              },
            ],
          },
        ],
      },
    ],
  });
  expect(open).toHaveLength(2);
  expect(open.find((n) => n.id === "p")?.companions.every((x) => x.state === "NONE")).toBe(true);
});
