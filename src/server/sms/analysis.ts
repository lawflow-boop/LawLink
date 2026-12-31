/**
 * B2 来件阅读与建议（docs/SYSTEM-AUDIT-REMEDIATION-V3-20260920.md §5）：
 * 文件类型核验 → 文本层提取 → 无文本层时 OCR → AI 结构化分析 → 与档案比对 → 形成建议。
 *
 * 处理顺序与降级（v3 §5.1/验收 9）：AI/OCR 未配置时保存、取件与人工确认照常，
 * 文件标 NEEDS_OCR/FAILED 可见，不显示为分析成功；AI 只产出建议，不直接写案件。
 * 建议「拒绝过的重跑不重复弹回，除非来源变化」——按 (fileId, kind, fieldKey, suggestedValue)
 * 去重并保留 REJECTED 历史。
 */
import { prisma } from "@/lib/prisma";
import { storage } from "@/lib/storage";
import { decryptBuffer } from "@/lib/storage/crypto";
import { aiChat, AiNotConfiguredError } from "@/lib/ai/client";
import { extractDocumentTextLayer, NoTextLayerError, UnsupportedTextExtraction } from "@/lib/documents/text-extraction";
import { recognizeText, OcrNotConfiguredError } from "@/server/ocr/provider";
import { uniqueNoticeMatter, matchProceduresByCaseNumber, canInferProcedure } from "@/lib/sms/procedure-match";
import { matterAssociationFilter } from "@/lib/permissions";
import { canReadDocument } from "@/lib/approvals/documents";
import type { SmsSuggestionKind } from "@prisma/client";
import { ActionError } from "@/lib/action-error";

const MAX_ANALYSIS_TEXT_CHARS = 12_000;

interface AnalyzedDoc {
  docType: string;
  suggestedName: string | null;
  fields: { key: string; value: string; page?: number; excerpt?: string }[];
  events: { kind: "HEARING" | "DEADLINE"; title: string; dateText: string; timeText?: string; note?: string; page?: number; excerpt?:string; room?:string }[];
  caseNumbers: string[];
  court: string | null;
  warnings?: string[];
}

/** 文本 → AI 结构化分析（纯函数化出口便于测试；AI 未配置抛 AiNotConfiguredError） */
async function analyzePart(clipped:string,hint?:string,userId?:string):Promise<AnalyzedDoc>{
  const result = await aiChat({
    messages: [
      {
        role: "system",
        content:
          "你是法院文书结构化助手。只输出一个 JSON 对象，不要输出任何其他文字。字段：docType（文书类型，如 受理通知书/传票/举证通知书/缴费通知书/判决书/裁定书/送达回证/其他）、suggestedName（规范文件名或 null）、fields（数组，每项 {key,value,page,excerpt}，key 限 caseNumber/courtName/acceptedAt/judgeName/clerkPhone/courtRoom）、events（数组，每项 {kind:HEARING|DEADLINE,title,dateText,timeText,room,page,excerpt,note}，仅来自文书的明确安排）、caseNumbers（文书中出现的全部案号）、court（法院名称或 null）。dateText 用 YYYY-MM-DD；timeText 用 24 小时制 HH:MM（如 09:30、14:00），无法确定具体时刻则省略该字段，不要输出「9时」「14:30:00」等其他形态。无把握的值不要编造，省略该字段。kind 只能是 HEARING 或 DEADLINE。改期、取消及地点变更须在标题中明确标注。excerpt 为原文逐字摘录，page 为本段从 1 开始的页号，须与原文一致。"
      },
      { role: "user", content: `文书文本（\\f 分页，页码按出现顺序递增）：\n${clipped}${hint ? `\n\n上下文提示：${hint}` : ""}` }
    ],
    logAction: "sms-doc-analysis",
    // 第八轮体检：外发台账记发起人。后台链路无 session，取来件的收件人
    // （粘贴该短信进系统的律师）作为发起人，口径与取件/确认一致。
    userId
  });
  const json = extractJson(result.content);
  const parsed=normalizeAnalyzed(json);
  const flags:string[]=[];
  if(Array.isArray(json.events)&&json.events.length>parsed.events.length)flags.push("有无法分类、日期缺失或超出上限的事项，请人工复核");
  if(Array.isArray(json.fields)&&json.fields.length>parsed.fields.length)flags.push("部分字段未提取");
  if(Array.isArray(json.caseNumbers)&&json.caseNumbers.length>parsed.caseNumbers.length)flags.push("请核对完整案号列表");
  return {...parsed,warnings:flags};
}

export async function analyzeDocumentText(text:string,hint?:string,userId?:string):Promise<AnalyzedDoc>{
  const pages=text.split("\f");
  const parts:{start:number;end:number;text:string}[]=[];
  const warnings:string[]=[];
  for(const [index,page] of pages.entries()){
    if(!page.trim()){warnings.push(`第 ${index+1} 页无可读文本`);continue;}
    for(let at=0;at<page.length;at+=MAX_ANALYSIS_TEXT_CHARS){
      const slice=page.slice(at,at+MAX_ANALYSIS_TEXT_CHARS);
      const prev=parts.at(-1);
      if(!at && prev && prev.end===index && prev.text.length+slice.length+1<=MAX_ANALYSIS_TEXT_CHARS){
        prev.text+="\f"+slice;prev.end=index+1;
      }else parts.push({start:index+1,end:index+1,text:slice});
    }
  }
  const merged:AnalyzedDoc={docType:"其他",suggestedName:null,court:null,caseNumbers:[],fields:[],events:[]};
  let success=0;
  for(const part of parts){
    const span=part.start===part.end?`第 ${part.start} 页`:`第 ${part.start}–${part.end} 页`;
    try{
      const result=await analyzePart(part.text,hint,userId);
      success++;
      if(merged.docType==="其他")merged.docType=result.docType;
      merged.suggestedName??=result.suggestedName;
      merged.court??=result.court;
      merged.caseNumbers=[...new Set([...merged.caseNumbers,...result.caseNumbers])];
      const point=(v:{excerpt?:string;page?:number})=>{
        const chunk=part.text.split("\f");
        const hits=chunk.flatMap((s,i)=>v.excerpt&&s.includes(v.excerpt)?[i]:[]);
        const idx=hits.length===1?hits[0]:v.page&&hits.includes(v.page-1)?v.page-1:undefined;
        return {page:idx==null?undefined:part.start+idx,excerpt:idx==null?undefined:v.excerpt};
      };
      merged.fields.push(...result.fields.map(v=>({...v,...point(v)})));
      merged.events.push(...result.events.map(v=>({...v,...point(v)})));
      warnings.push(...(result.warnings??[]).map(w=>span+" "+w));
    }catch(e){
      if(e instanceof AiNotConfiguredError || parts.length===1)throw e;
      warnings.push(span+"分析失败，请重试或人工核对");
    }
  }
  if(!success)throw new ActionError("未能读取任何有效内容，请核对原件");
  return {...merged,warnings};

}

function extractJson(content: string): Record<string, unknown> {
  const start = content.indexOf("{");
  const end = content.lastIndexOf("}");
  if (start < 0 || end <= start) throw new ActionError("AI 输出不含 JSON");
  try {
    return JSON.parse(content.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    throw new ActionError("AI 输出 JSON 解析失败");
  }
}

/**
 * AI 输出上限（第八轮体检·提示词注入面）。
 *
 * 文书正文是不可信输入：伪造短信或在扫描件里嵌指令，都能让模型按攻击者的意图
 * 输出。字段写入面已由双重白名单关闭（生成侧只认 caseNumber/courtName，应用侧
 * 再校验 ["caseNumber","handlingAgency"]），但数量与长度此前无约束——一份文书
 * 可产出任意多条建议淹没确认界面，超长字符串原样进库。这里补上限。
 */
const MAX_FIELDS = 30;
const MAX_EVENTS = 20;
const MAX_CASE_NUMBERS = 20;
const MAX_TEXT_LEN = 200;
const MAX_NOTE_LEN = 500;

function normalizeAnalyzed(raw: Record<string, unknown>): AnalyzedDoc {
  const str = (v: unknown, max = MAX_TEXT_LEN) =>
    typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
  const fields = Array.isArray(raw.fields)
    ? (raw.fields as Record<string, unknown>[]).map(f => ({
        key: str(f.key) ?? "",
        value: str(f.value) ?? "",
        page: typeof f.page === "number" ? f.page : undefined,
        excerpt: str(f.excerpt) ?? undefined
      })).filter(f => f.key && f.value).slice(0, MAX_FIELDS)
    : [];
  const events = Array.isArray(raw.events)
    ? (raw.events as Record<string, unknown>[]).filter(e=>e && (e.kind==="HEARING" || e.kind==="DEADLINE")).map(e => ({
        kind: e.kind === "HEARING" ? "HEARING" as const : "DEADLINE" as const,
        title: str(e.title) ?? "法院文书事项",
        dateText: str(e.dateText) ?? "",
        timeText: str(e.timeText) ?? undefined,
        room:str(e.room)??undefined,
        page:typeof e.page==="number"?e.page:undefined,excerpt:str(e.excerpt,MAX_NOTE_LEN)??undefined,
        note: str(e.note, MAX_NOTE_LEN) ?? undefined
      })).filter(e => e.dateText || (e.kind==="HEARING" && /变更|取消|延期|改期/.test(e.title))).slice(0, MAX_EVENTS)
    : [];
  return {
    docType: str(raw.docType) ?? "其他",
    suggestedName: str(raw.suggestedName),
    fields,
    events,
    caseNumbers: Array.isArray(raw.caseNumbers) ? (raw.caseNumbers as unknown[]).map(v => str(v)).filter((v): v is string => Boolean(v)).slice(0, MAX_CASE_NUMBERS) : [],
    court: str(raw.court)
  };
}

/**
 * 分析一个来件文件并落建议（幂等入口：每个文件可重复分析，建议按内容去重）。
 * 返回分析状态；不抛中断性错误——全部失败形态落 analysisState。
 */
export async function analyzeInboundFile(fileId: string): Promise<{ state: string; suggestionCount: number }> {
  const file = await prisma.smsInboundFile.findUnique({
    where: { id: fileId },
    include: { sms: { select: { id: true, matchedMatterId: true, smsType: true, parsedJson: true, receivedById: true } } }
  });
  if (!file) throw new ActionError("来件文件不存在");

  await prisma.smsInboundFile.update({ where: { id: fileId }, data: { analysisState: "ANALYZING", analysisError: null } });
  try {
    // 入卷与阅读分别跟踪。已入卷文件（含重复送达合并行）复核外发资格后按卷宗元数据解密。
    let buffer: Buffer;
    let mimeType = file.mimeType;
    if (file.documentId) {
      const doc = await prisma.document.findUnique({ where: { id: file.documentId } });
      if (!doc || doc.deletedAt) throw new ActionError("已入卷材料不存在或已删除，无法阅读");
      if (!(await canReadDocument(file.sms.receivedById, doc, "sms-analysis"))) throw new ActionError("收件人无权将该已入卷材料外发阅读（须本案经办）");
      const stored = await storage.readFile(doc.path);
      if (doc.encrypted) {
        if (!doc.iv || !doc.authTag) throw new ActionError("已入卷材料加密元数据损坏，无法阅读");
        buffer = decryptBuffer(stored, doc.iv, doc.authTag);
      } else {
        buffer = stored;
      }
      mimeType = doc.mimeType ?? mimeType;
    } else {
      // ALREADY_DOWNLOADED 合并行 storageKey 为空串且无 documentId 时无独立内容
      if (!file.storageKey) {
        throw new ActionError("该文件为重复送达合并记录，无独立存储内容，无需分析");
      }
      buffer = await storage.readFile(file.storageKey);
    }
    let text: string;
    let pageCount: number | null = null;
    try {
      const extracted = await extractDocumentTextLayer(buffer, mimeType);
      text = extracted.text;
      pageCount = extracted.pageCount;
    } catch (err) {
      if (err instanceof NoTextLayerError) {
        const ocr = await recognizeText({ data: buffer, mimeType, hint: file.displayName ?? file.originalName, userId: file.sms.receivedById });
        text = ocr.text;
      } else if (err instanceof UnsupportedTextExtraction) {
        // 图片等非文档类型直接走 OCR
        const ocr = await recognizeText({ data: buffer, mimeType, hint: file.displayName ?? file.originalName, userId: file.sms.receivedById });
        text = ocr.text;
      } else {
        throw err;
      }
    }
    if (!text.trim()) throw new ActionError("未取得可分析文本");

    const analyzed = await analyzeDocumentText(text, `来源：法院短信来件（${file.sms.smsType}）`, file.sms.receivedById);
    const pageCountFinal = pageCount ?? countPages(text);
    if(pageCountFinal>text.split("\f").length)analyzed.warnings?.push("末尾有未提取文本的页面，须核对原件");

    await prisma.smsInboundFile.update({
      where: { id: fileId },
      data: { analysisState: "ANALYZED", analysisError:analyzed.warnings?.length?analyzed.warnings.join("；").slice(0,980):null, analyzedAt: new Date(), docType: analyzed.docType, displayName: file.displayName ?? analyzed.suggestedName ?? undefined, extractedPages: pageCountFinal }
    });

    // 建议落库：DOC_TYPE + FIELD_CHANGE（有匹配案件才有「原值→建议值」可比）+ HEARING/DEADLINE
    const created = await persistSuggestions(file.smsId, fileId, file.sms.matchedMatterId, analyzed, file.downloadedById, file.sms.receivedById);
    return { state: "ANALYZED", suggestionCount: created };
  } catch (err) {
    const message = err instanceof Error ? err.message : "分析失败";
    // AI 未配置 / OCR 未配置同属能力不可用：降级 NEEDS_OCR 可见，不算失败
    const state = err instanceof OcrNotConfiguredError || err instanceof AiNotConfiguredError ? "NEEDS_OCR" : "FAILED";
    await prisma.smsInboundFile.update({ where: { id: fileId }, data: { analysisState: state, analysisError: message } });
    return { state, suggestionCount: 0 };
  }
}

function countPages(text: string): number {
  return text.split("\f").filter(p => p.trim()).length || 1;
}

async function persistSuggestions(
  smsId: string,
  fileId: string,
  matchedMatterId: string | null,
  analyzed: AnalyzedDoc,
  createdById: string,
  receivedById: string
): Promise<number> {
  const rows: {
    smsId: string; fileId: string; kind: SmsSuggestionKind; targetType?: string; targetId?: string;
    fieldKey?: string; currentValue?: string; suggestedValue?: string; sourcePage?: number; sourceExcerpt?: string;
    payload?: object; status?: "ACCEPTED"; decidedAt?: Date;
  }[] = [{
    // 2026-12-23 P2-7：文书分类仅供展示（file.docType 分析时已落），登记即采纳，
    // 不进待确认队列——此前 UI 隐藏该类建议但后台计入待处理，来件永远到不了「已整理」。
    smsId, fileId, kind: "DOC_TYPE", suggestedValue: analyzed.docType,
    payload: { suggestedName: analyzed.suggestedName, caseNumbers: analyzed.caseNumbers, court: analyzed.court },
    status: "ACCEPTED", decidedAt: new Date()
  }];

  // 案件匹配建议：文书案号与已有归属不一致/未匹配时提出（不自动选首条）
  if (!matchedMatterId && analyzed.caseNumbers.length) {
    const candidates = await prisma.matterProcedure.findMany({
      distinct: ["matterId"],
      where: { engagement: "ENGAGED", status:{not:"CONCLUDED"}, caseNumber: { in: analyzed.caseNumbers }, matter: { deletedAt: null, ...matterAssociationFilter(receivedById) } },
      select: { id: true, matterId: true, matter: { select: { internalCode: true, title: true } } }
    });
    const proc = uniqueNoticeMatter(candidates);
    if (proc) {
      rows.push({ smsId, fileId, kind: "MATTER_MATCH", targetId: proc.matterId, suggestedValue: `${proc.matter.internalCode} · ${proc.matter.title}`, sourceExcerpt: analyzed.caseNumbers.join("、"), payload: { caseNumbers: analyzed.caseNumbers } });
    }
  }

  // 字段修正：与已匹配案件的程序比对（原值→建议值）
  if (matchedMatterId) {
    const procedures = await prisma.matterProcedure.findMany({
      where: { matterId: matchedMatterId, engagement:"ENGAGED",status:{not:"CONCLUDED"} },
      orderBy: { order: "asc" },
      select: { id: true, caseNumber: true, handlingAgency: true, type: true, procedureParties: { select: { party: { select: { name: true } } } } }
    });
    const matched=matchProceduresByCaseNumber(procedures,analyzed.caseNumbers);
    const target=matched.length===1?matched[0]:canInferProcedure(procedures,analyzed.caseNumbers)?procedures[0]:null;
    if (target) {
      for (const f of analyzed.fields) {
        if (f.key === "caseNumber") {
          if (f.value && (!target.caseNumber || target.caseNumber !== f.value)) {
            rows.push({ smsId, fileId, kind: "FIELD_CHANGE", targetType: "MatterProcedure", targetId: target.id, fieldKey: "caseNumber", currentValue: target.caseNumber ?? "", suggestedValue: f.value, sourcePage: f.page, sourceExcerpt: f.excerpt });
          }
        } else if (f.key === "courtName") {
          if (f.value && (!target.handlingAgency || !target.handlingAgency.includes(f.value))) {
            rows.push({ smsId, fileId, kind: "FIELD_CHANGE", targetType: "MatterProcedure", targetId: target.id, fieldKey: "handlingAgency", currentValue: target.handlingAgency ?? "", suggestedValue: f.value, sourcePage: f.page, sourceExcerpt: f.excerpt });
          }
        }
      }
    }
  }

  // 事项建议：开庭/期限（确认后建立；缴费通知建待办不自动记支付——v3 §5.3）。
  // 载荷随带文书案号：确认时按案号选程序，多程序歧义由律师指定（P2-8）。
  for (const e of analyzed.events) {
    rows.push({
      smsId, fileId, kind: e.kind === "HEARING" ? "HEARING" : "DEADLINE",
      suggestedValue: `${e.title} ${e.dateText}${e.timeText ? ` ${e.timeText}` : ""}`,
      sourceExcerpt:e.excerpt,sourcePage:e.page,
      payload: { title: e.title, dateText: e.dateText, timeText: e.timeText,room:e.room, note: e.note, caseNumbers: analyzed.caseNumbers }
    });
  }

  // 去重：REJECTED 的建议不重复弹回，除非建议值变化（v3 §5.2）
  let created = 0;
  for (const row of rows) {
    const dup = await prisma.smsSuggestion.findFirst({
      where: { smsId, fileId, kind: row.kind, fieldKey: row.fieldKey ?? null, suggestedValue: row.suggestedValue ?? "" },
      select: { id: true, status: true }
    });
    if (dup) continue;
    await prisma.smsSuggestion.create({
      data: {
        smsId: row.smsId, fileId: row.fileId, kind: row.kind,
        targetType: row.targetType ?? null, targetId: row.targetId ?? null,
        fieldKey: row.fieldKey ?? null, currentValue: row.currentValue ?? null,
        suggestedValue: row.suggestedValue ?? null,
        sourcePage: row.sourcePage ?? null, sourceExcerpt: row.sourceExcerpt ?? null,
        payload: (row.payload ?? {}) as object, createdById,
        // DOC_TYPE 展示类建议登记即采纳（系统应用，无决定人）；其余默认 PENDING 待律师确认
        ...(row.status ? { status: row.status, decidedAt: row.decidedAt ?? new Date() } : {})
      }
    });
    created++;
  }
  return created;
}
