-- Client 关联独立迁移，避免与企业档案建表共享锁窗口。
-- Task 4 pre-application migration；当前环境未连接共享/正式数据库，按尚未应用处理。
-- 发布前查询 "_prisma_migrations"：若同名迁移已应用，不得在已应用后原地修改 checksum，必须新增后续迁移。
-- 部署要求：先完成一致性备份，并在维护窗口执行。
-- 无默认值的 ADD COLUMN 仅更新 catalog；CREATE INDEX 仍可能等待表锁。
-- 不显式 BEGIN/COMMIT，也不得假定整文件原子回滚；失败后按实际 catalog 状态检查并人工恢复。
-- lock_timeout 为 session 级设置；迁移会话结束自然失效。
SET lock_timeout = '5s';

-- AlterTable
ALTER TABLE "Client" ADD COLUMN "enterpriseArchiveId" TEXT;

-- CreateIndex
CREATE INDEX "Client_enterpriseArchiveId_idx" ON "Client"("enterpriseArchiveId");

-- AddForeignKey
ALTER TABLE "Client" ADD CONSTRAINT "Client_enterpriseArchiveId_fkey" FOREIGN KEY ("enterpriseArchiveId") REFERENCES "EnterpriseArchive"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- 成功路径绝不泄漏 lock_timeout 到后续迁移，并在末尾显式恢复 session 配置。
-- 失败路径依赖连接关闭；RESET 仅在当前 migration session 成功抵达末尾时执行。
RESET lock_timeout;
