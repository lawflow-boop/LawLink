-- CreateTable
CREATE TABLE "Reimbursement" (
    "id" TEXT NOT NULL,
    "applicantId" TEXT NOT NULL,
    "matterId" TEXT,
    "category" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "spentAt" DATE NOT NULL,
    "note" TEXT NOT NULL,
    "files" JSONB NOT NULL,
    "voucher" TEXT,
    "primaryHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewerId" TEXT,
    "opinion" TEXT,
    "decidedAt" TIMESTAMP(3),
    "clerkId" TEXT,
    "processedAt" TIMESTAMP(3),
    "financeNote" TEXT,
    "paidAt" DATE,
    "receipt" TEXT,
    "feeEntryId" TEXT,
    "priorId" TEXT,
    "reversedById" TEXT,
    "reversedAt" TIMESTAMP(3),
    "reversalReason" TEXT,

    CONSTRAINT "Reimbursement_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "Reimbursement"
 ADD CHECK (amount > 0 AND jsonb_typeof(files)='array' AND jsonb_array_length(files) BETWEEN 1 AND 6),
 ADD CHECK (status IN ('PENDING','CANCELLED','REJECTED','APPROVED','RETURNED','TERMINATED','POSTED','REVERSED')),
 ADD CHECK ("applicantId" IS DISTINCT FROM "reviewerId"),
 ADD CHECK ((status IN ('PENDING','CANCELLED')) = ("reviewerId" IS NULL)),
 ADD CHECK (("reviewerId" IS NULL) = ("decidedAt" IS NULL)),
 ADD CHECK ((status IN ('RETURNED','TERMINATED','POSTED','REVERSED')) = ("clerkId" IS NOT NULL)),
 ADD CHECK (("clerkId" IS NULL) = ("processedAt" IS NULL)),
 ADD CHECK ((status IN ('POSTED','REVERSED')) = ("paidAt" IS NOT NULL)),
 ADD CHECK (("paidAt" IS NULL) = (receipt IS NULL) AND "paidAt" >= "spentAt"),
 ADD CHECK (("feeEntryId" IS NOT NULL) = ("matterId" IS NOT NULL AND "paidAt" IS NOT NULL)),
 ADD CHECK ((status='REVERSED') = ("reversedById" IS NOT NULL)),
 ADD CHECK (("reversedById" IS NULL) = ("reversedAt" IS NULL));

CREATE UNIQUE INDEX reimbursement_live_voucher ON "Reimbursement"(voucher)
 WHERE status IN ('PENDING','APPROVED','POSTED');
CREATE UNIQUE INDEX reimbursement_live_hash ON "Reimbursement"("primaryHash")
 WHERE status IN ('PENDING','APPROVED','POSTED');

-- CreateIndex
CREATE UNIQUE INDEX "Reimbursement_feeEntryId_key" ON "Reimbursement"("feeEntryId");

-- CreateIndex
CREATE INDEX "Reimbursement_applicantId_submittedAt_idx" ON "Reimbursement"("applicantId", "submittedAt");

-- CreateIndex
CREATE INDEX "Reimbursement_matterId_status_idx" ON "Reimbursement"("matterId", "status");

-- CreateIndex
CREATE INDEX "Reimbursement_status_submittedAt_idx" ON "Reimbursement"("status", "submittedAt");

-- AddForeignKey
ALTER TABLE "Reimbursement" ADD CONSTRAINT "Reimbursement_applicantId_fkey" FOREIGN KEY ("applicantId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reimbursement" ADD CONSTRAINT "Reimbursement_matterId_fkey" FOREIGN KEY ("matterId") REFERENCES "Matter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reimbursement" ADD CONSTRAINT "Reimbursement_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reimbursement" ADD CONSTRAINT "Reimbursement_clerkId_fkey" FOREIGN KEY ("clerkId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reimbursement" ADD CONSTRAINT "Reimbursement_feeEntryId_fkey" FOREIGN KEY ("feeEntryId") REFERENCES "FeeEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reimbursement" ADD CONSTRAINT "Reimbursement_priorId_fkey" FOREIGN KEY ("priorId") REFERENCES "Reimbursement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reimbursement" ADD CONSTRAINT "Reimbursement_reversedById_fkey" FOREIGN KEY ("reversedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
