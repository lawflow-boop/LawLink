-- Keep existing indexes that Prisma cannot represent and limit migration lock waits.
SET lock_timeout = '5s';

-- ClientActivity belongs to a Client both directly and through its SalesLead.
-- Existing databases created from 20261203140000 do not have clientId yet.
ALTER TABLE "ClientActivity"
ADD COLUMN IF NOT EXISTS "clientId" TEXT;

UPDATE "ClientActivity" AS activity
SET "clientId" = lead."clientId"
FROM "SalesLead" AS lead
WHERE activity."salesLeadId" = lead."id"
  AND activity."clientId" IS NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "ClientActivity" AS activity
    JOIN "SalesLead" AS lead ON lead."id" = activity."salesLeadId"
    WHERE activity."clientId" IS DISTINCT FROM lead."clientId"
  ) THEN
    RAISE EXCEPTION
      'ClientActivity.clientId does not match its SalesLead.clientId'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

ALTER TABLE "ClientActivity"
ALTER COLUMN "clientId" SET NOT NULL;

CREATE INDEX IF NOT EXISTS "ClientActivity_clientId_occurredAt_idx"
ON "ClientActivity"("clientId", "occurredAt");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'ClientActivity_clientId_fkey'
      AND conrelid = '"ClientActivity"'::regclass
  ) THEN
    ALTER TABLE "ClientActivity"
    ADD CONSTRAINT "ClientActivity_clientId_fkey"
    FOREIGN KEY ("clientId") REFERENCES "Client"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION lawlink_validate_client_activity_client()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  lead_client_id TEXT;
BEGIN
  -- Serialize with SalesLead.clientId changes so a concurrent activity insert
  -- cannot validate against a value that is being replaced.
  SELECT "clientId"
  INTO lead_client_id
  FROM "SalesLead"
  WHERE "id" = NEW."salesLeadId"
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ClientActivity references a missing SalesLead'
      USING ERRCODE = '23503',
            CONSTRAINT = 'ClientActivity_salesLead_client_consistency';
  END IF;

  IF NEW."clientId" IS DISTINCT FROM lead_client_id THEN
    RAISE EXCEPTION
      'ClientActivity.clientId must equal SalesLead.clientId'
      USING ERRCODE = '23514',
            CONSTRAINT = 'ClientActivity_salesLead_client_consistency';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "ClientActivity_salesLead_client_consistency"
ON "ClientActivity";
CREATE TRIGGER "ClientActivity_salesLead_client_consistency"
BEFORE INSERT OR UPDATE ON "ClientActivity"
FOR EACH ROW
EXECUTE FUNCTION lawlink_validate_client_activity_client();

CREATE OR REPLACE FUNCTION lawlink_prevent_sales_lead_client_change_with_activity()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."clientId" IS DISTINCT FROM OLD."clientId"
    AND EXISTS (
      SELECT 1
      FROM "ClientActivity"
      WHERE "salesLeadId" = NEW."id"
    )
  THEN
    RAISE EXCEPTION
      'SalesLead.clientId cannot change after activities exist'
      USING ERRCODE = '23514',
            CONSTRAINT = 'SalesLead_client_activity_consistency';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "SalesLead_client_activity_consistency"
ON "SalesLead";
CREATE TRIGGER "SalesLead_client_activity_consistency"
BEFORE UPDATE OF "clientId" ON "SalesLead"
FOR EACH ROW
EXECUTE FUNCTION lawlink_prevent_sales_lead_client_change_with_activity();

-- Tighten the initial Task 2 constraints to the product input ranges.
ALTER TABLE "LeadPoolRule"
DROP CONSTRAINT IF EXISTS "LeadPoolRule_warning_days_range",
DROP CONSTRAINT IF EXISTS "LeadPoolRule_grace_days_range",
DROP CONSTRAINT IF EXISTS "LeadPoolRule_max_active_leads_range",
ADD CONSTRAINT "LeadPoolRule_warning_days_range"
CHECK ("warningDays" BETWEEN 1 AND 365),
ADD CONSTRAINT "LeadPoolRule_grace_days_range"
CHECK ("graceDays" BETWEEN 1 AND 90),
ADD CONSTRAINT "LeadPoolRule_max_active_leads_range"
CHECK ("maxActiveLeads" IS NULL OR "maxActiveLeads" BETWEEN 1 AND 1000);

-- Ownership history is append-only. Users are deactivated instead of hard-deleted.
ALTER TABLE "SalesLeadOwnershipEvent"
DROP CONSTRAINT IF EXISTS "SalesLeadOwnershipEvent_fromOwnerId_fkey",
DROP CONSTRAINT IF EXISTS "SalesLeadOwnershipEvent_toOwnerId_fkey",
DROP CONSTRAINT IF EXISTS "SalesLeadOwnershipEvent_actorId_fkey",
ADD CONSTRAINT "SalesLeadOwnershipEvent_fromOwnerId_fkey"
FOREIGN KEY ("fromOwnerId") REFERENCES "User"("id")
ON DELETE RESTRICT ON UPDATE CASCADE,
ADD CONSTRAINT "SalesLeadOwnershipEvent_toOwnerId_fkey"
FOREIGN KEY ("toOwnerId") REFERENCES "User"("id")
ON DELETE RESTRICT ON UPDATE CASCADE,
ADD CONSTRAINT "SalesLeadOwnershipEvent_actorId_fkey"
FOREIGN KEY ("actorId") REFERENCES "User"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION lawlink_prevent_crm_ownership_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'SalesLeadOwnershipEvent is append-only'
    USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS "SalesLeadOwnershipEvent_append_only"
ON "SalesLeadOwnershipEvent";
CREATE TRIGGER "SalesLeadOwnershipEvent_append_only"
BEFORE UPDATE OR DELETE ON "SalesLeadOwnershipEvent"
FOR EACH ROW
EXECUTE FUNCTION lawlink_prevent_crm_ownership_event_mutation();

DROP TRIGGER IF EXISTS "SalesLeadOwnershipEvent_append_only_truncate"
ON "SalesLeadOwnershipEvent";
CREATE TRIGGER "SalesLeadOwnershipEvent_append_only_truncate"
BEFORE TRUNCATE ON "SalesLeadOwnershipEvent"
FOR EACH STATEMENT
EXECUTE FUNCTION lawlink_prevent_crm_ownership_event_mutation();

RESET lock_timeout;
