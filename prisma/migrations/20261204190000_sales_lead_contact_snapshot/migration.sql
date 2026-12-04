-- Additive, backward-compatible SalesLead contact snapshot columns.
-- Roll back the application before rollback; dropping these columns causes loss of snapshots.
SET lock_timeout = '5s';

ALTER TABLE "SalesLead"
ADD COLUMN "contactName" TEXT,
ADD COLUMN "contactPhone" TEXT;

-- Restore session configuration on the successful path; a failed migration
-- releases it when the migration connection closes.
RESET lock_timeout;
