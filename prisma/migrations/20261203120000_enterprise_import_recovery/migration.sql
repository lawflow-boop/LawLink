-- Task 8 recovery hardening。
-- 发布前查询 "_prisma_migrations"：已应用迁移不得原地修改，只能新增后续迁移。
SET lock_timeout = '5s';

CREATE TYPE "EnterpriseImportRowStatus" AS ENUM (
  'INSERTED',
  'UPDATED',
  'SKIPPED',
  'FAILED'
);

ALTER TABLE "EnterpriseImportBatch"
ADD COLUMN "processingToken" TEXT,
ADD COLUMN "leaseUntil" TIMESTAMP(3),
ADD COLUMN "attempt" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "EnterpriseImportRowResult" (
  "id" TEXT NOT NULL,
  "batchId" TEXT NOT NULL,
  "rowNumber" INTEGER NOT NULL,
  "rowHash" TEXT NOT NULL,
  "status" "EnterpriseImportRowStatus" NOT NULL,
  "enterpriseId" TEXT,
  "errorCode" TEXT,
  "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "EnterpriseImportRowResult_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EnterpriseImportRowResult_batchId_rowNumber_key"
ON "EnterpriseImportRowResult"("batchId", "rowNumber");

CREATE INDEX "EnterpriseImportRowResult_batchId_status_idx"
ON "EnterpriseImportRowResult"("batchId", "status");

CREATE INDEX "EnterpriseImportBatch_status_leaseUntil_idx"
ON "EnterpriseImportBatch"("status", "leaseUntil");

ALTER TABLE "EnterpriseImportRowResult"
ADD CONSTRAINT "EnterpriseImportRowResult_rowNumber_positive"
CHECK ("rowNumber" > 0),
ADD CONSTRAINT "EnterpriseImportRowResult_rowHash_format"
CHECK ("rowHash" ~ '^[0-9a-f]{64}$');

ALTER TABLE "EnterpriseImportRowResult"
ADD CONSTRAINT "EnterpriseImportRowResult_batchId_fkey"
FOREIGN KEY ("batchId") REFERENCES "EnterpriseImportBatch"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

-- 成功路径恢复 session 配置；失败路径依赖迁移连接关闭。
RESET lock_timeout;
