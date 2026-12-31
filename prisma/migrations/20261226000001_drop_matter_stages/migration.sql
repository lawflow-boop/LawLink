-- DropForeignKey
ALTER TABLE "MatterStage" DROP CONSTRAINT "MatterStage_procedureId_fkey";

-- DropForeignKey
ALTER TABLE "Task" DROP CONSTRAINT "Task_stageId_fkey";

-- DropForeignKey
ALTER TABLE "Document" DROP CONSTRAINT "Document_stageId_fkey";

-- DropIndex
DROP INDEX "Document_stageId_idx";

-- AlterTable
ALTER TABLE "Task" DROP COLUMN "stageId";

-- AlterTable
ALTER TABLE "Document" DROP COLUMN "stageId";

-- DropTable
DROP TABLE "MatterStage";

-- DropTable
DROP TABLE "StageTemplate";

-- DropEnum
DROP TYPE "MatterStageStatus";

