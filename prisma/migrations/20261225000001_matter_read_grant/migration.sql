-- 本地库已单独建表，后续 deploy 可登记同一迁移。外键仅定义在新表上。
CREATE TABLE IF NOT EXISTS "MatterReadGrant" (
    "id" TEXT PRIMARY KEY,
    "matterId" TEXT NOT NULL REFERENCES "Matter"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "grantedBy" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "reason" TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "MatterReadGrant_matterId_userId_revokedAt_idx" ON "MatterReadGrant"("matterId", "userId", "revokedAt");
CREATE INDEX IF NOT EXISTS "MatterReadGrant_userId_revokedAt_expiresAt_idx" ON "MatterReadGrant"("userId", "revokedAt", "expiresAt");
