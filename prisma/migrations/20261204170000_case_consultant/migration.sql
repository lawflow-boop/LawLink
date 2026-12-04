-- Add the built-in case consultant role without changing existing accounts.
ALTER TYPE "UserRole" ADD VALUE 'CASE_CONSULTANT';

-- Keep sales attribution on the intake. No MatterMember row is created for
-- either field, so sales attribution never becomes case-body access.
ALTER TABLE "Intake"
ADD COLUMN "intakeAdvisorId" TEXT,
ADD COLUMN "caseConsultantId" TEXT;

CREATE INDEX "Intake_intakeAdvisorId_idx" ON "Intake"("intakeAdvisorId");
CREATE INDEX "Intake_caseConsultantId_idx" ON "Intake"("caseConsultantId");

ALTER TABLE "Intake"
ADD CONSTRAINT "Intake_intakeAdvisorId_fkey"
FOREIGN KEY ("intakeAdvisorId") REFERENCES "User"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Intake"
ADD CONSTRAINT "Intake_caseConsultantId_fkey"
FOREIGN KEY ("caseConsultantId") REFERENCES "User"("id")
ON DELETE SET NULL ON UPDATE CASCADE;
