/**
 * LawLink 初始 seed
 *
 * 包含：
 *   1. 默认系统超级管理员账号（从 SEED_ADMIN_* 环境变量读取，业务岗位默认为经办律师）
 *   2. 案由库样本：民事 / 刑事 / 行政 各约 30 条最常用案由
 *      （V1 用样本即可工作；完整案由库 Stage 3 通过元典 MCP 抓取）
 *   3. 系统设置、文书模板、期限规则和用章配置
 *
 * 运行方式：
 *   npx prisma db seed
 *
 * 幂等：所有 upsert 操作，可重复运行不会报错或重复插入。
 */

import { MatterCategory, PrismaClient, SystemRole, UserRole } from "@prisma/client";
import bcrypt from "bcryptjs";
import { civilCauses } from "./seeds/causes-civil";
import { criminalCauses } from "./seeds/causes-criminal";
import { administrativeCauses } from "./seeds/causes-administrative";

const prisma = new PrismaClient();

type CauseSeed = {
  code: string;
  name: string;
  shortName?: string;
  level: number;
  parentCode?: string;
  keywords?: string[];
};

async function seedAdmin() {
  const email = (process.env.SEED_ADMIN_EMAIL ?? "admin@lawlink.local").trim().toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD;
  if (!email || !password?.trim() || (process.env.NODE_ENV === "production" && password === "ChangeMe!2026")) {
    throw new Error("请设置初始管理员邮箱和独立密码。生产环境不能使用示例密码。");
  }
  const name = process.env.SEED_ADMIN_NAME ?? "系统管理员";

  const passwordHash = await bcrypt.hash(password, 12);

  const admin = await prisma.user.upsert({
    where: { email },
    update: {},
    create: {
      email,
      name,
      role: UserRole.LAWYER,
      systemRole: SystemRole.SUPER_ADMIN,
      passwordHash,
      active: true
    }
  });

  console.log(`✓ 系统超级管理员已就绪：${admin.email}`);
  if (password === "ChangeMe!2026") {
    console.warn("  ⚠ 当前使用默认密码 ChangeMe!2026，请尽快在 /settings/profile 修改");
  }
}

async function seedCauses(category: MatterCategory, causes: CauseSeed[]) {
  // 第一遍：插入所有节点（parentId 暂空），记录 code → id 映射
  const codeToId = new Map<string, string>();
  const sourceNote =
    category === MatterCategory.CIVIL_COMMERCIAL
      ? "最高法《民事案件案由规定》2020 修正（样本）"
      : category === MatterCategory.CRIMINAL
        ? "刑法分则罪名（样本）"
        : "最高法《行政案件案由暂行规定》2021（样本）";

  for (const c of causes) {
    const upserted = await prisma.causeOfAction.upsert({
      where: { category_code: { category, code: c.code } },
      update: {
        name: c.name,
        shortName: c.shortName,
        level: c.level,
        keywords: c.keywords ?? [],
        sourceNote
      },
      create: {
        category,
        code: c.code,
        name: c.name,
        shortName: c.shortName,
        level: c.level,
        keywords: c.keywords ?? [],
        sourceNote
      }
    });
    codeToId.set(c.code, upserted.id);
  }

  // 第二遍：连接 parent
  for (const c of causes) {
    if (!c.parentCode) continue;
    const parentId = codeToId.get(c.parentCode);
    if (!parentId) {
      console.warn(`  ! ${c.code} 的 parent ${c.parentCode} 未找到，跳过`);
      continue;
    }
    await prisma.causeOfAction.update({
      where: { category_code: { category, code: c.code } },
      data: { parentId }
    });
  }

  console.log(`✓ 案由 [${category}]：${causes.length} 条已就绪`);
}

async function seedSystemSettings() {
  await prisma.systemSetting.upsert({
    where: { key: "appearance" },
    update: {},
    create: {
      key: "appearance",
      value: { primaryColor: "#5B8DEF", theme: "dark" }
    }
  });
  console.log("✓ 系统设置：默认外观已就绪");
}

async function main() {
  console.log("开始 seed...\n");

  await seedAdmin();
  await seedCauses(MatterCategory.CIVIL_COMMERCIAL, civilCauses);
  await seedCauses(MatterCategory.CRIMINAL, criminalCauses);
  await seedCauses(MatterCategory.ADMINISTRATIVE, administrativeCauses);
  await seedSystemSettings();

  // v0.8: 文档模板 + 用章配置
  const { seedV08Templates, seedV08SealConfigs } = await import("./seeds/v08-templates-and-seals");
  await seedV08SealConfigs(prisma);
  await seedV08Templates(prisma);

  // v0.49: 法定期限规则库（全部经元典核验）
  const { seedV49DeadlineRules } = await import("./seeds/v49-deadline-rules");
  await seedV49DeadlineRules(prisma);

  // v0.50: 法定期限规则库增补 12 条（北大法宝核验 2026-12-25；只新增，不回写 v49）
  const { seedV50DeadlineRules } = await import("./seeds/v50-deadline-rules");
  await seedV50DeadlineRules(prisma);

  // 统一审批引擎默认路由（7 类固定审批默认回落律所主任/超管，幂等不覆盖已有默认规则）
  const approvalActions = [
    ["INTAKE_APPROVE", "收案审批默认路由"],
    ["DOCUMENT_APPROVE", "文书审批默认路由"],
    ["ARCHIVE_APPROVE", "归档与借阅默认路由"],
    ["INVOICE_APPROVE", "开票审批默认路由"],
    ["SEAL_APPROVE", "用章审批默认路由"],
    ["SEAL_STAMP", "盖章回填默认路由"],
    ["REIMBURSE_APPROVE", "报销审批默认路由"]
  ] as const;
  for (const [action, name] of approvalActions) {
    const existing = await prisma.approvalRoute.findFirst({
      where: { action, active: true, isDefault: true },
      select: { id: true }
    });
    if (!existing) {
      await prisma.approvalRoute.create({
        data: {
          action,
          name,
          priority: 9999,
          isDefault: true,
          useDirectorDefault: true,
          approverUserIds: [],
          signMode: "OR",
          active: true
        }
      });
    }
  }
  console.log("✓ 统一审批：7 类默认路由已就绪");

  console.log("\n✓ Seed 完成");
}

main()
  .catch((e) => {
    console.error("✗ Seed 失败：", e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
