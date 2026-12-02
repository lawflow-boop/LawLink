-- Task 8 最终硬化：RowResult 指向企业主档，软删除之外硬删除时保留行结果。
-- 发布前查询 "_prisma_migrations"：已应用迁移不得原地修改，只能新增后续迁移。
SET lock_timeout = '5s';

CREATE INDEX "EnterpriseImportRowResult_enterpriseId_idx"
ON "EnterpriseImportRowResult"("enterpriseId");

ALTER TABLE "EnterpriseImportRowResult"
ADD CONSTRAINT "EnterpriseImportRowResult_enterpriseId_fkey"
FOREIGN KEY ("enterpriseId") REFERENCES "EnterpriseArchive"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

-- 成功路径恢复 session 配置；失败路径依赖迁移连接关闭。
RESET lock_timeout;
