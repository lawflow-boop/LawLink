/** 仅用于既有库。默认只读，补齐内置规则，不执行管理员、模板或审批初始化。 */
import { PrismaClient } from "@prisma/client";
import { deadlineRuleSeeds } from "../prisma/seeds/v49-deadline-rules";
import { deadlineRuleSeedsV50 } from "../prisma/seeds/v50-deadline-rules";

const prisma = new PrismaClient();

async function main() {
  const apply = process.argv.includes("--apply");
  const rules = [...deadlineRuleSeeds, ...deadlineRuleSeedsV50];
  const counts = { add: 0, map: 0, preserve: 0 };
  await prisma.$transaction(async tx => {
    for (const rule of rules) {
      const old = await tx.deadlineRule.findUnique({ where: { code: rule.code } });
      if (!old) {
        counts.add++;
        if (apply) {
          await tx.deadlineRule.create({ data: {
            ...rule, isBuiltIn: true, enabled: false, verifiedAt: null
          } });
        }
      } else if (old.isBuiltIn && old.triggerKey === null && old.roll === null &&
                 old.periodUnit === rule.periodUnit && old.periodValue === rule.periodValue &&
                 old.triggerLabel === rule.triggerLabel && old.category === rule.category) {
        counts.map++;
        if (apply) await tx.deadlineRule.update({
          where: { id: old.id }, data: { triggerKey: rule.triggerKey, roll: rule.roll }
        });
      } else {
        counts.preserve++;
      }
    }
  }, { isolationLevel: "Serializable", timeout: 30000 });
  console.log(apply ? "已执行" : "预览，未写入", counts);
  console.log("新增规则默认停用，请在后台核验后启用。已有自定义规则和已生成期限不重算。");
}
main().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(() => prisma.$disconnect());
