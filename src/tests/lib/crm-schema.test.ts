// @vitest-environment node
import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";

const model = (name: string) =>
  Prisma.dmmf.datamodel.models.find((item) => item.name === name);

const field = (modelName: string, fieldName: string) =>
  model(modelName)?.fields.find((item) => item.name === fieldName);

const enumValues = (name: string) =>
  Prisma.dmmf.datamodel.enums
    .find((item) => item.name === name)
    ?.values.map((item) => item.name);

const REQUIRED_FIELDS: Record<string, readonly string[]> = {
  ClientSource: [
    "id",
    "name",
    "normalizedName",
    "category",
    "active",
    "createdById",
    "createdBy",
    "salesLeads",
    "createdAt",
    "updatedAt",
  ],
  SalesLead: [
    "id",
    "clientId",
    "client",
    "title",
    "summary",
    "contactName",
    "contactPhone",
    "ownerId",
    "owner",
    "createdById",
    "createdBy",
    "sourceId",
    "source",
    "stage",
    "intentLevel",
    "lastEffectiveFollowUpAt",
    "nextFollowUpAt",
    "ownerAssignedAt",
    "firstFollowUpDueAt",
    "poolStatus",
    "poolEnteredAt",
    "lastOwnerId",
    "lastOwner",
    "returnReason",
    "protectionUntil",
    "protectionReason",
    "protectedById",
    "protectedBy",
    "closedAt",
    "lostReason",
    "revision",
    "activities",
    "followUps",
    "ownershipEvents",
    "intake",
    "createdAt",
    "updatedAt",
  ],
  ClientActivity: [
    "id",
    "salesLeadId",
    "salesLead",
    "clientId",
    "client",
    "channel",
    "direction",
    "outcome",
    "summary",
    "intentLevel",
    "occurredAt",
    "visitAt",
    "nextAction",
    "nextFollowUpAt",
    "operationId",
    "createdById",
    "createdBy",
    "createdAt",
  ],
  ClientFollowUp: [
    "id",
    "salesLeadId",
    "salesLead",
    "assigneeId",
    "assignee",
    "type",
    "title",
    "dueAt",
    "status",
    "priority",
    "completedAt",
    "result",
    "createdById",
    "createdBy",
    "createdAt",
    "updatedAt",
  ],
  SalesLeadOwnershipEvent: [
    "id",
    "salesLeadId",
    "salesLead",
    "action",
    "fromOwnerId",
    "fromOwner",
    "toOwnerId",
    "toOwner",
    "actorId",
    "actor",
    "ruleVersion",
    "reason",
    "protectedUntil",
    "createdAt",
  ],
  LeadPoolRule: [
    "id",
    "version",
    "enabled",
    "warningDays",
    "graceDays",
    "firstFollowUpHours",
    "maxActiveLeads",
    "timezone",
    "lastScannedAt",
    "updatedById",
    "updatedBy",
    "createdAt",
    "updatedAt",
  ],
  CrmOperationReceipt: [
    "id",
    "operationId",
    "actorId",
    "actor",
    "action",
    "targetId",
    "payloadHash",
    "status",
    "resultJson",
    "createdAt",
    "expiresAt",
  ],
};

const RELATION_DELETE_POLICIES = [
  ["ClientSource", "createdBy", ["createdById"], "SetNull"],
  ["SalesLead", "client", ["clientId"], "Restrict"],
  ["SalesLead", "owner", ["ownerId"], "SetNull"],
  ["SalesLead", "createdBy", ["createdById"], "Restrict"],
  ["SalesLead", "source", ["sourceId"], "SetNull"],
  ["SalesLead", "lastOwner", ["lastOwnerId"], "SetNull"],
  ["SalesLead", "protectedBy", ["protectedById"], "SetNull"],
  ["ClientActivity", "salesLead", ["salesLeadId"], "Restrict"],
  ["ClientActivity", "client", ["clientId"], "Restrict"],
  ["ClientActivity", "createdBy", ["createdById"], "Restrict"],
  ["ClientFollowUp", "salesLead", ["salesLeadId"], "Restrict"],
  ["ClientFollowUp", "assignee", ["assigneeId"], "Restrict"],
  ["ClientFollowUp", "createdBy", ["createdById"], "Restrict"],
  ["SalesLeadOwnershipEvent", "salesLead", ["salesLeadId"], "Restrict"],
  ["SalesLeadOwnershipEvent", "fromOwner", ["fromOwnerId"], "Restrict"],
  ["SalesLeadOwnershipEvent", "toOwner", ["toOwnerId"], "Restrict"],
  ["SalesLeadOwnershipEvent", "actor", ["actorId"], "Restrict"],
  ["LeadPoolRule", "updatedBy", ["updatedById"], "SetNull"],
  ["CrmOperationReceipt", "actor", ["actorId"], "Cascade"],
] as const;

const USER_REVERSE_RELATIONS = [
  ["createdClientSources", "ClientSource", "ClientSourceCreator"],
  ["ownedSalesLeads", "SalesLead", "SalesLeadOwner"],
  ["createdSalesLeads", "SalesLead", "SalesLeadCreator"],
  ["lastOwnedSalesLeads", "SalesLead", "SalesLeadLastOwner"],
  ["protectedSalesLeads", "SalesLead", "SalesLeadProtector"],
  ["createdClientActivities", "ClientActivity", "ClientActivityCreator"],
  ["assignedClientFollowUps", "ClientFollowUp", "ClientFollowUpAssignee"],
  ["createdClientFollowUps", "ClientFollowUp", "ClientFollowUpCreator"],
  [
    "outgoingSalesLeadOwnerships",
    "SalesLeadOwnershipEvent",
    "SalesLeadOwnershipFrom",
  ],
  [
    "incomingSalesLeadOwnerships",
    "SalesLeadOwnershipEvent",
    "SalesLeadOwnershipTo",
  ],
  [
    "actedSalesLeadOwnerships",
    "SalesLeadOwnershipEvent",
    "SalesLeadOwnershipActor",
  ],
  ["updatedLeadPoolRules", "LeadPoolRule", "LeadPoolRuleUpdater"],
  ["crmOperations", "CrmOperationReceipt", "CrmOperationActor"],
] as const;

describe("CRM Prisma 契约", () => {
  it("声明客户经营、公海和幂等模型", () => {
    expect(
      Prisma.dmmf.datamodel.models.map((item) => item.name),
    ).toEqual(
      expect.arrayContaining([
        "SalesLead",
        "ClientSource",
        "ClientActivity",
        "ClientFollowUp",
        "SalesLeadOwnershipEvent",
        "LeadPoolRule",
        "CrmOperationReceipt",
      ]),
    );
  });

  it("包含全部 CRM 枚举和 CLIENT_ADVISOR 角色", () => {
    expect(enumValues("UserRole")).toContain("CLIENT_ADVISOR");
    expect(enumValues("SalesLeadStage")).toEqual([
      "NEW",
      "CONTACTED",
      "NEED_CONFIRMED",
      "VISIT_BOOKED",
      "VISITED",
      "HANDED_TO_LAWYER",
      "CONVERTED",
      "NURTURING",
      "LOST",
    ]);
    expect(enumValues("LeadIntentLevel")).toEqual(["A", "B", "C"]);
    expect(enumValues("LeadPoolStatus")).toEqual([
      "OWNED",
      "WARNING",
      "POOL",
      "CLOSED",
    ]);
    expect(enumValues("LeadSourceCategory")).toEqual([
      "REFERRAL",
      "EXISTING_CLIENT",
      "ONLINE",
      "SOCIAL",
      "EVENT",
      "PARTNER",
      "OTHER",
    ]);
    expect(enumValues("SalesLeadActivityOutcome")).toEqual([
      "NO_ANSWER",
      "CONNECTED",
      "VISIT_BOOKED",
      "DEFERRED",
      "NO_INTENT",
      "OTHER",
    ]);
    expect(enumValues("SalesLeadActivityDirection")).toEqual([
      "OUTBOUND",
      "INBOUND",
      "INTERNAL",
    ]);
    expect(enumValues("SalesLeadFollowUpType")).toEqual([
      "CALL",
      "WECHAT",
      "MEETING",
      "OFFICE_VISIT",
      "MATERIAL",
      "OTHER",
    ]);
    expect(enumValues("SalesLeadFollowUpStatus")).toEqual([
      "PENDING",
      "DONE",
      "CANCELED",
    ]);
    expect(enumValues("SalesLeadOwnershipAction")).toEqual([
      "ASSIGN",
      "CLAIM",
      "TRANSFER",
      "RECLAIM",
      "MANUAL_RETURN",
      "PROTECT",
      "UNPROTECT",
    ]);
  });

  it("七个必需模型包含计划约定的关键字段", () => {
    for (const [modelName, expectedFields] of Object.entries(REQUIRED_FIELDS)) {
      expect(
        model(modelName)?.fields.map((item) => item.name),
      ).toEqual(expect.arrayContaining([...expectedFields]));
    }

    expect(field("SalesLead", "enterpriseArchiveId")).toBeUndefined();
    expect(field("SalesLead", "stage")).toMatchObject({
      type: "SalesLeadStage",
      isRequired: true,
      hasDefaultValue: true,
    });
    expect(field("SalesLead", "poolStatus")).toMatchObject({
      type: "LeadPoolStatus",
      isRequired: true,
      hasDefaultValue: true,
    });
    expect(field("SalesLead", "revision")).toMatchObject({
      type: "Int",
      isRequired: true,
      hasDefaultValue: true,
    });
    expect(field("SalesLead", "contactName")).toMatchObject({
      type: "String",
      isRequired: false,
    });
    expect(field("SalesLead", "contactPhone")).toMatchObject({
      type: "String",
      isRequired: false,
    });
    expect(field("ClientActivity", "channel")).toMatchObject({
      type: "NoteChannel",
      isRequired: true,
      hasDefaultValue: true,
    });
    expect(field("CrmOperationReceipt", "resultJson")).toMatchObject({
      type: "Json",
      isRequired: false,
    });
  });

  it("Client 与 SalesLead 双向关系完整", () => {
    const clientLeads = field("Client", "salesLeads");
    const leadClient = field("SalesLead", "client");
    const clientActivities = field("Client", "activities");
    const activityClient = field("ClientActivity", "client");

    expect(clientLeads).toMatchObject({
      kind: "object",
      type: "SalesLead",
      isList: true,
    });
    expect(leadClient).toMatchObject({
      kind: "object",
      type: "Client",
      isRequired: true,
      relationFromFields: ["clientId"],
      relationToFields: ["id"],
      relationOnDelete: "Restrict",
    });
    expect(clientLeads?.relationName).toBe(leadClient?.relationName);
    expect(clientActivities).toMatchObject({
      type: "ClientActivity",
      isList: true,
    });
    expect(activityClient).toMatchObject({
      type: "Client",
      isRequired: true,
      relationFromFields: ["clientId"],
      relationToFields: ["id"],
      relationOnDelete: "Restrict",
    });
    // 未关闭线索的客户级部分唯一索引由 Task2 migration 验证。
    expect(model("SalesLead")?.uniqueFields).not.toContainEqual(["clientId"]);
  });

  it("CRM 默认值与可空字段符合计划", () => {
    expect(field("ClientSource", "name")?.isUnique).toBe(true);
    expect(field("ClientSource", "normalizedName")?.isUnique).toBe(true);
    const defaults = [
      ["ClientSource", "category", "OTHER"],
      ["ClientSource", "active", true],
      ["SalesLead", "stage", "NEW"],
      ["SalesLead", "poolStatus", "OWNED"],
      ["SalesLead", "revision", 0],
      ["ClientActivity", "channel", "PHONE"],
      ["ClientActivity", "direction", "OUTBOUND"],
      ["ClientFollowUp", "type", "CALL"],
      ["ClientFollowUp", "status", "PENDING"],
      ["ClientFollowUp", "priority", 0],
      ["LeadPoolRule", "id", "default"],
      ["LeadPoolRule", "version", 1],
      ["LeadPoolRule", "enabled", true],
      ["LeadPoolRule", "warningDays", 7],
      ["LeadPoolRule", "graceDays", 3],
      ["LeadPoolRule", "firstFollowUpHours", 24],
      ["LeadPoolRule", "timezone", "Asia/Shanghai"],
    ] as const;

    for (const [modelName, fieldName, expected] of defaults) {
      expect(field(modelName, fieldName)?.default).toBe(expected);
    }
    expect(field("LeadPoolRule", "maxActiveLeads")).toMatchObject({
      isRequired: false,
    });
    expect(field("SalesLead", "ownerId")).toMatchObject({
      isRequired: false,
    });
    expect(field("SalesLead", "sourceId")).toMatchObject({
      isRequired: false,
    });
    expect(field("ClientActivity", "operationId")).toMatchObject({
      isRequired: false,
    });
  });

  it("Intake 可唯一关联一条销售机会", () => {
    const salesLeadId = field("Intake", "salesLeadId");
    const salesLead = field("Intake", "salesLead");
    const intake = field("SalesLead", "intake");

    expect(salesLeadId).toMatchObject({
      type: "String",
      isRequired: false,
      isUnique: true,
    });
    expect(salesLead).toMatchObject({
      type: "SalesLead",
      isRequired: false,
      relationFromFields: ["salesLeadId"],
      relationToFields: ["id"],
      relationOnDelete: "SetNull",
    });
    expect(intake).toMatchObject({
      type: "Intake",
      isRequired: false,
      isList: false,
    });
    expect(intake?.relationName).toBe(salesLead?.relationName);
  });

  it("User 包含全部 CRM 反向关系且命名唯一", () => {
    for (const [fieldName, targetModel, relationName] of USER_REVERSE_RELATIONS) {
      expect(field("User", fieldName)).toMatchObject({
        kind: "object",
        type: targetModel,
        relationName,
        isList: true,
      });
    }
  });

  it("CRM 外键关系按计划设置 onDelete 策略", () => {
    for (const [modelName, fieldName, fromFields, onDelete] of RELATION_DELETE_POLICIES) {
      expect(field(modelName, fieldName)).toMatchObject({
        relationFromFields: fromFields,
        relationToFields: ["id"],
        relationOnDelete: onDelete,
      });
    }
  });

  it("SalesLead 提供跨负责人预警扫描索引", async () => {
    const source = await fs.readFile(
      path.join(process.cwd(), "prisma/schema.prisma"),
      "utf8",
    );
    const start = source.indexOf("model SalesLead {");
    const end = source.indexOf("\nmodel ClientActivity {", start);
    const block = source.slice(start, end);

    expect(block).toContain("@@index([poolStatus, nextFollowUpAt])");
  });

  it("SalesLead 子关系、来源和规则关系均可反向遍历", () => {
    for (const [fieldName, targetModel] of [
      ["activities", "ClientActivity"],
      ["followUps", "ClientFollowUp"],
      ["ownershipEvents", "SalesLeadOwnershipEvent"],
    ] as const) {
      expect(field("SalesLead", fieldName)).toMatchObject({
        type: targetModel,
        isList: true,
      });
    }
    expect(field("ClientSource", "salesLeads")).toMatchObject({
      type: "SalesLead",
      isList: true,
    });
    expect(field("LeadPoolRule", "updatedBy")?.relationName).toBe(
      "LeadPoolRuleUpdater",
    );
    expect(field("CrmOperationReceipt", "actor")?.relationName).toBe(
      "CrmOperationActor",
    );
  });

  it("幂等回执以 actorId + operationId 唯一", () => {
    expect(model("ClientActivity")?.uniqueFields).toContainEqual([
      "salesLeadId",
      "operationId",
    ]);
    expect(model("CrmOperationReceipt")?.uniqueFields).toContainEqual([
      "actorId",
      "operationId",
    ]);
  });
});
