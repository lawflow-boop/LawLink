/**
 * 动态配置迁移脚本：读取数据库当前的 ApprovalPermissionGroup / Member / Rule，
 * 自动合并 ALL_CASES/NON_CASE 冗余规则并写入新路由表 ApprovalRoute + 默认 SealDocType。
 *
 * 用法：
 *   DATABASE_URL="..." npx tsx scripts/migrate-approval-routes.ts --dry-run
 *   DATABASE_URL="..." npx tsx scripts/migrate-approval-routes.ts --apply
 *
 * 注意：绝不硬编码特定人员姓名，完全按执行时库内实际权限组、成员、规则及管理员动态生成。
 */
import { PrismaClient, type ApprovalAction, type MatterCategory, type SealType } from "@prisma/client";
import {
  ALL_APPROVAL_ACTIONS,
  DEFAULT_SEAL_DOC_TYPES,
  FIRM_DIRECTOR_SETTING_KEY,
  LEGACY_LEGAL_REP_SETTING_KEY,
  SEAL_TYPE_LABELS,
  UNIFIED_TOGGLES_SETTING_KEY,
  defaultUnifiedToggles
} from "../src/lib/approvals/unified-types";
import { ACTION_LABELS } from "../src/lib/approvals/rules";

const prisma = new PrismaClient();

const NON_DIRECTOR_SEAL_TYPES: SealType[] = [
  "OFFICIAL_SEAL",
  "CONTRACT_SEAL",
  "FINANCE_SEAL",
  "CONTRACT_REVIEW_SEAL"
];

export type PlannedRoute = {
  action: ApprovalAction;
  name: string;
  priority: number;
  isDefault: boolean;
  sealTypes: SealType[];
  sealDocTypeIds: string[];
  matterCategories: MatterCategory[];
  isTeamAffair: boolean | null;
  signMode: "OR";
  approverUserIds: string[];
  useDirectorDefault: boolean;
};

export async function buildRoutesFromLegacyDb(db: PrismaClient): Promise<{
  routes: PlannedRoute[];
  legacyGroupCount: number;
  legacyRuleCount: number;
  directorUserId: string | null;
  warnings: string[];
  manualReview: string[];
}> {
  const [groups, legalRepSetting, superAdmins] = await Promise.all([
    db.approvalPermissionGroup.findMany({
      where: { active: true },
      include: {
        members: { where: { active: true }, include: { user: { select: { id: true, active: true, name: true } } } },
        rules: { where: { active: true } }
      }
    }),
    db.systemSetting.findUnique({ where: { key: LEGACY_LEGAL_REP_SETTING_KEY } }),
    db.user.findMany({
      where: { active: true, systemRole: "SUPER_ADMIN" },
      select: { id: true, name: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }]
    })
  ]);

  const legacyRuleCount = groups.reduce((acc, g) => acc + g.rules.length, 0);
  const directorRaw = legalRepSetting?.value as { value?: string } | null;
  const directorUserId = typeof directorRaw?.value === "string" && directorRaw.value.trim()
    ? directorRaw.value.trim()
    : null;

  const warnings: string[] = [];
  const manualReview = new Set<string>();

  // 非用章、非报销事项按 action 聚合；报销仅看 NON_CASE；用章/盖章回填严格按 sealTypes 分桶防止跨章扩权
  const defaultApproversByAction = new Map<ApprovalAction, Set<string>>();
  const categorySpecificByAction = new Map<string, { action: ApprovalAction; categories: MatterCategory[]; users: Set<string> }>();
  const nonCaseOnlyByAction = new Map<ApprovalAction, Set<string>>();

  // 用章/盖章回填分桶：action -> sealType -> categoriesKey("" 表示全案类/非案类通用) -> Set<userId>
  const sealBuckets = new Map<ApprovalAction, Map<SealType, Map<string, { categories: MatterCategory[]; users: Set<string> }>>>();
  const addSealBucket = (action: ApprovalAction, st: SealType, categories: MatterCategory[], userIds: string[]) => {
    let byType = sealBuckets.get(action);
    if (!byType) {
      byType = new Map();
      sealBuckets.set(action, byType);
    }
    let byCat = byType.get(st);
    if (!byCat) {
      byCat = new Map();
      byType.set(st, byCat);
    }
    const sortedCats = [...new Set(categories)].sort();
    const key = sortedCats.join(",");
    let entry = byCat.get(key);
    if (!entry) {
      entry = { categories: sortedCats, users: new Set() };
      byCat.set(key, entry);
    }
    for (const uid of userIds) entry.users.add(uid);
  };

  for (const group of groups) {
    const activeMembers = group.members.filter((m) => m.user.active).map((m) => m.userId);
    if (!activeMembers.length) continue;

    for (const rule of group.rules) {
      if (rule.action === "SEAL_APPROVE" || rule.action === "SEAL_STAMP") {
        // 用章/盖章回填按 rule.sealTypes 分桶（主任章固定由律所主任默认路由承担，不把非主任成员扩权至主任章）
        if (!rule.allSealPurposes || rule.caseScope==="NON_CASE" || (rule.caseScope==="CATEGORIES" && !rule.categories.length)) {
          manualReview.add(`${ACTION_LABELS[rule.action]}存在限定用途、非案件或空案类规则，无法直接等价转换，请逐项配置。`);
          continue;
        }
        const ruleSealTypes = (rule.sealTypes ?? []).filter((t) => t !== "LEGAL_REP_SEAL");
        const cats = rule.caseScope === "CATEGORIES" ? rule.categories : [];
        for (const st of ruleSealTypes) {
          addSealBucket(rule.action, st, cats, activeMembers);
        }
        continue;
      }

      if (rule.action === "REIMBURSE_APPROVE") {
        // 报销绝不把 ALL_CASES / CATEGORIES 写入所级路由，仅读取 NON_CASE（方案 A 所级指定审批组）
        if (rule.caseScope === "NON_CASE") {
          const set = nonCaseOnlyByAction.get(rule.action) ?? new Set<string>();
          for (const uid of activeMembers) set.add(uid);
          nonCaseOnlyByAction.set(rule.action, set);
        }
        continue;
      }

      if (rule.caseScope === "ALL_CASES") {
        const set = defaultApproversByAction.get(rule.action) ?? new Set<string>();
        for (const uid of activeMembers) set.add(uid);
        defaultApproversByAction.set(rule.action, set);
      } else if (rule.caseScope === "NON_CASE") {
        const set = nonCaseOnlyByAction.get(rule.action) ?? new Set<string>();
        for (const uid of activeMembers) set.add(uid);
        nonCaseOnlyByAction.set(rule.action, set);
      } else if (rule.caseScope === "CATEGORIES" && rule.categories.length > 0) {
        const sortedCats = [...new Set(rule.categories)].sort();
        const key = `${rule.action}:${sortedCats.join(",")}`;
        const existing = categorySpecificByAction.get(key) ?? {
          action: rule.action,
          categories: sortedCats,
          users: new Set<string>()
        };
        for (const uid of activeMembers) existing.users.add(uid);
        categorySpecificByAction.set(key, existing);
      }
    }
  }

  const routes: PlannedRoute[] = [];
  const superAdminIds = superAdmins.map((a) => a.id);

  for (const action of ALL_APPROVAL_ACTIONS) {
    // 1) 报销审批：仅认 REIMBURSE_APPROVE + NON_CASE；缺失时绝不混入文书/归档等无关审批人
    if (action === "REIMBURSE_APPROVE") {
      const nonCaseUsers = nonCaseOnlyByAction.get(action) ?? new Set<string>();
      if (nonCaseUsers.size > 0) {
        routes.push({
          action,
          name: `${ACTION_LABELS[action]}默认规则`,
          priority: 9999,
          isDefault: true,
          sealTypes: [],
          sealDocTypeIds: [],
          matterCategories: [],
          isTeamAffair: null,
          signMode: "OR",
          approverUserIds: [...nonCaseUsers],
          useDirectorDefault: false
        });
      } else {
        warnings.push(
          "【人工复核告警】旧库中未找到启用的「报销审批 · 非案件事项（NON_CASE）」权限组，已将报销默认路由设为律所主任/系统管理员兜底（未混入其他事项审批人）；因报销严禁自审，启用前请务必在管理后台「统一审批路由」中为报销配置至少 2 位所级审批人。"
        );
        routes.push({
          action,
          name: `${ACTION_LABELS[action]}默认规则`,
          priority: 9999,
          isDefault: true,
          sealTypes: [],
          sealDocTypeIds: [],
          matterCategories: [],
          isTeamAffair: null,
          signMode: "OR",
          approverUserIds: [],
          useDirectorDefault: true
        });
      }
      continue;
    }

    // 2) 用章审批与盖章回填：按章种分桶生成条件路由，严禁跨章扩权
    if (action === "SEAL_APPROVE" || action === "SEAL_STAMP") {
      let priority = 10;
      routes.push({
        action,
        name: action === "SEAL_APPROVE" ? "主任章默认审批" : "主任章默认盖章回填",
        priority,
        isDefault: false,
        sealTypes: ["LEGAL_REP_SEAL"],
        sealDocTypeIds: [],
        matterCategories: [],
        isTeamAffair: null,
        signMode: "OR",
        approverUserIds: [],
        useDirectorDefault: true
      });
      priority += 10;

      const byType = sealBuckets.get(action) ?? new Map();
      // 先生成专项案类 + 章种组合路由（高优先级）
      const catGroupMap = new Map<string, { sealTypes: SealType[]; categories: MatterCategory[]; users: string[] }>();
      // 再合并通用（无案类限定）且审批人完全相同的章种
      const generalGroupMap = new Map<string, { sealTypes: SealType[]; users: string[] }>();

      for (const st of NON_DIRECTOR_SEAL_TYPES) {
        const byCat = byType.get(st);
        if (!byCat) continue;
        const generalUsers = byCat.get("")?.users ?? new Set<string>();
        for (const [catKey, entry] of byCat.entries()) {
          if (catKey === "") continue;
          const mergedUsers = [...new Set([...generalUsers, ...entry.users])].sort();
          if (!mergedUsers.length) continue;
          const sig = `${catKey}|${mergedUsers.join(",")}`;
          const existing = catGroupMap.get(sig);
          if (existing) existing.sealTypes.push(st);
          else catGroupMap.set(sig, { sealTypes: [st], categories: entry.categories, users: mergedUsers });
        }
        if (generalUsers.size > 0) {
          const sortedUsers = [...generalUsers].sort();
          const sig = sortedUsers.join(",");
          const existing = generalGroupMap.get(sig);
          if (existing) existing.sealTypes.push(st);
          else generalGroupMap.set(sig, { sealTypes: [st], users: sortedUsers });
        }
      }

      for (const g of catGroupMap.values()) {
        const typeLabel = g.sealTypes.map((t) => SEAL_TYPE_LABELS[t] ?? t).join("、");
        routes.push({
          action,
          name: `${ACTION_LABELS[action]}（${typeLabel} · 专项案类）`,
          priority,
          isDefault: false,
          sealTypes: g.sealTypes,
          sealDocTypeIds: [],
          matterCategories: g.categories,
          isTeamAffair: null,
          signMode: "OR",
          approverUserIds: g.users,
          useDirectorDefault: false
        });
        priority += 10;
      }

      // 仅当全部 4 种非主任章拥有完全一致的通用审批人时，可直接落默认规则；否则逐章种生成条件路由，默认规则由主任/超管兜底不扩权
      const generalGroups = [...generalGroupMap.values()];
      const coversAllNonDirector =
        generalGroups.length === 1 &&
        NON_DIRECTOR_SEAL_TYPES.every((st) => generalGroups[0].sealTypes.includes(st));

      if (coversAllNonDirector) {
        routes.push({
          action,
          name: `${ACTION_LABELS[action]}默认规则`,
          priority: 9999,
          isDefault: true,
          sealTypes: [],
          sealDocTypeIds: [],
          matterCategories: [],
          isTeamAffair: null,
          signMode: "OR",
          approverUserIds: generalGroups[0].users,
          useDirectorDefault: false
        });
      } else {
        for (const g of generalGroups) {
          const typeLabel = g.sealTypes.map((t) => SEAL_TYPE_LABELS[t] ?? t).join("、");
          routes.push({
            action,
            name: `${ACTION_LABELS[action]}（${typeLabel}）`,
            priority,
            isDefault: false,
            sealTypes: g.sealTypes,
            sealDocTypeIds: [],
            matterCategories: [],
            isTeamAffair: null,
            signMode: "OR",
            approverUserIds: g.users,
            useDirectorDefault: false
          });
          priority += 10;
        }
        routes.push({
          action,
          name: `${ACTION_LABELS[action]}默认规则`,
          priority: 9999,
          isDefault: true,
          sealTypes: [],
          sealDocTypeIds: [],
          matterCategories: [],
          isTeamAffair: null,
          signMode: "OR",
          approverUserIds: [],
          useDirectorDefault: true
        });
      }
      continue;
    }

    // 3) 收案、文书、归档、开票
    const allCasesUsers = defaultApproversByAction.get(action) ?? new Set<string>();
    const nonCaseUsers = nonCaseOnlyByAction.get(action) ?? new Set<string>();
    // 非案件与非团队事务含义不同。独立律师的案件仍是案件。
    const sameUsers = nonCaseUsers.size === allCasesUsers.size && [...nonCaseUsers].every(id=>allCasesUsers.has(id));
    if (nonCaseUsers.size && !sameUsers) {
      manualReview.add(`${ACTION_LABELS[action]}的非案件与全案审批人不同，不能按是否团队事务替代，请人工核对。`);
    }
    let priority = 10;

    for (const spec of categorySpecificByAction.values()) {
      if (spec.action !== action) continue;
      const specUsers = [...spec.users];
      if (!specUsers.length) continue;
      routes.push({
        action,
        name: `${ACTION_LABELS[action]}（专项案类迁移）`,
        priority,
        isDefault: false,
        sealTypes: [],
        sealDocTypeIds: [],
        matterCategories: spec.categories,
        isTeamAffair: null,
        signMode: "OR",
        approverUserIds: specUsers,
        useDirectorDefault: false
      });
      priority += 10;
    }

    const defaultUserIds = allCasesUsers.size ? [...allCasesUsers] : superAdminIds;
    if (!allCasesUsers.size) {
      warnings.push(
        `【人工复核告警】旧库中未找到「${ACTION_LABELS[action]}」的通用权限组，已使用系统管理员/律所主任兜底，请启用前复核。`
      );
    }
    routes.push({
      action,
      name: `${ACTION_LABELS[action]}默认规则`,
      priority: 9999,
      isDefault: true,
      sealTypes: [],
      sealDocTypeIds: [],
      matterCategories: [],
      isTeamAffair: null,
      signMode: "OR",
      approverUserIds: defaultUserIds.length > 0 ? defaultUserIds : [],
      useDirectorDefault: defaultUserIds.length === 0
    });
  }

  return { routes, legacyGroupCount: groups.length, legacyRuleCount, directorUserId, warnings, manualReview: [...manualReview] };
}

export async function applyMigratedRoutes(db: PrismaClient) {
  const plan = await buildRoutesFromLegacyDb(db);
  const createdCount = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(72606101)`;
    if (await tx.approvalRoute.count()) {
      plan.warnings.push("已有审批路由（含停用记录），本次未写入路由或修改审批设置。请在后台核对。");
      return 0;
    }
    if (plan.manualReview.length) throw new Error(plan.manualReview.join("；"));

    for (const dt of DEFAULT_SEAL_DOC_TYPES) {
      await tx.sealDocType.upsert({
        where: { name: dt.name },
        create: { id: dt.id, name: dt.name, sortOrder: dt.sortOrder, active: true },
        update: {}
      });
    }

    for (const r of plan.routes) {
      await tx.approvalRoute.create({ data: { ...r, active: true } });
    }

    if (plan.directorUserId) {
      const existingDir = await tx.systemSetting.findUnique({ where: { key: FIRM_DIRECTOR_SETTING_KEY } });
      if (!existingDir) {
        await tx.systemSetting.create({
          data: { key: FIRM_DIRECTOR_SETTING_KEY, value: { value: plan.directorUserId } }
        });
      }
    }

    const existingToggles = await tx.systemSetting.findUnique({ where: { key: UNIFIED_TOGGLES_SETTING_KEY } });
    if (!existingToggles) {
      await tx.systemSetting.create({
        data: { key: UNIFIED_TOGGLES_SETTING_KEY, value: defaultUnifiedToggles() }
      });
    }
    return plan.routes.length;
  });
  return { ...plan, createdCount };
}

async function main() {
  const apply = process.argv.includes("--apply");
  if (apply) {
    const plan = await applyMigratedRoutes(prisma);
    console.log(
      `[migrate-approval-routes] Applied: read ${plan.legacyGroupCount} legacy groups (${plan.legacyRuleCount} rules), created ${plan.createdCount} routes.`
    );
    for (const w of plan.warnings) console.log(`[WARNING] ${w}`);
  } else {
    const plan = await buildRoutesFromLegacyDb(prisma);
    console.log(
      `[migrate-approval-routes] DRY RUN: read ${plan.legacyGroupCount} legacy groups (${plan.legacyRuleCount} rules), would generate ${plan.routes.length} routes:`
    );
    for (const w of plan.warnings) console.log(`[WARNING] ${w}`);
    for (const w of plan.manualReview) console.log(`[需人工配置] ${w}`);
    if (await prisma.approvalRoute.count()) console.log("已有路由，执行 --apply 将跳过写入。");
    console.log(JSON.stringify(plan.routes, null, 2));
  }
}

if (require.main === module) {
  main()
    .catch((err) => {
      console.error(err);
      process.exit(1);
    })
    .finally(() => prisma.$disconnect());
}
