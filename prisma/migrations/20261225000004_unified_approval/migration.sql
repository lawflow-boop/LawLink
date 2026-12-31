-- Unified Approval Model (2026-12-25)
-- CreateEnum
CREATE TYPE "ApprovalSignMode" AS ENUM ('SERIAL', 'AND', 'OR');
CREATE TYPE "ApprovalRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'RETURNED', 'CANCELLED');
CREATE TYPE "ApprovalStepStage" AS ENUM ('TEAM_LEADER', 'FIRM');
CREATE TYPE "ApprovalStepStatus" AS ENUM ('WAITING', 'ACTIVE', 'APPROVED', 'REJECTED', 'RETURNED', 'SKIPPED', 'CANCELLED');
CREATE TYPE "ApprovalAssigneeStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'RETURNED', 'SKIPPED');

-- CreateTable: SealDocType
CREATE TABLE "SealDocType" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SealDocType_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SealDocType_name_key" ON "SealDocType"("name");
CREATE INDEX "SealDocType_active_sortOrder_idx" ON "SealDocType"("active", "sortOrder");

-- CreateTable: ApprovalRoute
CREATE TABLE "ApprovalRoute" (
    "id" TEXT NOT NULL,
    "action" "ApprovalAction" NOT NULL,
    "name" TEXT NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "sealTypes" "SealType"[] NOT NULL DEFAULT ARRAY[]::"SealType"[],
    "sealDocTypeIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "matterCategories" "MatterCategory"[] NOT NULL DEFAULT ARRAY[]::"MatterCategory"[],
    "isTeamAffair" BOOLEAN,
    "signMode" "ApprovalSignMode" NOT NULL DEFAULT 'OR',
    "approverUserIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "useDirectorDefault" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ApprovalRoute_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "ApprovalRoute"
  ADD CONSTRAINT "approval_route_approvers_check"
  CHECK (("useDirectorDefault" = true AND cardinality("approverUserIds") = 0)
      OR ("useDirectorDefault" = false AND cardinality("approverUserIds") > 0));

CREATE INDEX "ApprovalRoute_action_active_isDefault_priority_idx"
  ON "ApprovalRoute"("action", "active", "isDefault", "priority");
CREATE UNIQUE INDEX "approval_route_one_default"
  ON "ApprovalRoute"("action") WHERE "active" = true AND "isDefault" = true;

-- CreateTable: ApprovalRequest
CREATE TABLE "ApprovalRequest" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "requesterId" TEXT NOT NULL,
    "matterId" TEXT,
    "isTeamAffair" BOOLEAN NOT NULL DEFAULT false,
    "teamId" TEXT,
    "status" "ApprovalRequestStatus" NOT NULL DEFAULT 'PENDING',
    "priorRequestId" TEXT,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ApprovalRequest_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "ApprovalRequest"
  ADD CONSTRAINT "approval_request_completed_check"
  CHECK (("status" = 'PENDING') = ("completedAt" IS NULL));

CREATE UNIQUE INDEX "ApprovalRequest_code_key" ON "ApprovalRequest"("code");
CREATE INDEX "ApprovalRequest_status_submittedAt_idx" ON "ApprovalRequest"("status", "submittedAt");
CREATE INDEX "ApprovalRequest_requesterId_submittedAt_idx" ON "ApprovalRequest"("requesterId", "submittedAt");
CREATE INDEX "ApprovalRequest_matterId_idx" ON "ApprovalRequest"("matterId");

-- CreateTable: ApprovalItem
CREATE TABLE "ApprovalItem" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "action" "ApprovalAction" NOT NULL,
    "bizType" TEXT NOT NULL,
    "bizId" TEXT NOT NULL,
    "subKey" TEXT NOT NULL DEFAULT '',
    "matchedRouteId" TEXT,
    "matchSnapshot" JSONB NOT NULL,
    "status" "ApprovalRequestStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ApprovalItem_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ApprovalItem_requestId_idx" ON "ApprovalItem"("requestId");
CREATE INDEX "ApprovalItem_bizType_bizId_status_idx" ON "ApprovalItem"("bizType", "bizId", "status");
CREATE UNIQUE INDEX "approval_item_live_biz"
  ON "ApprovalItem"("bizType", "bizId", "action", "subKey") WHERE "status" = 'PENDING';

-- CreateTable: ApprovalStep
CREATE TABLE "ApprovalStep" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "stepOrder" INTEGER NOT NULL,
    "stage" "ApprovalStepStage" NOT NULL,
    "signMode" "ApprovalSignMode" NOT NULL,
    "itemIds" TEXT[] NOT NULL,
    "status" "ApprovalStepStatus" NOT NULL DEFAULT 'WAITING',
    "skipReason" TEXT,
    "activatedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "ApprovalStep_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ApprovalStep_requestId_stepOrder_key" ON "ApprovalStep"("requestId", "stepOrder");
CREATE INDEX "ApprovalStep_requestId_status_idx" ON "ApprovalStep"("requestId", "status");

-- CreateTable: ApprovalStepAssignee
CREATE TABLE "ApprovalStepAssignee" (
    "id" TEXT NOT NULL,
    "stepId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" "ApprovalAssigneeStatus" NOT NULL DEFAULT 'PENDING',
    "note" TEXT,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "ApprovalStepAssignee_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ApprovalStepAssignee_stepId_userId_key" ON "ApprovalStepAssignee"("stepId", "userId");
CREATE INDEX "ApprovalStepAssignee_userId_status_idx" ON "ApprovalStepAssignee"("userId", "status");

-- AlterTable: SealRequest
ALTER TABLE "SealRequest"
  ADD COLUMN "sealTypes" "SealType"[] NOT NULL DEFAULT ARRAY[]::"SealType"[],
  ADD COLUMN "sealDocTypeId" TEXT,
  ADD COLUMN "sealDocTypeLabel" TEXT,
  ADD COLUMN "approvalRequestId" TEXT;

UPDATE "SealRequest" SET "sealTypes" = ARRAY["sealType"] WHERE cardinality("sealTypes") = 0;

CREATE UNIQUE INDEX "SealRequest_approvalRequestId_key" ON "SealRequest"("approvalRequestId");

-- AlterTable: Reimbursement
ALTER TABLE "Reimbursement" ADD COLUMN "approvalRequestId" TEXT;
CREATE UNIQUE INDEX "Reimbursement_approvalRequestId_key" ON "Reimbursement"("approvalRequestId");

-- AlterTable: IntakeRevision
ALTER TABLE "IntakeRevision" ADD COLUMN "approvalRequestId" TEXT;
CREATE UNIQUE INDEX "IntakeRevision_approvalRequestId_key" ON "IntakeRevision"("approvalRequestId");

-- AlterTable: ArchiveRecord
ALTER TABLE "ArchiveRecord" ADD COLUMN "approvalRequestId" TEXT;
CREATE UNIQUE INDEX "ArchiveRecord_approvalRequestId_key" ON "ArchiveRecord"("approvalRequestId");

-- AlterTable: archive_borrow_request
ALTER TABLE "archive_borrow_request" ADD COLUMN "approvalRequestId" TEXT;
CREATE UNIQUE INDEX "archive_borrow_request_approvalRequestId_key" ON "archive_borrow_request"("approvalRequestId");

-- AlterTable: InvoiceRequest
ALTER TABLE "InvoiceRequest" ADD COLUMN "approvalRequestId" TEXT;
CREATE UNIQUE INDEX "InvoiceRequest_approvalRequestId_key" ON "InvoiceRequest"("approvalRequestId");

-- AddForeignKey
ALTER TABLE "ApprovalRequest" ADD CONSTRAINT "ApprovalRequest_requesterId_fkey" FOREIGN KEY ("requesterId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ApprovalRequest" ADD CONSTRAINT "ApprovalRequest_matterId_fkey" FOREIGN KEY ("matterId") REFERENCES "Matter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ApprovalRequest" ADD CONSTRAINT "ApprovalRequest_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ApprovalRequest" ADD CONSTRAINT "ApprovalRequest_priorRequestId_fkey" FOREIGN KEY ("priorRequestId") REFERENCES "ApprovalRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ApprovalItem" ADD CONSTRAINT "ApprovalItem_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "ApprovalRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ApprovalItem" ADD CONSTRAINT "ApprovalItem_matchedRouteId_fkey" FOREIGN KEY ("matchedRouteId") REFERENCES "ApprovalRoute"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ApprovalStep" ADD CONSTRAINT "ApprovalStep_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "ApprovalRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ApprovalStepAssignee" ADD CONSTRAINT "ApprovalStepAssignee_stepId_fkey" FOREIGN KEY ("stepId") REFERENCES "ApprovalStep"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ApprovalStepAssignee" ADD CONSTRAINT "ApprovalStepAssignee_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "SealRequest" ADD CONSTRAINT "SealRequest_sealDocTypeId_fkey" FOREIGN KEY ("sealDocTypeId") REFERENCES "SealDocType"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SealRequest" ADD CONSTRAINT "SealRequest_approvalRequestId_fkey" FOREIGN KEY ("approvalRequestId") REFERENCES "ApprovalRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Reimbursement" ADD CONSTRAINT "Reimbursement_approvalRequestId_fkey" FOREIGN KEY ("approvalRequestId") REFERENCES "ApprovalRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "IntakeRevision" ADD CONSTRAINT "IntakeRevision_approvalRequestId_fkey" FOREIGN KEY ("approvalRequestId") REFERENCES "ApprovalRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ArchiveRecord" ADD CONSTRAINT "ArchiveRecord_approvalRequestId_fkey" FOREIGN KEY ("approvalRequestId") REFERENCES "ApprovalRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "archive_borrow_request" ADD CONSTRAINT "archive_borrow_request_approvalRequestId_fkey" FOREIGN KEY ("approvalRequestId") REFERENCES "ApprovalRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InvoiceRequest" ADD CONSTRAINT "InvoiceRequest_approvalRequestId_fkey" FOREIGN KEY ("approvalRequestId") REFERENCES "ApprovalRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Seed default SealDocType checklist (idempotent)
INSERT INTO "SealDocType" ("id", "name", "sortOrder", "active", "createdAt", "updatedAt") VALUES
  ('sdt_legal_opinion', '法律意见书', 10, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('sdt_due_diligence', '尽职调查报告', 20, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('sdt_lawyer_letter', '律师函', 30, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('sdt_complaint', '起诉状', 40, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('sdt_engagement', '委托代理合同', 50, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('sdt_poa', '授权委托书', 60, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('sdt_other', '其他', 999, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("name") DO NOTHING;
