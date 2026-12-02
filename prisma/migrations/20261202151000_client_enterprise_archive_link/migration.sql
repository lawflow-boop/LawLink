-- Client 关联独立迁移，避免与企业档案建表共享锁窗口。
-- 部署要求：先完成一致性备份，并在维护窗口执行。
-- 无默认值的 ADD COLUMN 仅更新 catalog；CREATE INDEX 仍可能等待表锁。
-- lock_timeout 触发时 Prisma 会回滚本次迁移，应择低峰重新执行。
SET LOCAL lock_timeout = '5s';

-- AlterTable
ALTER TABLE "Client" ADD COLUMN "enterpriseArchiveId" TEXT;

-- CreateIndex
CREATE INDEX "Client_enterpriseArchiveId_idx" ON "Client"("enterpriseArchiveId");

-- AddForeignKey
ALTER TABLE "Client" ADD CONSTRAINT "Client_enterpriseArchiveId_fkey" FOREIGN KEY ("enterpriseArchiveId") REFERENCES "EnterpriseArchive"("id") ON DELETE SET NULL ON UPDATE CASCADE;
