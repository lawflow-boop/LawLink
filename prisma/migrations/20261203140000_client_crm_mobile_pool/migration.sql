-- Keep existing indexes that Prisma cannot represent and limit migration lock waits.
SET lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "SalesLeadStage" AS ENUM ('NEW', 'CONTACTED', 'NEED_CONFIRMED', 'VISIT_BOOKED', 'VISITED', 'HANDED_TO_LAWYER', 'CONVERTED', 'NURTURING', 'LOST');

-- CreateEnum
CREATE TYPE "LeadIntentLevel" AS ENUM ('A', 'B', 'C');

-- CreateEnum
CREATE TYPE "LeadPoolStatus" AS ENUM ('OWNED', 'WARNING', 'POOL', 'CLOSED');

-- CreateEnum
CREATE TYPE "LeadSourceCategory" AS ENUM ('REFERRAL', 'EXISTING_CLIENT', 'ONLINE', 'SOCIAL', 'EVENT', 'PARTNER', 'OTHER');

-- CreateEnum
CREATE TYPE "SalesLeadActivityOutcome" AS ENUM ('NO_ANSWER', 'CONNECTED', 'VISIT_BOOKED', 'DEFERRED', 'NO_INTENT', 'OTHER');

-- CreateEnum
CREATE TYPE "SalesLeadActivityDirection" AS ENUM ('OUTBOUND', 'INBOUND', 'INTERNAL');

-- CreateEnum
CREATE TYPE "SalesLeadFollowUpType" AS ENUM ('CALL', 'WECHAT', 'MEETING', 'OFFICE_VISIT', 'MATERIAL', 'OTHER');

-- CreateEnum
CREATE TYPE "SalesLeadFollowUpStatus" AS ENUM ('PENDING', 'DONE', 'CANCELED');

-- CreateEnum
CREATE TYPE "SalesLeadOwnershipAction" AS ENUM ('ASSIGN', 'CLAIM', 'TRANSFER', 'RECLAIM', 'MANUAL_RETURN', 'PROTECT', 'UNPROTECT');

-- AlterEnum
ALTER TYPE "UserRole" ADD VALUE 'CLIENT_ADVISOR';

-- AlterTable
ALTER TABLE "Intake" ADD COLUMN     "salesLeadId" TEXT;

-- CreateTable
CREATE TABLE "ClientSource" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "normalizedName" TEXT NOT NULL,
    "category" "LeadSourceCategory" NOT NULL DEFAULT 'OTHER',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientSource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SalesLead" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT,
    "ownerId" TEXT,
    "createdById" TEXT NOT NULL,
    "sourceId" TEXT,
    "stage" "SalesLeadStage" NOT NULL DEFAULT 'NEW',
    "intentLevel" "LeadIntentLevel",
    "lastEffectiveFollowUpAt" TIMESTAMP(3),
    "nextFollowUpAt" TIMESTAMP(3),
    "ownerAssignedAt" TIMESTAMP(3),
    "firstFollowUpDueAt" TIMESTAMP(3),
    "poolStatus" "LeadPoolStatus" NOT NULL DEFAULT 'OWNED',
    "poolEnteredAt" TIMESTAMP(3),
    "lastOwnerId" TEXT,
    "returnReason" TEXT,
    "protectionUntil" TIMESTAMP(3),
    "protectionReason" TEXT,
    "protectedById" TEXT,
    "closedAt" TIMESTAMP(3),
    "lostReason" TEXT,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SalesLead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientActivity" (
    "id" TEXT NOT NULL,
    "salesLeadId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "channel" "NoteChannel" NOT NULL DEFAULT 'PHONE',
    "direction" "SalesLeadActivityDirection" NOT NULL DEFAULT 'OUTBOUND',
    "outcome" "SalesLeadActivityOutcome" NOT NULL,
    "summary" TEXT NOT NULL,
    "intentLevel" "LeadIntentLevel",
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "visitAt" TIMESTAMP(3),
    "nextAction" TEXT,
    "nextFollowUpAt" TIMESTAMP(3),
    "operationId" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClientActivity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientFollowUp" (
    "id" TEXT NOT NULL,
    "salesLeadId" TEXT NOT NULL,
    "assigneeId" TEXT NOT NULL,
    "type" "SalesLeadFollowUpType" NOT NULL DEFAULT 'CALL',
    "title" TEXT NOT NULL,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "status" "SalesLeadFollowUpStatus" NOT NULL DEFAULT 'PENDING',
    "priority" INTEGER NOT NULL DEFAULT 0,
    "completedAt" TIMESTAMP(3),
    "result" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientFollowUp_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SalesLeadOwnershipEvent" (
    "id" TEXT NOT NULL,
    "salesLeadId" TEXT NOT NULL,
    "action" "SalesLeadOwnershipAction" NOT NULL,
    "fromOwnerId" TEXT,
    "toOwnerId" TEXT,
    "actorId" TEXT,
    "ruleVersion" INTEGER,
    "reason" TEXT,
    "protectedUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SalesLeadOwnershipEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeadPoolRule" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "version" INTEGER NOT NULL DEFAULT 1,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "warningDays" INTEGER NOT NULL DEFAULT 7,
    "graceDays" INTEGER NOT NULL DEFAULT 3,
    "firstFollowUpHours" INTEGER NOT NULL DEFAULT 24,
    "maxActiveLeads" INTEGER,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Shanghai',
    "lastScannedAt" TIMESTAMP(3),
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LeadPoolRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmOperationReceipt" (
    "id" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "resultJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmOperationReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClientSource_name_key" ON "ClientSource"("name");

-- CreateIndex
CREATE UNIQUE INDEX "ClientSource_normalizedName_key" ON "ClientSource"("normalizedName");

-- CreateIndex
CREATE INDEX "ClientSource_active_category_idx" ON "ClientSource"("active", "category");

-- CreateIndex
CREATE INDEX "SalesLead_ownerId_poolStatus_nextFollowUpAt_idx" ON "SalesLead"("ownerId", "poolStatus", "nextFollowUpAt");

-- CreateIndex
CREATE INDEX "SalesLead_poolStatus_nextFollowUpAt_idx" ON "SalesLead"("poolStatus", "nextFollowUpAt");

-- CreateIndex
CREATE INDEX "SalesLead_poolStatus_poolEnteredAt_idx" ON "SalesLead"("poolStatus", "poolEnteredAt");

-- CreateIndex
CREATE INDEX "SalesLead_sourceId_createdAt_idx" ON "SalesLead"("sourceId", "createdAt");

-- CreateIndex
CREATE INDEX "SalesLead_clientId_closedAt_idx" ON "SalesLead"("clientId", "closedAt");

-- CreateIndex
CREATE INDEX "ClientActivity_salesLeadId_occurredAt_idx" ON "ClientActivity"("salesLeadId", "occurredAt");

-- CreateIndex
CREATE INDEX "ClientActivity_clientId_occurredAt_idx" ON "ClientActivity"("clientId", "occurredAt");

-- CreateIndex
CREATE INDEX "ClientActivity_createdById_occurredAt_idx" ON "ClientActivity"("createdById", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "ClientActivity_salesLeadId_operationId_key" ON "ClientActivity"("salesLeadId", "operationId");

-- CreateIndex
CREATE INDEX "ClientFollowUp_salesLeadId_status_dueAt_idx" ON "ClientFollowUp"("salesLeadId", "status", "dueAt");

-- CreateIndex
CREATE INDEX "ClientFollowUp_assigneeId_status_dueAt_idx" ON "ClientFollowUp"("assigneeId", "status", "dueAt");

-- CreateIndex
CREATE INDEX "SalesLeadOwnershipEvent_salesLeadId_createdAt_idx" ON "SalesLeadOwnershipEvent"("salesLeadId", "createdAt");

-- CreateIndex
CREATE INDEX "CrmOperationReceipt_expiresAt_idx" ON "CrmOperationReceipt"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "CrmOperationReceipt_actorId_operationId_key" ON "CrmOperationReceipt"("actorId", "operationId");

-- CreateIndex
CREATE UNIQUE INDEX "Intake_salesLeadId_key" ON "Intake"("salesLeadId");

-- AddForeignKey
ALTER TABLE "ClientSource" ADD CONSTRAINT "ClientSource_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesLead" ADD CONSTRAINT "SalesLead_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesLead" ADD CONSTRAINT "SalesLead_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesLead" ADD CONSTRAINT "SalesLead_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesLead" ADD CONSTRAINT "SalesLead_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "ClientSource"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesLead" ADD CONSTRAINT "SalesLead_lastOwnerId_fkey" FOREIGN KEY ("lastOwnerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesLead" ADD CONSTRAINT "SalesLead_protectedById_fkey" FOREIGN KEY ("protectedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientActivity" ADD CONSTRAINT "ClientActivity_salesLeadId_fkey" FOREIGN KEY ("salesLeadId") REFERENCES "SalesLead"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientActivity" ADD CONSTRAINT "ClientActivity_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientActivity" ADD CONSTRAINT "ClientActivity_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientFollowUp" ADD CONSTRAINT "ClientFollowUp_salesLeadId_fkey" FOREIGN KEY ("salesLeadId") REFERENCES "SalesLead"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientFollowUp" ADD CONSTRAINT "ClientFollowUp_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientFollowUp" ADD CONSTRAINT "ClientFollowUp_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesLeadOwnershipEvent" ADD CONSTRAINT "SalesLeadOwnershipEvent_salesLeadId_fkey" FOREIGN KEY ("salesLeadId") REFERENCES "SalesLead"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesLeadOwnershipEvent" ADD CONSTRAINT "SalesLeadOwnershipEvent_fromOwnerId_fkey" FOREIGN KEY ("fromOwnerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesLeadOwnershipEvent" ADD CONSTRAINT "SalesLeadOwnershipEvent_toOwnerId_fkey" FOREIGN KEY ("toOwnerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesLeadOwnershipEvent" ADD CONSTRAINT "SalesLeadOwnershipEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadPoolRule" ADD CONSTRAINT "LeadPoolRule_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmOperationReceipt" ADD CONSTRAINT "CrmOperationReceipt_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Intake" ADD CONSTRAINT "Intake_salesLeadId_fkey" FOREIGN KEY ("salesLeadId") REFERENCES "SalesLead"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CRM invariants (manually reviewed beyond Prisma's DMMF surface)
CREATE UNIQUE INDEX "SalesLead_one_open_per_client"
ON "SalesLead" ("clientId")
WHERE "closedAt" IS NULL;

ALTER TABLE "SalesLead"
ADD CONSTRAINT "SalesLead_closed_status_consistency"
CHECK (
  ("poolStatus" = 'CLOSED' AND "closedAt" IS NOT NULL)
  OR ("poolStatus" <> 'CLOSED' AND "closedAt" IS NULL)
),
ADD CONSTRAINT "SalesLead_pool_owner_consistency"
CHECK (
  ("poolStatus" = 'POOL' AND "ownerId" IS NULL AND "poolEnteredAt" IS NOT NULL)
  OR ("poolStatus" IN ('OWNED', 'WARNING') AND "ownerId" IS NOT NULL AND "poolEnteredAt" IS NULL)
  OR ("poolStatus" = 'CLOSED')
),
ADD CONSTRAINT "SalesLead_revision_nonnegative"
CHECK ("revision" >= 0);

ALTER TABLE "LeadPoolRule"
ADD CONSTRAINT "LeadPoolRule_singleton"
CHECK ("id" = 'default'),
ADD CONSTRAINT "LeadPoolRule_version_positive"
CHECK ("version" >= 1),
ADD CONSTRAINT "LeadPoolRule_warning_days_range"
CHECK ("warningDays" BETWEEN 1 AND 365),
ADD CONSTRAINT "LeadPoolRule_grace_days_range"
CHECK ("graceDays" BETWEEN 1 AND 90),
ADD CONSTRAINT "LeadPoolRule_first_follow_up_hours_range"
CHECK ("firstFollowUpHours" BETWEEN 1 AND 720),
ADD CONSTRAINT "LeadPoolRule_max_active_leads_range"
CHECK ("maxActiveLeads" IS NULL OR "maxActiveLeads" BETWEEN 1 AND 1000),
ADD CONSTRAINT "LeadPoolRule_timezone_nonempty"
CHECK (btrim("timezone") <> '');

CREATE OR REPLACE FUNCTION lawlink_prevent_crm_ownership_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'SalesLeadOwnershipEvent is append-only'
    USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "SalesLeadOwnershipEvent_append_only"
BEFORE UPDATE OR DELETE ON "SalesLeadOwnershipEvent"
FOR EACH ROW
EXECUTE FUNCTION lawlink_prevent_crm_ownership_event_mutation();

INSERT INTO "LeadPoolRule" (
  "id",
  "version",
  "enabled",
  "warningDays",
  "graceDays",
  "firstFollowUpHours",
  "timezone",
  "updatedAt"
)
VALUES (
  'default',
  1,
  true,
  7,
  3,
  24,
  'Asia/Shanghai',
  CURRENT_TIMESTAMP
)
ON CONFLICT ("id") DO NOTHING;

RESET lock_timeout;
