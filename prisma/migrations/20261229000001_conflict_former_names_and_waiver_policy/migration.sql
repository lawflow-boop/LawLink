-- AlterTable
ALTER TABLE "Client" ADD COLUMN "formerNames" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "Party" ADD COLUMN "formerNames" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "ConflictWaiver" ADD COLUMN "secondaryDocumentId" TEXT,
ADD COLUMN "verifiedSeparateMatter" BOOLEAN NOT NULL DEFAULT false;
