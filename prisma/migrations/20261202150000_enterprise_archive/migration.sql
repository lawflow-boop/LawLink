-- Task 4 pre-application migration。
-- 当前实现环境未连接共享/正式数据库，无法远程确认；本分支迁移按尚未应用处理。
-- 发布前查询 "_prisma_migrations"：若同名迁移已应用，不得在已应用后原地修改 checksum，必须新增后续迁移。
-- 不显式 BEGIN/COMMIT；不得假定整文件原子回滚，失败后按实际 catalog 状态检查并人工恢复。
-- lock_timeout 为 session 级设置；迁移会话结束自然失效。
SET lock_timeout = '5s';

-- 优先安装可信扩展；后续 DDL 失败时尽量降低重跑风险。
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- CreateEnum
CREATE TYPE "EnterpriseSourceType" AS ENUM ('AIQICHA_ENTERPRISE_EXPORT', 'MANUAL', 'YUANDIAN_ENRICHMENT');

-- CreateEnum
CREATE TYPE "EnterpriseContactKind" AS ENUM ('PRIMARY', 'OTHER');

-- CreateEnum
CREATE TYPE "EnterpriseIdentifierType" AS ENUM ('TAXPAYER_ID', 'REGISTRATION_NUMBER', 'ORGANIZATION_CODE', 'OTHER');

-- CreateEnum
CREATE TYPE "EnterpriseImportStatus" AS ENUM ('PREVIEW', 'RUNNING', 'COMPLETED', 'FAILED');

-- CreateTable
CREATE TABLE "EnterpriseArchive" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "normalizedName" TEXT NOT NULL,
    "unifiedSocialCreditCodeEncrypted" TEXT NOT NULL,
    "unifiedSocialCreditCodeBlind" TEXT NOT NULL,
    "unifiedSocialCreditCodeLast4" TEXT NOT NULL,
    "legalRepresentative" TEXT,
    "normalizedLegalRepresentative" TEXT,
    "registrationStatus" TEXT,
    "enterpriseType" TEXT,
    "registeredCapitalRaw" TEXT,
    "registeredCapitalAmount" DECIMAL(24,4),
    "registeredCapitalCurrency" TEXT,
    "registeredCapitalUnit" TEXT,
    "paidCapitalRaw" TEXT,
    "paidCapitalAmount" DECIMAL(24,4),
    "paidCapitalCurrency" TEXT,
    "paidCapitalUnit" TEXT,
    "establishedAt" DATE,
    "approvedAt" DATE,
    "businessTermRaw" TEXT,
    "province" TEXT,
    "city" TEXT,
    "district" TEXT,
    "registeredAddress" TEXT,
    "annualReportAddress" TEXT,
    "industry" TEXT,
    "insuredCount" INTEGER,
    "website" TEXT,
    "businessScope" TEXT,
    "notes" TEXT,
    "sourceType" "EnterpriseSourceType" NOT NULL,
    "sourceBatchId" TEXT,
    "sourceFileSha256" TEXT,
    "sourceRowNumber" INTEGER,
    "firstImportedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastImportedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EnterpriseArchive_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EnterprisePhone" (
    "id" TEXT NOT NULL,
    "enterpriseId" TEXT NOT NULL,
    "encryptedValue" TEXT NOT NULL,
    "blindIndex" TEXT NOT NULL,
    "last4" TEXT NOT NULL,
    "kind" "EnterpriseContactKind" NOT NULL DEFAULT 'OTHER',
    "sourceIndex" INTEGER,
    "isSourceManaged" BOOLEAN NOT NULL DEFAULT true,
    "sourceRowNumber" INTEGER,
    "verifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EnterprisePhone_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EnterpriseEmail" (
    "id" TEXT NOT NULL,
    "enterpriseId" TEXT NOT NULL,
    "encryptedValue" TEXT NOT NULL,
    "blindIndex" TEXT NOT NULL,
    "last4" TEXT NOT NULL,
    "domain" TEXT,
    "kind" "EnterpriseContactKind" NOT NULL DEFAULT 'OTHER',
    "sourceIndex" INTEGER,
    "isSourceManaged" BOOLEAN NOT NULL DEFAULT true,
    "sourceRowNumber" INTEGER,
    "verifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EnterpriseEmail_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EnterpriseFormerName" (
    "id" TEXT NOT NULL,
    "enterpriseId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "normalizedName" TEXT NOT NULL,
    "sourceBatchId" TEXT,
    "isSourceManaged" BOOLEAN NOT NULL DEFAULT true,
    "sourceRowNumber" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EnterpriseFormerName_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EnterpriseIdentifier" (
    "id" TEXT NOT NULL,
    "enterpriseId" TEXT NOT NULL,
    "type" "EnterpriseIdentifierType" NOT NULL,
    "label" TEXT,
    "encryptedValue" TEXT NOT NULL,
    "blindIndex" TEXT NOT NULL,
    "last4" TEXT NOT NULL,
    "sourceBatchId" TEXT,
    "isSourceManaged" BOOLEAN NOT NULL DEFAULT true,
    "sourceRowNumber" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EnterpriseIdentifier_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EnterpriseImportBatch" (
    "id" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "fileSha256" TEXT NOT NULL,
    "storagePath" TEXT NOT NULL,
    "importedById" TEXT NOT NULL,
    "status" "EnterpriseImportStatus" NOT NULL DEFAULT 'PREVIEW',
    "totalRows" INTEGER NOT NULL DEFAULT 0,
    "insertedRows" INTEGER NOT NULL DEFAULT 0,
    "updatedRows" INTEGER NOT NULL DEFAULT 0,
    "skippedRows" INTEGER NOT NULL DEFAULT 0,
    "failedRows" INTEGER NOT NULL DEFAULT 0,
    "errorSummary" JSONB,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EnterpriseImportBatch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EnterpriseArchive_unifiedSocialCreditCodeBlind_key" ON "EnterpriseArchive"("unifiedSocialCreditCodeBlind");

-- CreateIndex
CREATE INDEX "EnterpriseArchive_normalizedName_idx" ON "EnterpriseArchive"("normalizedName");

-- CreateIndex
CREATE INDEX "EnterpriseArchive_normalizedLegalRepresentative_idx" ON "EnterpriseArchive"("normalizedLegalRepresentative");

-- CreateIndex
CREATE INDEX "EnterpriseArchive_province_city_district_idx" ON "EnterpriseArchive"("province", "city", "district");

-- CreateIndex
CREATE INDEX "EnterpriseArchive_industry_idx" ON "EnterpriseArchive"("industry");

-- CreateIndex
CREATE INDEX "EnterpriseArchive_registrationStatus_idx" ON "EnterpriseArchive"("registrationStatus");

-- CreateIndex
CREATE INDEX "EnterpriseArchive_sourceBatchId_idx" ON "EnterpriseArchive"("sourceBatchId");

-- CreateIndex
CREATE INDEX "EnterprisePhone_blindIndex_idx" ON "EnterprisePhone"("blindIndex");

-- CreateIndex
CREATE UNIQUE INDEX "EnterprisePhone_enterpriseId_blindIndex_key" ON "EnterprisePhone"("enterpriseId", "blindIndex");

-- CreateIndex
CREATE UNIQUE INDEX "EnterprisePhone_enterpriseId_primary_key"
ON "EnterprisePhone"("enterpriseId")
WHERE "kind" = 'PRIMARY';

-- CreateIndex
CREATE INDEX "EnterpriseEmail_blindIndex_idx" ON "EnterpriseEmail"("blindIndex");

-- CreateIndex
CREATE UNIQUE INDEX "EnterpriseEmail_enterpriseId_blindIndex_key" ON "EnterpriseEmail"("enterpriseId", "blindIndex");

-- CreateIndex
CREATE UNIQUE INDEX "EnterpriseEmail_enterpriseId_primary_key"
ON "EnterpriseEmail"("enterpriseId")
WHERE "kind" = 'PRIMARY';

-- CreateIndex
CREATE INDEX "EnterpriseFormerName_normalizedName_idx" ON "EnterpriseFormerName"("normalizedName");

-- CreateIndex
CREATE UNIQUE INDEX "EnterpriseFormerName_enterpriseId_normalizedName_key" ON "EnterpriseFormerName"("enterpriseId", "normalizedName");

-- CreateIndex
CREATE INDEX "EnterpriseFormerName_sourceBatchId_idx" ON "EnterpriseFormerName"("sourceBatchId");

-- CreateIndex
CREATE INDEX "EnterpriseIdentifier_enterpriseId_idx" ON "EnterpriseIdentifier"("enterpriseId");

-- CreateIndex
CREATE UNIQUE INDEX "EnterpriseIdentifier_blindIndex_key" ON "EnterpriseIdentifier"("blindIndex");

-- CreateIndex
CREATE INDEX "EnterpriseIdentifier_sourceBatchId_idx" ON "EnterpriseIdentifier"("sourceBatchId");

-- CreateIndex
CREATE UNIQUE INDEX "EnterpriseImportBatch_fileSha256_key" ON "EnterpriseImportBatch"("fileSha256");

-- CreateIndex
CREATE INDEX "EnterpriseImportBatch_status_createdAt_idx" ON "EnterpriseImportBatch"("status", "createdAt");

-- AddCheckConstraint
ALTER TABLE "EnterpriseArchive"
ADD CONSTRAINT "EnterpriseArchive_registeredCapitalAmount_nonnegative" CHECK ("registeredCapitalAmount" >= 0),
ADD CONSTRAINT "EnterpriseArchive_paidCapitalAmount_nonnegative" CHECK ("paidCapitalAmount" >= 0),
ADD CONSTRAINT "EnterpriseArchive_insuredCount_nonnegative" CHECK ("insuredCount" >= 0),
ADD CONSTRAINT "EnterpriseArchive_unifiedSocialCreditCodeBlind_format" CHECK ("unifiedSocialCreditCodeBlind" ~ '^[0-9a-f]{64}$'),
ADD CONSTRAINT "EnterpriseArchive_unifiedSocialCreditCodeLast4_format" CHECK ("unifiedSocialCreditCodeLast4" ~ '^[A-Za-z0-9]{4}$');

-- AddCheckConstraint
ALTER TABLE "EnterpriseIdentifier"
ADD CONSTRAINT "EnterpriseIdentifier_other_label_required"
CHECK ("type" <> 'OTHER' OR ("label" IS NOT NULL AND btrim("label") <> '')),
ADD CONSTRAINT "EnterpriseIdentifier_blindIndex_format" CHECK ("blindIndex" ~ '^[0-9a-f]{64}$'),
ADD CONSTRAINT "EnterpriseIdentifier_last4_format" CHECK ("last4" ~ '^[A-Za-z0-9]{4}$');

-- AddCheckConstraint
ALTER TABLE "EnterprisePhone"
ADD CONSTRAINT "EnterprisePhone_blindIndex_format" CHECK ("blindIndex" ~ '^[0-9a-f]{64}$'),
ADD CONSTRAINT "EnterprisePhone_last4_format" CHECK ("last4" ~ '^[A-Za-z0-9]{4}$');

-- AddCheckConstraint
ALTER TABLE "EnterpriseEmail"
ADD CONSTRAINT "EnterpriseEmail_blindIndex_format" CHECK ("blindIndex" ~ '^[0-9a-f]{64}$'),
ADD CONSTRAINT "EnterpriseEmail_last4_format" CHECK ("last4" ~ '^[A-Za-z0-9]{4}$');

-- AddForeignKey
ALTER TABLE "EnterpriseArchive" ADD CONSTRAINT "EnterpriseArchive_sourceBatchId_fkey" FOREIGN KEY ("sourceBatchId") REFERENCES "EnterpriseImportBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EnterprisePhone" ADD CONSTRAINT "EnterprisePhone_enterpriseId_fkey" FOREIGN KEY ("enterpriseId") REFERENCES "EnterpriseArchive"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EnterpriseEmail" ADD CONSTRAINT "EnterpriseEmail_enterpriseId_fkey" FOREIGN KEY ("enterpriseId") REFERENCES "EnterpriseArchive"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EnterpriseFormerName" ADD CONSTRAINT "EnterpriseFormerName_enterpriseId_fkey" FOREIGN KEY ("enterpriseId") REFERENCES "EnterpriseArchive"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EnterpriseFormerName" ADD CONSTRAINT "EnterpriseFormerName_sourceBatchId_fkey" FOREIGN KEY ("sourceBatchId") REFERENCES "EnterpriseImportBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EnterpriseIdentifier" ADD CONSTRAINT "EnterpriseIdentifier_enterpriseId_fkey" FOREIGN KEY ("enterpriseId") REFERENCES "EnterpriseArchive"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EnterpriseIdentifier" ADD CONSTRAINT "EnterpriseIdentifier_sourceBatchId_fkey" FOREIGN KEY ("sourceBatchId") REFERENCES "EnterpriseImportBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EnterpriseImportBatch" ADD CONSTRAINT "EnterpriseImportBatch_importedById_fkey" FOREIGN KEY ("importedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Document domain-separated blind indexes
COMMENT ON COLUMN "EnterpriseArchive"."unifiedSocialCreditCodeBlind"
IS 'HMAC-SHA256 domain=ENTERPRISE_USCC; output=lowercase 64-char hex; input=normalized USCC';

COMMENT ON COLUMN "EnterpriseIdentifier"."blindIndex"
IS 'HMAC-SHA256 domain=ENTERPRISE_IDENTIFIER:<type>[:<label>]; output=lowercase 64-char hex; input=normalized identifier';

-- EnterpriseArchive 只允许软删除
CREATE OR REPLACE FUNCTION lawlink_prevent_enterprise_archive_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'EnterpriseArchive 禁止硬删除，请设置 deletedAt 软删除';
END;
$$;

CREATE TRIGGER "EnterpriseArchive_no_delete"
BEFORE DELETE ON "EnterpriseArchive"
FOR EACH ROW
EXECUTE FUNCTION lawlink_prevent_enterprise_archive_delete();

-- CreateIndex
CREATE INDEX "EnterpriseArchive_normalizedName_trgm"
ON "EnterpriseArchive" USING GIN ("normalizedName" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "EnterpriseArchive_legalRepresentative_trgm"
ON "EnterpriseArchive" USING GIN ("normalizedLegalRepresentative" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "EnterpriseFormerName_normalizedName_trgm"
ON "EnterpriseFormerName" USING GIN ("normalizedName" gin_trgm_ops);

-- 成功路径绝不泄漏 lock_timeout 到后续迁移，并在末尾显式恢复 session 配置。
-- 失败路径依赖连接关闭；RESET 仅在当前 migration session 成功抵达末尾时执行。
RESET lock_timeout;
