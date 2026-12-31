-- 第4步：文书送达事件与期限生成（2026-12-25）
-- 非交互环境下 migrate dev --create-only 不可用，按 AGENTS.md §五.6.1 改用
-- prisma migrate diff（本次修改前后 Schema）生成；只增不删，不改既有列。
-- AlterTable
ALTER TABLE "Deadline" ADD COLUMN     "calc" JSONB,
ADD COLUMN     "origin" TEXT;

-- AlterTable
ALTER TABLE "DeadlineRule" ADD COLUMN     "roll" TEXT,
ADD COLUMN     "trigger_key" TEXT;

-- CreateTable
CREATE TABLE "ServiceEvent" (
    "id" TEXT NOT NULL,
    "p" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "src" TEXT NOT NULL,
    "served" DATE,
    "signed" TIMESTAMPTZ(3),
    "submitted" TIMESTAMPTZ(3),
    "fact" DATE,
    "meta" JSONB NOT NULL,
    "actor" TEXT,
    "at_time" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ServiceEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ServiceEvent_src_key" ON "ServiceEvent"("src");

-- CreateIndex
CREATE INDEX "ServiceEvent_p_at_time_idx" ON "ServiceEvent"("p", "at_time");

-- CreateIndex
CREATE UNIQUE INDEX "Deadline_origin_sourceRuleId_key" ON "Deadline"("origin", "sourceRuleId");

-- AddForeignKey
ALTER TABLE "Deadline" ADD CONSTRAINT "Deadline_origin_fkey" FOREIGN KEY ("origin") REFERENCES "ServiceEvent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceEvent" ADD CONSTRAINT "ServiceEvent_p_fkey" FOREIGN KEY ("p") REFERENCES "MatterProcedure"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceEvent" ADD CONSTRAINT "ServiceEvent_actor_fkey" FOREIGN KEY ("actor") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

