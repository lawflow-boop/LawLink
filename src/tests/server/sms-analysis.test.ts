// @vitest-environment node
// B2 阅读分析管道回归：AI 未配置降级 NEEDS_OCR（不显示为分析成功）、
// AI 输出结构化落建议、拒绝过的建议不重复弹回。
import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, ai, ocr, docAccess, crypto } = vi.hoisted(() => ({
  db: {
    smsInboundFile: { findUnique: vi.fn(), update: vi.fn() },
    smsSuggestion: { findFirst: vi.fn(), create: vi.fn(), findMany: vi.fn() },
    matterProcedure: { findFirst: vi.fn(), findMany: vi.fn() },
    document: { findUnique: vi.fn() }
  },
  ai: { aiChat: vi.fn() },
  ocr: { recognizeText: vi.fn() },
  docAccess: { canReadDocument: vi.fn() },
  crypto: { decryptBuffer: vi.fn() }
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/ai/client", () => ({ aiChat: ai.aiChat, AiNotConfiguredError: class extends Error { constructor() { super("AI 未配置，请先到 管理后台 → AI 与元典 填写 API key"); this.name = "AiNotConfiguredError"; } } }));
vi.mock("@/server/ocr/provider", () => ({ recognizeText: ocr.recognizeText, OcrNotConfiguredError: class extends Error { constructor(m: string) { super(m); this.name = "OcrNotConfiguredError"; } } }));
vi.mock("@/lib/storage", () => ({ storage: { readFile: vi.fn(async () => Buffer.from("第1页内容\f第2页内容")), writeFile: vi.fn(async () => "k") } }));
vi.mock("@/lib/documents/text-extraction", () => ({
  extractDocumentTextLayer: vi.fn(async () => ({ text: "第1页内容\f第2页内容", pageCount: 2, source: "PDF_TEXT" })),
  NoTextLayerError: class extends Error {},
  UnsupportedTextExtraction: class extends Error {}
}));
vi.mock("@/lib/approvals/documents", () => ({ canReadDocument: docAccess.canReadDocument }));
vi.mock("@/lib/storage/crypto", () => ({ decryptBuffer: crypto.decryptBuffer }));

import { analyzeInboundFile, analyzeDocumentText } from "@/server/sms/analysis";
import { AiNotConfiguredError } from "@/lib/ai/client";

const FILE = { id: "f1", smsId: "s1", storageKey: "k", mimeType: "application/pdf", displayName: null, originalName: "传票.pdf", downloadedById: "u1", state: "FILED", sms: { id: "s1", receivedById: "recipient", matchedMatterId: null, smsType: "HEARING_NOTICE", parsedJson: {} } };

beforeEach(() => {
  vi.resetAllMocks();
  db.smsInboundFile.findUnique.mockResolvedValue(FILE);
  db.smsInboundFile.update.mockResolvedValue({});
  db.smsSuggestion.findFirst.mockResolvedValue(null);
  db.smsSuggestion.create.mockResolvedValue({});
  db.matterProcedure.findMany.mockResolvedValue([]);
  global.fetch = vi.fn();
});

describe("B2 阅读分析管道", () => {
  it("AI 未配置时文件降级 NEEDS_OCR，不显示为分析成功", async () => {
    ai.aiChat.mockRejectedValue(new AiNotConfiguredError());
    const res = await analyzeInboundFile("f1");
    expect(res.state).toBe("NEEDS_OCR");
    const update = db.smsInboundFile.update.mock.calls.at(-1)![0]; // 末笔为终态写入（首笔是 ANALYZING 占位）
    expect(update.data.analysisState).toBe("NEEDS_OCR");
    expect(update.data.analysisError).toContain("AI 未配置");
  });

  it("AI 结构化输出落建议：文书分类 + 未匹配案号提出归属 + 开庭/期限事项", async () => {
    ai.aiChat.mockResolvedValue({ content: JSON.stringify({
      docType: "传票", suggestedName: "传票-张三案.pdf",
      fields: [{ key: "caseNumber", value: "（2026）沪01民初1号", page: 1, excerpt: "案号（2026）沪01民初1号" }],
      events: [
        { kind: "HEARING", title: "开庭", dateText: "2026-10-20", timeText: "09:30" },
        { kind: "DEADLINE", title: "举证期限", dateText: "2026-10-10" }
      ],
      caseNumbers: ["（2026）沪01民初1号"], court: "上海市第一中级人民法院"
    }) });
    db.matterProcedure.findMany.mockResolvedValue([{ id: "p1", matterId: "m1", matter: { internalCode: "A-1", title: "张三案" } }]);
    const res = await analyzeInboundFile("f1");
    expect(res.state).toBe("ANALYZED");
    expect(res.suggestionCount).toBe(4); // DOC_TYPE + MATTER_MATCH + HEARING + DEADLINE（未匹配案件无 FIELD_CHANGE 可比）
    const kinds = db.smsSuggestion.create.mock.calls.map(c => c[0].data.kind);
    expect(kinds).toContain("MATTER_MATCH");
    expect(db.matterProcedure.findMany.mock.calls[0][0].where.matter).toEqual({
      deletedAt: null, OR: [{ ownerId: "recipient" }, { members: { some: { userId: "recipient" } } }]
    });
    expect(kinds).toContain("HEARING");
    expect(kinds).toContain("DEADLINE");
  });

  it("拒绝过/已存在的同内容建议不重复创建", async () => {
    ai.aiChat.mockResolvedValue({ content: JSON.stringify({ docType: "传票", fields: [], events: [{ kind: "HEARING", title: "开庭", dateText: "2026-10-20" }], caseNumbers: [] }) });
    db.smsSuggestion.findFirst.mockResolvedValue({ id: "old", status: "REJECTED" });
    const res = await analyzeInboundFile("f1");
    expect(res.state).toBe("ANALYZED");
    expect(db.smsSuggestion.create).not.toHaveBeenCalled();
  });

  it("AI 输出垃圾文本时标 FAILED 并保留错误信息", async () => {
    ai.aiChat.mockResolvedValue({ content: "这不是 JSON" });
    const res = await analyzeInboundFile("f1");
    expect(res.state).toBe("FAILED");
  });

  it("analyzeDocumentText 拒绝编造：无日期事件被过滤", async () => {
    ai.aiChat.mockResolvedValue({ content: JSON.stringify({ docType: "其他", fields: [], events: [{ kind: "HEARING", title: "无日期开庭", dateText: "" }], caseNumbers: [] }) });
    const doc = await analyzeDocumentText("文本");
    expect(doc.events).toHaveLength(0);
  });

  it("P2-7：DOC_TYPE 建议登记即采纳（status ACCEPTED），不进待确认队列", async () => {
    ai.aiChat.mockResolvedValue({ content: JSON.stringify({ docType: "传票", fields: [], events: [], caseNumbers: [] }) });
    await analyzeInboundFile("f1");
    const docTypeCall = db.smsSuggestion.create.mock.calls.find((c: any[]) => c[0].data.kind === "DOC_TYPE");
    expect(docTypeCall![0].data).toMatchObject({ status: "ACCEPTED" });
    expect(docTypeCall![0].data.decidedAt).toBeInstanceOf(Date);
  });

  it("P2-8：事项建议载荷随带文书案号（确认时按案号选程序）", async () => {
    ai.aiChat.mockResolvedValue({ content: JSON.stringify({
      docType: "传票", fields: [],
      events: [{ kind: "HEARING", title: "开庭", dateText: "2026-10-20", timeText: "09:30" }],
      caseNumbers: ["（2026）沪01民初1号"]
    }) });
    await analyzeInboundFile("f1");
    const hearingCall = db.smsSuggestion.create.mock.calls.find((c: any[]) => c[0].data.kind === "HEARING");
    expect(hearingCall![0].data.payload).toMatchObject({ caseNumbers: ["（2026）沪01民初1号"] });
  });

  it("P1-04：已入卷加密文件经文档存储解密后正常分析", async () => {
    const filedFile = { ...FILE, documentId: "d1", storageKey: "", sms: { ...FILE.sms, receivedById: "u1" } };
    db.smsInboundFile.findUnique.mockResolvedValue(filedFile);
    db.document.findUnique.mockResolvedValue({ id: "d1", deletedAt: null, path: "matter/d1.enc", encrypted: true, iv: "iv1", authTag: "tag1", mimeType: "application/pdf" });
    docAccess.canReadDocument.mockResolvedValue(true);
    crypto.decryptBuffer.mockReturnValue(Buffer.from("第1页内容\f第2页内容"));
    ai.aiChat.mockResolvedValue({ content: JSON.stringify({ docType: "传票", fields: [], events: [], caseNumbers: [] }) });
    const res = await analyzeInboundFile("f1");
    expect(res.state).toBe("ANALYZED");
    expect(crypto.decryptBuffer).toHaveBeenCalled();
    expect(docAccess.canReadDocument).toHaveBeenCalledWith("u1", expect.objectContaining({ id: "d1" }), "sms-analysis");
  });

  it("P1-04：收件人无外发资格时已入卷文件标 FAILED（不静默跳过）", async () => {
    const filedFile = { ...FILE, documentId: "d1", storageKey: "", sms: { ...FILE.sms, receivedById: "u1" } };
    db.smsInboundFile.findUnique.mockResolvedValue(filedFile);
    db.document.findUnique.mockResolvedValue({ id: "d1", deletedAt: null, path: "matter/d1.enc", encrypted: true, iv: "iv1", authTag: "tag1", mimeType: "application/pdf" });
    docAccess.canReadDocument.mockResolvedValue(false);
    const res = await analyzeInboundFile("f1");
    expect(res.state).toBe("FAILED");
    const update = db.smsInboundFile.update.mock.calls.at(-1)![0];
    expect(update.data.analysisError).toContain("无权");
  });
});
