/**
 * v1.0 P3：内置模板扩容（第二批，PRD §11.3 / §二十三）。
 *
 * 与 v0.8 首批同一套 docx 生成方式与 {{var}} 占位符体系；
 * 变量名以 src/lib/template-engine.ts 的渲染上下文为准
 * （firm / matter / client / opposing / proceeding / lawyer / todayCN）。
 * 律所部署后可在 /admin/document-templates 上传自定义版本替换。
 *
 * 2026-12-25：第二批中诉讼（民事上诉状 / 仲裁申请书 / 财产保全申请书）、
 * 工作成果（律师函 / 法律意见书 / 代理词）、庭审（谈话笔录 / 会见笔录）
 * 共 8 个已下线，属 Folion 办案内容生产，见标签 archive/pre-content-removal，
 * 勿恢复。保留行政类 4 个：授权委托书(单位) / 结案登记表 / 证据目录 / 空白文档(律所抬头)。
 */
import { AlignmentType } from "docx";
import {
  title,
  body,
  blank,
  kvTable,
  pack,
  type BuiltInTemplate
} from "./template-builder";

// ============================================================
// T11 授权委托书（单位）
// ============================================================
const T11_VARS = [
  "client.name",
  "client.idNumber",
  "client.address",
  "firm.name",
  "lawyer.name",
  "opposing.name",
  "matter.causeText",
  "todayCN"
];

async function buildT11(): Promise<Buffer> {
  return pack([
    title("授权委托书"),
    blank(),
    body("委托人：{{client.name}}"),
    body("统一社会信用代码：{{client.idNumber}}"),
    body("住所地：{{client.address}}"),
    body("法定代表人 / 负责人：________________"),
    blank(),
    body("受委托人：{{lawyer.name}}，{{firm.name}}律师。"),
    blank(),
    body("现委托上列受委托人在本单位与 {{opposing.name}} {{matter.causeText}} 一案中，作为本单位的诉讼（仲裁）代理人。", { indent: true }),
    blank(),
    body("代理权限为(请勾选)：", { bold: true }),
    body("☐ 一般代理。"),
    body("☐ 特别代理。包括：代为承认、放弃、变更诉讼请求；代为提起反诉、上诉；代为申请执行；代为和解、调解；代为签收法律文书。"),
    blank(),
    body("委托期限：自签署之日起至本案代理事项终结。"),
    blank(),
    blank(),
    body("委托人(盖章)：________________"),
    body("法定代表人(签字)：________________"),
    blank(),
    body("受委托人(签字)：{{lawyer.name}}"),
    blank(),
    body("{{todayCN}}", { align: AlignmentType.RIGHT })
  ]);
}

// ============================================================
// T20 结案登记表
// ============================================================
const T20_VARS = [
  "matter.closedAtCN",
  "firm.name",
  "matter.code",
  "matter.title",
  "matter.category",
  "matter.causeText",
  "matter.claimAmount",
  "client.name",
  "opposing.name",
  "proceeding.court",
  "proceeding.caseNo",
  "lawyer.name",
  "todayCN"
];

async function buildT20(): Promise<Buffer> {
  return pack([
    body("{{firm.name}}", { align: AlignmentType.CENTER, bold: true }),
    title("结案登记表"),
    blank(),
    kvTable([
      ["案件编号", "{{matter.code}}"],
      ["案件名称", "{{matter.title}}"],
      ["案件类别", "{{matter.category}}"],
      ["案由", "{{matter.causeText}}"],
      ["委托人", "{{client.name}}"],
      ["对方当事人", "{{opposing.name}}"],
      ["办理机关", "{{proceeding.court}}"],
      ["案号", "{{proceeding.caseNo}}"],
      ["标的金额", "{{matter.claimAmount}}"],
      ["承办律师", "{{lawyer.name}}"],
      ["结案日期", "{{matter.closedAtCN}}"]
    ]),
    blank(),
    body("结案方式：☐ 判决  ☐ 调解  ☐ 仲裁裁决  ☐ 和解撤诉  ☐ 执行完毕  ☐ 其他________", { bold: true }),
    blank(),
    body("办理结果摘要：", { bold: true }),
    body("________________________________________________________________________"),
    body("________________________________________________________________________"),
    blank(),
    body("律师费收取情况：☐ 已结清  ☐ 未结清（余额________元）"),
    body("原件材料退还情况：☐ 已退还并签收  ☐ 无需退还"),
    blank(),
    body("承办律师(签字)：________________    主任审核(签字)：________________"),
    blank(),
    body("{{todayCN}}", { align: AlignmentType.RIGHT })
  ]);
}

// ============================================================
// T21 证据目录
// ============================================================
const T21_VARS = [
  "client.name",
  "matter.causeText",
  "proceeding.court",
  "proceeding.caseNo",
  "lawyer.name",
  "todayCN"
];

async function buildT21(): Promise<Buffer> {
  return pack([
    title("证 据 目 录"),
    blank(),
    body("提交人：{{client.name}}    案由：{{matter.causeText}}"),
    body("受理机关：{{proceeding.court}}    案号：{{proceeding.caseNo}}"),
    blank(),
    kvTable([
      ["序号 / 证据名称", "证明目的 / 来源 / 页数"],
      ["证据一：", ""],
      ["证据二：", ""],
      ["证据三：", ""],
      ["证据四：", ""],
      ["证据五：", ""],
      ["证据六：", ""]
    ]),
    blank(),
    body("以上证据均提交复印件，原件当庭核对。", { indent: true }),
    blank(),
    body("提交人(签字/盖章)：________________    代理律师：{{lawyer.name}}"),
    blank(),
    body("{{todayCN}}", { align: AlignmentType.RIGHT })
  ]);
}

// ============================================================
// T22 空白文档（律所抬头）
// ============================================================
const T22_VARS = ["firm.name", "firm.address", "firm.phone", "lawyer.name", "todayCN"];

async function buildT22(): Promise<Buffer> {
  return pack([
    body("{{firm.name}}", { align: AlignmentType.CENTER, bold: true }),
    body("地址：{{firm.address}}    电话：{{firm.phone}}", { align: AlignmentType.CENTER }),
    blank(),
    blank(),
    body(""),
    body(""),
    body(""),
    body(""),
    body(""),
    body(""),
    body(""),
    body(""),
    blank(),
    blank(),
    body("经办律师：{{lawyer.name}}", { align: AlignmentType.RIGHT }),
    body("{{todayCN}}", { align: AlignmentType.RIGHT })
  ]);
}

// ============================================================
// 注册表（第二批）
// ============================================================
export const V1_TEMPLATES: BuiltInTemplate[] = [
  {
    key: "power_of_attorney_organization",
    name: "授权委托书(单位)",
    category: "RETAINER",
    description: "法人或非法人组织授权委托书，含一般代理 / 特别代理勾选。",
    applicableCategories: [],
    variables: T11_VARS,
    buildBuffer: buildT11
  },
  {
    key: "case_closing_registration",
    name: "结案登记表",
    category: "CLOSING",
    description: "结案信息登记：结案方式/结果摘要/费用与原件退还确认。",
    applicableCategories: [],
    variables: T20_VARS,
    buildBuffer: buildT20
  },
  {
    key: "evidence_catalog",
    name: "证据目录",
    category: "ARCHIVE",
    description: "随证据材料提交法院/仲裁机构的证据清单（名称/证明目的/页数）。",
    applicableCategories: ["CIVIL_COMMERCIAL", "COMMERCIAL_ARBITRATION", "LABOR_ARBITRATION", "ADMINISTRATIVE"],
    variables: T21_VARS,
    buildBuffer: buildT21
  },
  {
    key: "blank_letterhead",
    name: "空白文档(律所抬头)",
    category: "BLANK",
    description: "套律所抬头的空白文档，自由撰写任何文书。",
    applicableCategories: [],
    variables: T22_VARS,
    buildBuffer: buildT22
  }
];
