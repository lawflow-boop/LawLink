import { getFinanceFacts, periodReceipts } from "@/server/finance/facts";
/**
 * v0.20: 律所报表 xlsx 导出
 *
 * 案件、律师和团队，另按财务权限提供收款明细及客户应收。
 */
import type { ReportAccess } from "@/lib/roles/report-scope";
import ExcelJS from "exceljs";
import { prisma } from "@/lib/prisma";
import { shDayKey } from "@/lib/ui/sh-time";
import { matterCategoryLabel, matterStatusLabel } from "@/lib/enums";
import type { ReportPeriod } from "./queries";
import { newMatterWhere } from "./intake-date";
import { getReportData } from "./queries";

export async function buildReportWorkbook(period: ReportPeriod, access: ReportAccess): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "LawLink";
  wb.created = new Date();

  // Sheet 1: 案件清单（本期新收）
  const matters = await prisma.matter.findMany({
    where: newMatterWhere(period, access.matters),
    select: {
      internalCode: true,
      title: true,
      category: true,
      status: true,
      intakeDate: true,
      createdAt: true,
      closedAt: true,
      archivedAt: true,
      owner: { select: { name: true } },
      primaryClient: { select: { name: true } },
      cause: { select: { name: true } }
    },
    orderBy: { createdAt: "asc" }
  });

  const sheetMatters = wb.addWorksheet("案件清单");
  sheetMatters.columns = [
    { header: "案件编号", key: "code", width: 14 },
    { header: "标题", key: "title", width: 36 },
    { header: "类别", key: "category", width: 8 },
    { header: "案由", key: "cause", width: 18 },
    { header: "客户", key: "client", width: 18 },
    { header: "主办律师", key: "owner", width: 10 },
    { header: "状态", key: "status", width: 10 },
    { header: "收案日期", key: "createdAt", width: 12 },
    { header: "结案日期", key: "closedAt", width: 12 },
    { header: "归档日期", key: "archivedAt", width: 12 }
  ];
  for (const m of matters) {
    sheetMatters.addRow({
      code: m.internalCode,
      title: m.title,
      category: matterCategoryLabel[m.category],
      cause: m.cause?.name ?? "",
      client: m.primaryClient?.name ?? "",
      owner: m.owner?.name ?? "",
      status: matterStatusLabel[m.status],
      createdAt: shDayKey(m.intakeDate ?? m.createdAt),
      closedAt: m.closedAt ? shDayKey(m.closedAt) : "",
      archivedAt: m.archivedAt ? shDayKey(m.archivedAt) : ""
    });
  }
  sheetMatters.getRow(1).font = { bold: true };

  // Sheet 2: 收款明细
  const facts = access.canFinance ? await getFinanceFacts({ deletedAt: null, AND: [access.finance] }) : null;
  const receivedFees = facts ? periodReceipts(facts,period.start,period.end) : !access.canFinance ? [] : await prisma.feeEntry.findMany({
    where: {
      type: "RECEIVED", moneyKind: "LAWYER_FEE",
      confirmState: "CONFIRMED",
      occurredAt: { gte: period.start, lt: period.end },
      matter: { deletedAt: null, AND: [access.finance] }
    },
    select: {
      occurredAt: true,
      amount: true,
      payerOrPayee: true,
      invoiceNo: true,
      method: true,
      note: true,
      matter: {
        select: {
          internalCode: true,
          title: true,
          primaryClient: { select: { name: true } },
          owner: { select: { name: true } }
        }
      }
    },
    orderBy: { occurredAt: "asc" }
  });
  const sheetFees = wb.addWorksheet("收款明细");
  sheetFees.columns = [
    { header: "发生日期", key: "occurredAt", width: 12 },
    { header: "收款或更正说明", key: "note", width: 40 },
    { header: "金额", key: "amount", width: 14 },
    { header: "客户", key: "client", width: 18 },
    { header: "案件编号", key: "matterCode", width: 14 },
    { header: "案件标题", key: "matterTitle", width: 36 },
    { header: "主办律师", key: "owner", width: 10 },
    { header: "付款方", key: "payer", width: 18 },
    { header: "发票号", key: "invoiceNo", width: 18 },
    { header: "收款方式", key: "method", width: 12 }
  ];
  for (const f of receivedFees) {
    sheetFees.addRow({
      occurredAt: shDayKey(f.occurredAt),
      amount: Number(f.amount),
      note: f.note ?? "原始收款",
      client: f.matter?.primaryClient?.name ?? "",
      matterCode: f.matter?.internalCode ?? "",
      matterTitle: f.matter?.title ?? "",
      owner: f.matter?.owner?.name ?? "",
      payer: f.payerOrPayee ?? "",
      invoiceNo: f.invoiceNo ?? "",
      method: f.method ?? ""
    });
  }
  sheetFees.getRow(1).font = { bold: true };
  sheetFees.getColumn("amount").numFmt = "#,##0.00";

  // Sheet 3: 律师产出（来自 getReportData 已聚合的数据，避免重算）
  const data = await getReportData(period, access, facts);
  const sheetLawyer = wb.addWorksheet("律师产出");
  sheetLawyer.columns = [
    { header: "律师", key: "name", width: 12 },
    { header: "本期新收", key: "owned", width: 12 },
    { header: "本期已结", key: "closed", width: 12 },
    { header: "本期律师费净实收", key: "received", width: 18 }
  ];
  for (const row of data.byLawyer) {
    sheetLawyer.addRow({
      name: row.name,
      owned: row.ownedCount,
      closed: row.closedCount,
      received: row.receivedAmount
    });
  }
  sheetLawyer.getRow(1).font = { bold: true };
  sheetLawyer.getColumn("received").numFmt = "#,##0.00";

  // Sheet 4: 客户应收（顺手补一份，律师常用）
  const sheetClient = wb.addWorksheet("客户应收");
  sheetClient.columns = [
    { header: "客户", key: "name", width: 24 },
    { header: "应收金额", key: "receivable", width: 14 },
    { header: facts?"已核销金额":"已收金额", key: "received", width: 14 },
    { header: "应收余额", key: "balance", width: 14 },
    ...(facts ? [{ header: "其中逾期", key: "overdue", width: 14 }] : [])
  ];
  for (const row of data.byClientReceivable) {
    sheetClient.addRow({
      name: row.name,
      receivable: row.receivable,
      received: row.received,
      balance: row.balance, overdue: row.overdue
    });
  }
  sheetClient.getRow(1).font = { bold: true };
  ["receivable", "received", "balance"].forEach((k) => {
    sheetClient.getColumn(k).numFmt = "#,##0.00";
  });

  if (!access.canFinance) {
    wb.removeWorksheet(sheetFees.id);
    wb.removeWorksheet(sheetClient.id);
    sheetLawyer.spliceColumns(4, 1);
  }
  const teamSheet = wb.addWorksheet("当前团队汇总");
  teamSheet.addRow(["当前主办团队", "本期新收", "本期结案", "当前在办", ...(facts ? ["本期净实收", "当前未收", "其中逾期"] : [])]);
  for (const t of data.business.teams) {
    teamSheet.addRow([t.name, t.fresh, t.closed, t.active, ...(facts ? [t.received, t.outstanding, t.overdue] : [])]);
  }
  teamSheet.getRow(1).font = { bold: true };
  teamSheet.columns.forEach((col, i) => { col.width = i ? 16 : 24; if (i >= 4) col.numFmt = "#,##0.00"; });
  if (facts) sheetClient.getColumn("overdue").numFmt = "#,##0.00";
  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}
