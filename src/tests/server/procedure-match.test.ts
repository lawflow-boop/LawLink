// @vitest-environment node
// 法院来件事项的程序归属纯函数（2026-12-23 P2-8）：
// 案号归一（全角/空白/大小写）、完整案号匹配、空案号与空输入边界。
import { describe, expect, it } from "vitest";
import { normalizeCaseNumber, matchProceduresByCaseNumber } from "@/lib/sms/procedure-match";

describe("normalizeCaseNumber", () => {
  it("全角括号与数字转半角、去空白、小写", () => {
    expect(normalizeCaseNumber("（２０２６）粤０１民初１００号")).toBe("(2026)粤01民初100号");
    expect(normalizeCaseNumber("（2026）沪01民初1号")).toBe("(2026)沪01民初1号");
    expect(normalizeCaseNumber(" (2026) 粤01民初100号 ")).toBe("(2026)粤01民初100号");
  });
  it("全角 ideographic space 去除", () => {
    expect(normalizeCaseNumber("（2026）粤　01　民初100号")).toBe("(2026)粤01民初100号");
  });
  it("空串恒等", () => {
    expect(normalizeCaseNumber("")).toBe("");
  });
});

describe("matchProceduresByCaseNumber", () => {
  const procs = [
    { id: "p1", caseNumber: "（2026）粤01民初100号" },
    { id: "p2", caseNumber: "（2026）粤01民初200号" },
    { id: "p3", caseNumber: null }
  ];
  it("唯一命中：文书案号等于第二程序", () => {
    expect(matchProceduresByCaseNumber(procs, ["（2026）粤01民初200号"])).toEqual([procs[1]]);
  });
  it("全角/半角差异不影响匹配", () => {
    expect(matchProceduresByCaseNumber(procs, ["（２０２６）粤０１民初１００号"])).toEqual([procs[0]]);
  });
  it("缺年份的短案号不得作为唯一程序依据", () => {
    const short = [{ id: "s1", caseNumber: "粤01民初100号" }];
    expect(matchProceduresByCaseNumber(short, ["（2026）粤01民初100号"])).toEqual([]);
  });
  it("多命中返回全部（调用方判歧义）", () => {
    expect(matchProceduresByCaseNumber(procs, ["（2026）粤01民初100号", "（2026）粤01民初200号"])).toHaveLength(2);
  });
  it("零命中返回空", () => {
    expect(matchProceduresByCaseNumber(procs, ["（2026）京01民初999号"])).toEqual([]);
  });
  it("空案号输入返回空；null 案号程序不参与匹配", () => {
    expect(matchProceduresByCaseNumber(procs, [])).toEqual([]);
    expect(matchProceduresByCaseNumber([{ id: "x", caseNumber: null }], ["（2026）粤01民初100号"])).toEqual([]);
  });
});