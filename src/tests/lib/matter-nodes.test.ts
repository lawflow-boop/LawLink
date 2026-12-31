import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildFollowups } from "@/lib/matters/followups";
import { buildMatterNodes, overdueNodeCount, type NodeProcedure, type NodeTask } from "@/lib/matters/nodes";
import { formatCompanionDescription } from "@/lib/service-events/companion-checklist";

const sh = (day: string, time = "00:00") => new Date(`${day}T${time}:00+08:00`);
const userName = (id: string) => ({ u1: "叶律师" })[id] ?? null;

type Deadline = NodeProcedure["deadlines"][number];
const deadline = (over: Partial<Deadline> = {}): Deadline => ({
  id: "d1", title: "上诉期届满", category: "APPEAL", dueAt: sh("2026-12-31"), basis: "判决书 2026-12-16 送达",
  completed: false, completedAt: null, confirmStatus: "CONFIRMED", ...over
});
const task = (over: Partial<NodeTask> = {}): NodeTask => ({
  id: "t1", title: "领取材料", description: null, dueAt: sh("2026-12-28"), completed: false, completedAt: null, priority: 0, assigneeId: "u1", ...over
});
const companion = (code: "APPEAL_SEAL" | "APPEAL_FEE", over: Partial<NodeTask> = {}) =>
  task({
    description: formatCompanionDescription({ code, gate: code === "APPEAL_SEAL" ? "SEAL_BACKFILL" : "FINANCE_PAYMENT", sourceType: "DEADLINE", sourceId: "d1", guide: "说明" }),
    ...over
  });
const procedure = (over: Partial<NodeProcedure> = {}): NodeProcedure => ({ id: "p1", label: "一审", deadlines: [deadline()], hearings: [], ...over });
const build = (input: Partial<Parameters<typeof buildMatterNodes>[0]>) => buildMatterNodes({ procedures: [], tasks: [], preservationCases: [], userName, ...input });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(sh("2026-12-26", "10:00"));
});
afterEach(() => vi.useRealTimers());

describe("案件节点清单", () => {
  it("到点未核销的开庭保留在待办，已关闭与已取消的开庭不重复显示", () => {
    const hearings = ["OPEN", "DONE", "CANCELLED"].map(state => ({
      id: state, room: null, address: null, title: "开庭", startsAt: sh("2026-12-25", "09:00"),
      responsibility: { id: "work-" + state, state }
    }));
    const procedures = [procedure({ deadlines: [], hearings })];
    const { open, settledCount } = build({ procedures });
    expect(open).toMatchObject([{ key: "hearing-OPEN", reviewWorkId: "work-OPEN" }]);
    expect(settledCount).toBe(0);
    expect(overdueNodeCount(open)).toBe(0);
    expect(buildFollowups({ procedures, tasks: [], events: [], notes: [], expresses: [], userName })).toEqual([]);
  });

  it("取消不能认作核验，重新安排后展示新待办", () => {
    const cancelled = companion("APPEAL_FEE",{completed:true,completedAt:new Date(),responsibility:{state:"CANCELLED"}});
    const state = (tasks: NodeTask[]) => build({procedures:[procedure()],tasks}).open[0].companions.find(c=>c.code==="APPEAL_FEE");
    expect(state([cancelled])).toMatchObject({state:"CANCELLED",taskId:null});
    expect(state([cancelled,companion("APPEAL_FEE",{id:"t2"})])).toMatchObject({state:"OPEN",taskId:"t2"});
  });
  it("已确认但因送达变化需要复核的期限显示提示", () => {
    const result=build({procedures:[procedure({deadlines:[deadline({calc:{recheck:{reason:"更正"}}})]})]});
    expect(result.open[0].meta).toContain("期限待复核");
  });

  it("期限、开庭、保全与任务合成一张表，按时间排序，无日期的任务排最后", () => {
    const { open } = build({
      procedures: [procedure({ hearings: [{ id: "h1", title: "第一次开庭", room: "第三法庭", address: null, startsAt: sh("2026-12-27", "09:30") }] })],
      tasks: [task({ id: "t2", dueAt: null }), task()],
      preservationCases: [{ targets: [{ name: "恒昇置业", properties: [{ id: "x1", propertyType: "BANK_DEPOSIT", propertyDetail: null, expiryDate: sh("2027-02-10"), status: "ACTIVE" }] }] }]
    });
    expect(open.map((node) => node.key)).toEqual(["hearing-h1", "task-t1", "deadline-d1", "preservation-x1", "task-t2"]);
    expect(open.map((node) => node.days)).toEqual([1, 2, 5, 46, null]);
  });

  it("覆盖全部已委托程序：已结程序的未办结期限不隐藏，并标明所属程序", () => {
    const { open } = build({
      procedures: [procedure(), procedure({ id: "p2", label: "执行", deadlines: [deadline({ id: "d2", category: "ENFORCEMENT", dueAt: sh("2027-01-20") })] })]
    });
    expect(open.map((node) => node.procedureLabel)).toEqual(["一审", "执行"]);
  });

  it("配套手续按未安排、办理中、已完成显示，且不再单独成行", () => {
    const { open } = build({
      procedures: [procedure()],
      tasks: [companion("APPEAL_SEAL", { id: "c1" }), companion("APPEAL_FEE", { id: "c2", completed: true, completedAt: sh("2026-12-25") })]
    });
    expect(open).toHaveLength(1);
    expect(open[0].companions.map(({ code, state, taskId }) => [code, state, taskId])).toEqual([
      ["APPEAL_SEAL", "OPEN", "c1"],
      ["APPEAL_FEE", "DONE", null],
      ["APPEAL_RECEIPT", "NONE", null]
    ]);
  });

  it("同一手续重复安排时，以未关闭的一条为准", () => {
    const { open } = build({
      procedures: [procedure()],
      tasks: [companion("APPEAL_SEAL", { id: "old", completed: true, completedAt: sh("2026-12-20") }), companion("APPEAL_SEAL", { id: "new" })]
    });
    expect(open[0].companions[0]).toMatchObject({ state: "OPEN", taskId: "new" });
  });

  it("节点已办结而配套待办未关闭时单独成行，不外露内部标记", () => {
    const { open, settledCount } = build({
      procedures: [procedure({ deadlines: [deadline({ completed: true, completedAt: sh("2026-12-24") })] })],
      tasks: [companion("APPEAL_SEAL", { id: "c1", title: "申请上诉文书用章" })]
    });
    expect(settledCount).toBe(1);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ kind: "task", companion: { gate: "SEAL_BACKFILL" }, meta: "负责人 叶律师" });
  });

  it("已解除或已到期的保全不进清单；逾期数只计期限与任务", () => {
    const property = { propertyType: "BANK_DEPOSIT" as const, propertyDetail: null, expiryDate: sh("2026-12-01") };
    const { open } = build({
      procedures: [procedure({ deadlines: [deadline({ dueAt: sh("2026-12-20") })] })],
      tasks: [task({ dueAt: sh("2026-12-25") })],
      preservationCases: [{ targets: [{ name: "甲", properties: [{ ...property, id: "a", status: "ACTIVE" }, { ...property, id: "b", status: "LIFTED" }, { ...property, id: "c", status: "EXPIRED" }] }] }]
    });
    expect(open.filter((node) => node.kind === "preservation").map((node) => node.id)).toEqual(["a"]);
    expect(overdueNodeCount(open)).toBe(2);
  });
});

describe("跟进记录", () => {
  it("沟通、法院联系、已处置事项、快递与系统事件按时间倒序合并", () => {
    const items = buildFollowups({
      procedures: [procedure({ deadlines: [deadline({ completed: true, completedAt: sh("2026-12-24") }), deadline({ id: "d2" })], hearings: [{ id: "h1", title: "第一次开庭", room: null, address: null, startsAt: sh("2026-11-20", "09:30") }] })],
      tasks: [task({ completed: true, completedAt: sh("2026-12-23") }), task({ id: "t2" })],
      notes: [
        { id: "n1", channel: "COURT", withWhom: "书记员", occurredAt: sh("2026-12-22"), content: "确认地址", author: { name: "叶律师" } },
        { id: "n2", channel: "PHONE", withWhom: null, occurredAt: sh("2026-12-21"), content: "告知期限", author: { name: "叶律师" } }
      ],
      events: [{ id: "s1", eventType: "SERVICE_EVENT_REGISTERED", title: "文书签收", content: null, occurredAt: sh("2026-12-19") }, { id: "e1", title: "案件已创建（来自 Intake）", content: null, occurredAt: sh("2026-01-20") }],
      expresses: [{ id: "x1", trackingNo: "SF1", direction: "OUTBOUND", purpose: "寄证据", lastState: null, createdAt: sh("2026-12-20") }],
      userName
    });
    expect(items.at(-1)?.title).toBe("案件已创建（来自收案）");
    expect(items.map((item) => [item.key, item.kind])).toEqual([
      ["deadline-d1", "settled"], ["task-t1", "settled"], ["note-n1", "court"], ["note-n2", "talk"], ["express-x1", "express"], ["event-s1", "service"], ["hearing-h1", "settled"], ["event-e1", "system"]
    ]);
  });
});
