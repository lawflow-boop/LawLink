/**
 * 在独立 PostgreSQL 验收库中验证公海领取的条件更新：
 * 两个序列化事务同时领取同一销售机会，只有一个人能成功。
 *
 * 只创建带随机前缀的合成数据，结束后清理。为防止误连正式库，必须显式设置：
 * CRM_CLAIM_VERIFY_DATABASE=lawlink_crm_verify_YYYYMMDD_xxxxxxxx
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";

const verifyDatabase = process.env.CRM_CLAIM_VERIFY_DATABASE;
const databaseUrl = process.env.DATABASE_URL;
const txOptions = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
  timeout: 20_000,
};

let db: PrismaClient | undefined;
let clientId: string | undefined;
let leadId: string | undefined;
const userIds: string[] = [];

async function claimOnce(
  client: PrismaClient,
  input: {
    userId: string;
    revision: number;
    firstFollowUpDueAt: Date;
    ruleVersion: number;
    now: Date;
  },
) {
  return client.$transaction(async (tx) => {
    const changed = await tx.salesLead.updateMany({
      where: {
        id: leadId!,
        revision: input.revision,
        poolStatus: "POOL",
        ownerId: null,
        closedAt: null,
      },
      data: {
        ownerId: input.userId,
        ownerAssignedAt: input.now,
        firstFollowUpDueAt: input.firstFollowUpDueAt,
        poolStatus: "OWNED",
        poolEnteredAt: null,
        revision: { increment: 1 },
      },
    });
    if (changed.count !== 1) return false;
    await tx.salesLeadOwnershipEvent.create({
      data: {
        salesLeadId: leadId!,
        action: "CLAIM",
        toOwnerId: input.userId,
        actorId: input.userId,
        ruleVersion: input.ruleVersion,
        reason: "并发验收：合成公海客户",
      },
    });
    return true;
  }, txOptions);
}

async function main() {
  assert.ok(databaseUrl, "缺少 DATABASE_URL");
  assert.match(
    verifyDatabase ?? "",
    /^lawlink_crm_verify_\d{8}_[a-f0-9]{8}$/,
    "CRM_CLAIM_VERIFY_DATABASE 必须是独立的 lawlink_crm_verify_* 验收库",
  );
  const url = new URL(databaseUrl);
  assert.notEqual(url.pathname, `/${verifyDatabase}`);
  url.pathname = `/${verifyDatabase}`;
  db = new PrismaClient({
    datasources: { db: { url: url.toString() } },
    log: [],
  });

  const identity = await db.$queryRaw<{ name: string }[]>`
    SELECT current_database() AS name
  `;
  assert.equal(identity[0]?.name, verifyDatabase);

  const prefix = `crm-claim-${randomUUID().slice(0, 8)}`;
  const firstUserId = `${prefix}-user-1`;
  const secondUserId = `${prefix}-user-2`;
  userIds.push(firstUserId, secondUserId);
  await db.user.createMany({
    data: [
      {
        id: firstUserId,
        name: "CRM 并发验收甲",
        email: `${firstUserId}@example.invalid`,
        passwordHash: "NO-LOGIN",
        role: "CLIENT_ADVISOR",
      },
      {
        id: secondUserId,
        name: "CRM 并发验收乙",
        email: `${secondUserId}@example.invalid`,
        passwordHash: "NO-LOGIN",
        role: "CLIENT_ADVISOR",
      },
    ],
  });

  clientId = `${prefix}-client`;
  await db.client.create({
    data: {
      id: clientId,
      name: "并发验收示例客户",
      type: "COMPANY",
      phone: "00000000000",
    },
  });

  const rule = await db.leadPoolRule.findUnique({
    where: { id: "default" },
    select: { version: true, firstFollowUpHours: true },
  });
  assert.ok(rule, "验收库缺少默认公海规则");
  const now = new Date();
  const firstFollowUpDueAt = new Date(
    now.getTime() + rule.firstFollowUpHours * 3_600_000,
  );
  leadId = `${prefix}-lead`;
  const revision = 0;
  await db.salesLead.create({
    data: {
      id: leadId,
      clientId,
      title: "并发领取验收",
      createdById: firstUserId,
      ownerId: null,
      poolStatus: "POOL",
      poolEnteredAt: now,
      revision,
    },
  });

  const outcomes = await Promise.allSettled([
    claimOnce(db, {
      userId: firstUserId,
      revision,
      firstFollowUpDueAt,
      ruleVersion: rule.version,
      now,
    }),
    claimOnce(db, {
      userId: secondUserId,
      revision,
      firstFollowUpDueAt,
      ruleVersion: rule.version,
      now,
    }),
  ]);
  const winners = outcomes.flatMap((outcome, index) =>
    outcome.status === "fulfilled" && outcome.value
      ? [index === 0 ? firstUserId : secondUserId]
      : [],
  );
  assert.equal(winners.length, 1, "同一公海销售机会必须只有一个领取成功");

  const claimed = await db.salesLead.findUniqueOrThrow({
    where: { id: leadId },
    select: { ownerId: true, poolStatus: true, revision: true },
  });
  assert.equal(claimed.ownerId, winners[0]);
  assert.equal(claimed.poolStatus, "OWNED");
  assert.equal(claimed.revision, revision + 1);
  assert.equal(
    await db.salesLeadOwnershipEvent.count({
      where: { salesLeadId: leadId, action: "CLAIM" },
    }),
    1,
  );

  console.log("PASS 公海领取并发条件更新：两个事务中恰好一个成功");
}

main()
  .catch((error: unknown) => {
    const message =
      error instanceof Prisma.PrismaClientKnownRequestError
        ? `${error.code} ${String(error.meta?.message ?? "")}`
        : error instanceof Error
          ? error.message.replace(/postgres(?:ql)?:\/\/\S+/g, "[redacted]")
          : String(error);
    console.error(`FAIL ${message}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (db) {
      if (leadId) {
        await db.$transaction(async (tx) => {
          // 验收库的 ownership event 是不可变审计表；仅在隔离库清理合成数据时
          // 临时绕过用户触发器，避免验证脚本污染下一次演练。
          await tx.$executeRawUnsafe(
            "SET LOCAL session_replication_role = replica",
          );
          await tx.salesLeadOwnershipEvent.deleteMany({
            where: { salesLeadId: leadId },
          });
          await tx.salesLead.deleteMany({ where: { id: leadId } });
        });
      }
      if (clientId) await db.client.deleteMany({ where: { id: clientId } });
      if (userIds.length) {
        await db.user.deleteMany({ where: { id: { in: userIds } } });
      }
      await db.$disconnect();
    }
  });
