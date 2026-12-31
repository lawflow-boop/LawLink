-- CreateTable
CREATE TABLE "ConflictWaiver" (
    "id" TEXT NOT NULL,
    "checkId" TEXT NOT NULL,
    "approverId" TEXT NOT NULL,
    "documentId" TEXT,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConflictWaiver_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ConflictWaiver_checkId_idx" ON "ConflictWaiver"("checkId");

-- AddForeignKey
ALTER TABLE "ConflictWaiver" ADD CONSTRAINT "ConflictWaiver_checkId_fkey" FOREIGN KEY ("checkId") REFERENCES "ConflictCheck"("id") ON DELETE RESTRICT ON UPDATE CASCADE;