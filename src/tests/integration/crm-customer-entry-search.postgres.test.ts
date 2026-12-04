// @vitest-environment node
import { randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  searchSalesIndividualDuplicates,
  type SalesCustomerSearchDeps,
} from "@/server/crm/customer-entry/search";
import { resolveEnterpriseSchemaPostgresConfig } from "@/tests/integration/enterprise-schema-postgres-config";

const postgresConfig = resolveEnterpriseSchemaPostgresConfig(process.env);
const testDatabaseUrl =
  postgresConfig.mode === "run" ? postgresConfig.url : undefined;
const USER_ID = "cmcrmuser000000000001";

let prisma: PrismaClient;
const clientIds: string[] = [];

function mobileNumber(prefix: string): string {
  const tail = String(
    randomBytes(4).readUInt32BE(0) % 100_000_000,
  ).padStart(8, "0");
  return `${prefix}${tail}`;
}

async function createIndividual(input: {
  name: string;
  phone: string | null;
  updatedAt?: Date;
}) {
  const client = await prisma.client.create({
    data: {
      name: input.name,
      type: "INDIVIDUAL",
      phone: input.phone,
      tags: [],
      updatedAt: input.updatedAt,
    },
    select: { id: true },
  });
  clientIds.push(client.id);
  return client.id;
}

function searchDeps(): SalesCustomerSearchDeps {
  return {
    requireCrmSession: vi.fn().mockResolvedValue({
      session: { user: { id: USER_ID, role: "LAWYER" } },
      scope: "OWN",
    }),
    auditStrict: vi.fn().mockResolvedValue(undefined),
    db: prisma as unknown as SalesCustomerSearchDeps["db"],
  } as unknown as SalesCustomerSearchDeps;
}

beforeAll(() => {
  if (!testDatabaseUrl) return;
  process.env.STORAGE_ENCRYPTION_KEY ??=
    Buffer.alloc(32, 17).toString("base64");
  prisma = new PrismaClient({
    datasources: { db: { url: testDatabaseUrl } },
  });
});

afterAll(async () => {
  if (clientIds.length > 0) {
    await prisma.client.deleteMany({ where: { id: { in: clientIds } } });
  }
  await prisma?.$disconnect();
}, 120_000);

if (postgresConfig.mode === "fail") {
  describe("个人客户查重 PostgreSQL 测试环境守卫", () => {
    it("CI 专用测试数据库配置有效", () => {
      throw new Error(postgresConfig.reason);
    });
  });
}

describe.skipIf(postgresConfig.mode !== "run")(
  "个人客户疑似重复 PostgreSQL 语义检索",
  () => {
    it("格式化电话、零宽姓名及强弱匹配与内存一致", async () => {
      const suffix = randomUUID().replace(/-/g, "").slice(0, 8);
      const normalizedName = `张${suffix}三`;
      const phone = mobileNumber("138");
      const otherPhone = mobileNumber("139");

      const strongId = await createIndividual({
        name: ` 张${suffix} 三 `,
        phone: `${phone.slice(0, 3)}-${phone.slice(3, 7)}-${phone.slice(7)}`,
      });
      const nameOnlyId = await createIndividual({
        name: normalizedName,
        phone: otherPhone,
      });
      const phoneOnlyId = await createIndividual({
        name: `李${suffix}四`,
        phone: `+86 (${phone.slice(0, 3)}) ${phone.slice(3, 7)}-${phone.slice(7)}`,
      });
      const fullWidthExtensionId = await createIndividual({
        name: `周${suffix}六`,
        phone: `${phone
          .replace(/\d/g, (digit) => String.fromCharCode(digit.charCodeAt(0) + 0xfee0))
          .slice(0, 11)}-１２３`,
      });

      const result = await searchSalesIndividualDuplicates(
        {
          name: `张\u200B${suffix}三`,
          phone: `+86 ${phone}`,
        },
        searchDeps(),
      );

      expect(result.items.find((item) => item.id === strongId)).toMatchObject({
        matchStrength: "STRONG",
        displayName: `张${suffix} 三`,
      });
      expect(
        result.items.find((item) => item.id === nameOnlyId),
      ).toMatchObject({
        matchStrength: "WEAK",
        displayName: normalizedName,
      });
      expect(
        result.items.find((item) => item.id === phoneOnlyId),
      ).toMatchObject({
        matchStrength: "WEAK",
      });
      expect(
        result.items.find((item) => item.id === fullWidthExtensionId),
      ).toMatchObject({
        matchStrength: "WEAK",
      });
      expect(
        result.items.find((item) => item.id === phoneOnlyId)?.displayName,
      ).not.toContain(suffix);
    });

    it("较新的 SQL 假阳性不能挤掉较旧的真实强命中", async () => {
      const suffix = randomUUID().replace(/-/g, "").slice(0, 8);
      const normalizedName = `精确${suffix}客户`;
      const phone = mobileNumber("136");
      const strongId = await createIndividual({
        name: normalizedName,
        phone: `${phone.slice(0, 3)}-${phone.slice(3, 7)}-${phone.slice(7)}`,
        updatedAt: new Date("2025-01-01T00:00:00.000Z"),
      });

      for (let index = 0; index < 10; index += 1) {
        await createIndividual({
          name: normalizedName,
          phone: `${phone}-${index + 1}a`,
          updatedAt: new Date(
            `2026-12-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
          ),
        });
      }

      const result = await searchSalesIndividualDuplicates(
        { name: normalizedName, phone },
        searchDeps(),
      );

      expect(result.items).toHaveLength(10);
      expect(result.items[0]).toMatchObject({
        id: strongId,
        matchStrength: "STRONG",
      });
      expect(
        result.items.slice(1).every((item) => item.matchStrength === "WEAK"),
      ).toBe(true);
    });

    it("真实命中在内存精审后最多返回 10 条", async () => {
      const phone = mobileNumber("137");
      const createdIds = new Set<string>();
      for (let index = 0; index < 12; index += 1) {
        createdIds.add(
          await createIndividual({
            name: `限额客户${randomUUID()}`,
            phone:
              index % 2 === 0
                ? phone
                : `+86 ${phone.slice(0, 3)} ${phone.slice(3, 7)} ${phone.slice(7)}`,
          }),
        );
      }

      const result = await searchSalesIndividualDuplicates(
        { phone },
        searchDeps(),
      );

      expect(result.items).toHaveLength(10);
      expect(
        result.items.every(
          (item) =>
            createdIds.has(item.id) && item.matchStrength === "WEAK",
        ),
      ).toBe(true);
      expect(
        result.items.every((item) => item.displayName.endsWith("*")),
      ).toBe(true);
    });
  },
);
