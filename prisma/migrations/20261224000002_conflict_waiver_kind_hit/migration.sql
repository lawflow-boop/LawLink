-- CreateEnum
CREATE TYPE "ConflictWaiverKind" AS ENUM ('WAIVER', 'NOT_SAME_SUBJECT');

-- AlterTable
ALTER TABLE "ConflictWaiver" ADD COLUMN     "hitId" TEXT,
ADD COLUMN     "kind" "ConflictWaiverKind" NOT NULL DEFAULT 'WAIVER';

-- CreateIndex
CREATE INDEX "ConflictWaiver_hitId_idx" ON "ConflictWaiver"("hitId");
