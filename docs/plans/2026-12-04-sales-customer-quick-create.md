# Sales Quick Customer Creation Implementation Plan

> **For implementer:** Use TDD throughout. Write the failing test first. Run it and confirm the expected failure before writing production code. Do not grant any new permission. The CRM page requires the existing `crm.read` + `crm.write`; the enterprise path additionally requires the existing `enterprise.read`.

**Goal:** Let a salesperson create or reuse a company/individual customer and atomically create their own sales opportunity from one desktop-and-mobile-compatible flow.

**Architecture:** Add a dedicated `/crm/customers/new` page and CRM-scoped server actions, then compose them from three server services: candidate search, trusted enterprise preview, and transactional create-or-reuse. Reuse `EnterpriseArchive`, `Client`, `SalesLead`, existing enterprise search, USCC blind indexes, CRM operation receipts, and current audit primitives. Do not add a database table or grant `clients.read` / `clients.write` to `CLIENT_ADVISOR`.

**Tech Stack:** Next.js 16 App Router, React 19, TypeScript, Zod, Prisma 5/PostgreSQL, Vitest, Testing Library, Tailwind and LawLink design tokens.

---

## Execution Rules

- Every task starts with a failing test and ends with a focused green test.
- Commit after each green task.
- Use `apply_patch` for edits.
- Run commands from `D:\CODEX数据库\AI法律\.tmp\lawlink-upstream`.
- Do not stage `.tmp/` or `100')`.
- No production deployment in this plan.
- Task 9 and Task 10 are one indivisible release unit. Do not deploy any build
  containing the `/crm/customers/new` entry until Task 10's page and permission
  gate are implemented and verified. The target page requires both `crm.read`
  and `crm.write`; the enterprise path additionally requires
  `enterprise.read`. Task 17 must confirm the target route returns 200 for
  users with `crm.read` + `crm.write`, safely rejects users missing either
  permission (including a write-only custom role), and the visible entry does
  not lead to 404.
- Cleanup commands may remove only generated `.next-dev` and `.next-build`
  directories after asserting their absolute path and leaf name. Never remove
  `.next`, another build directory, source files, or user data unless the user
  explicitly confirms that exact target.

## Task 1: Define Input and Output Contracts

**Files:**

- Create: `src/server/crm/customer-entry/schemas.ts`
- Test: `src/tests/server/crm-customer-entry-schema.test.ts`

**Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import {
  enterpriseCustomerCreateSchema,
  individualCustomerCreateSchema,
  salesCustomerSearchSchema,
} from "@/server/crm/customer-entry/schemas";

const lead = {
  title: "法律咨询",
  intentLevel: "A",
};

describe("销售快捷建档输入", () => {
  it("企业输入只信任 enterpriseArchiveId，不接受客户端企业字段", () => {
    const parsed = enterpriseCustomerCreateSchema.parse({
      kind: "ENTERPRISE",
      enterpriseArchiveId: "cmcrmcustomer000000000001",
      contactName: "王经理",
      contactPhone: "13800000000",
      operationId: "11111111-1111-4111-8111-111111111111",
      lead,
    });
    expect(parsed.enterpriseArchiveId).toBe(
      "cmcrmcustomer000000000001",
    );
    expect(parsed).not.toHaveProperty("name");
  });

  it("个人输入必须有姓名和手机号", () => {
    expect(
      individualCustomerCreateSchema.safeParse({
        kind: "INDIVIDUAL",
        name: "张三",
        phone: "13800000000",
        operationId: "22222222-2222-4222-8222-222222222222",
        lead,
      }).success,
    ).toBe(true);
    expect(
      individualCustomerCreateSchema.safeParse({
        kind: "INDIVIDUAL",
        name: "",
        phone: "",
        operationId: "22222222-2222-4222-8222-222222222222",
        lead,
      }).success,
    ).toBe(false);
  });

  it("检索类型限定为企业或个人", () => {
    expect(
      salesCustomerSearchSchema.safeParse({
        type: "ENTERPRISE",
        query: "测试企业",
      }).success,
    ).toBe(true);
    expect(
      salesCustomerSearchSchema.safeParse({
        type: "OTHER",
        query: "测试企业",
      }).success,
    ).toBe(false);
  });
});
```

**Step 2: Run test and confirm failure**

Command:

```powershell
npx vitest run src/tests/server/crm-customer-entry-schema.test.ts
```

Expected: module not found.

**Step 3: Implement schemas**

Create a discriminated union with:

```ts
export const customerEntryLeadSchema = z.object({
  title: z.string().trim().min(1).max(160),
  summary: z.string().trim().max(2000).optional().or(z.literal("")),
  sourceName: z.string().trim().max(80).optional().or(z.literal("")),
  intentLevel: z.enum(["A", "B", "C"]).optional().nullable(),
  nextFollowUpAt: z.coerce.date().optional().nullable(),
});

export const enterpriseCustomerCreateSchema = z.object({
  kind: z.literal("ENTERPRISE"),
  enterpriseArchiveId: z.string().cuid(),
  contactName: z.string().trim().max(40).optional().or(z.literal("")),
  contactPhone: z.string().trim().max(30).optional().or(z.literal("")),
  operationId: z.string().uuid(),
  lead: customerEntryLeadSchema,
}).strict();

export const individualCustomerCreateSchema = z.object({
  kind: z.literal("INDIVIDUAL"),
  name: z.string().trim().min(1).max(120),
  phone: z.string().trim().min(1).max(30),
  address: z.string().trim().max(200).optional().or(z.literal("")),
  gender: z.enum(["MALE", "FEMALE"]).optional().or(z.literal("")),
  notes: z.string().trim().max(1000).optional().or(z.literal("")),
  existingClientId: z.string().cuid().optional(),
  confirmPossibleDuplicate: z.boolean().default(false),
  operationId: z.string().uuid(),
  lead: customerEntryLeadSchema,
}).strict();

export const salesCustomerCreateSchema = z.discriminatedUnion("kind", [
  enterpriseCustomerCreateSchema,
  individualCustomerCreateSchema,
]);

export const salesCustomerSearchSchema = z.object({
  type: z.enum(["ENTERPRISE", "INDIVIDUAL"]),
  query: z.string().trim().max(100).default(""),
  name: z.string().trim().max(120).optional(),
  phone: z.string().trim().max(30).optional(),
}).strict();
```

Export inferred input types.

**Step 4: Run green test**

Command:

```powershell
npx vitest run src/tests/server/crm-customer-entry-schema.test.ts
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add src/server/crm/customer-entry/schemas.ts src/tests/server/crm-customer-entry-schema.test.ts
git commit -m "feat: define sales customer entry contracts"
```

---

## Task 2: Resolve Safe Customer Relationship Status

**Files:**

- Create: `src/server/crm/customer-entry/status.ts`
- Test: `src/tests/server/crm-customer-entry-status.test.ts`

**Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { resolveCustomerRelation } from "@/server/crm/customer-entry/status";

const userId = "cmcrmuser0000000000000001";
const lead = (ownerId: string) => ({
  id: "cmcrmlead0000000000000001",
  ownerId,
  closedAt: null,
});

describe("销售客户关系状态", () => {
  it("区分本人机会、他人机会、可复用、无档案、停用和多档案", () => {
    expect(
      resolveCustomerRelation([
        { id: "c1", deletedAt: null, salesLeads: [lead(userId)] },
      ], userId),
    ).toMatchObject({ status: "OWN_OPEN" });

    expect(
      resolveCustomerRelation([
        { id: "c1", deletedAt: null, salesLeads: [lead("other")] },
      ], userId),
    ).toEqual({ status: "OTHER_OPEN" });

    expect(
      resolveCustomerRelation([
        { id: "c1", deletedAt: null, salesLeads: [] },
      ], userId),
    ).toEqual({ status: "REUSE", clientId: "c1" });

    expect(resolveCustomerRelation([], userId)).toEqual({ status: "NEW" });

    expect(
      resolveCustomerRelation([
        { id: "c1", deletedAt: new Date(), salesLeads: [] },
      ], userId),
    ).toEqual({ status: "INACTIVE" });

    expect(
      resolveCustomerRelation([
        { id: "c1", deletedAt: null, salesLeads: [] },
        { id: "c2", deletedAt: null, salesLeads: [] },
      ], userId),
    ).toEqual({ status: "MULTIPLE_CLIENTS" });
  });
});
```

**Step 2: Confirm failure**

```powershell
npx vitest run src/tests/server/crm-customer-entry-status.test.ts
```

Expected: module not found.

**Step 3: Implement the pure status resolver**

Contract:

```ts
export type CustomerRelation =
  | { status: "NEW" }
  | { status: "REUSE"; clientId: string }
  | { status: "OWN_OPEN"; clientId: string; leadId: string }
  | { status: "OTHER_OPEN" }
  | { status: "INACTIVE" }
  | { status: "MULTIPLE_CLIENTS" };
```

Rules:

- Deduplicate rows by client ID.
- If more than one active client exists, return `MULTIPLE_CLIENTS`.
- If no active client and at least one deleted client exists, return `INACTIVE`.
- If one active client has a matching owner's open lead, return `OWN_OPEN`.
- If one active client has any other open lead, return `OTHER_OPEN`.
- Otherwise return `REUSE`.
- Never include the other owner's ID in the return value.

**Step 4: Run green test**

```powershell
npx vitest run src/tests/server/crm-customer-entry-status.test.ts
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add src/server/crm/customer-entry/status.ts src/tests/server/crm-customer-entry-status.test.ts
git commit -m "feat: classify sales customer relations safely"
```

---

## Task 3: Add CRM-Scoped Enterprise Candidate Search

**Files:**

- Create: `src/server/crm/customer-entry/search.ts`
- Test: `src/tests/server/crm-customer-entry-search.test.ts`

**Step 1: Write failing service tests**

Use dependency injection like `src/server/enterprise/actions.ts`. Cover:

```ts
it("检索企业时要求 crm.write 和 enterprise.read", async () => {
  await searchSalesEnterpriseCandidates(
    { query: "测试企业" },
    harness.deps,
  );
  expect(harness.requireCrmSession).toHaveBeenCalledWith("crm.write");
  expect(harness.requireEnterpriseSession).toHaveBeenCalledWith(
    "enterprise.read",
  );
});

it("只向页面返回安全关系状态", async () => {
  harness.searchEnterprises.mockResolvedValue({
    items: [{
      id: "e1",
      name: "测试企业有限公司",
      unifiedSocialCreditCode: "91440300MA5T000001",
      legalRepresentative: "张三",
      registrationStatus: "存续",
      province: "广东省",
      city: "深圳市",
      district: "南山区",
      industry: "软件",
      maskedPrimaryPhone: "***0000",
      rank: 1000,
      updatedAt: new Date(),
    }],
    total: 1,
  });
  harness.findClients.mockResolvedValue([
    { id: "c1", deletedAt: null, salesLeads: [] },
  ]);
  const result = await searchSalesEnterpriseCandidates(
    { query: "测试企业有限公司" },
    harness.deps,
  );
  expect(result.items[0]).toMatchObject({
    relation: { status: "REUSE", clientId: "c1" },
  });
  expect(JSON.stringify(result)).not.toContain("ownerId");
});
```

**Step 2: Confirm failure**

```powershell
npx vitest run src/tests/server/crm-customer-entry-search.test.ts
```

Expected: module not found.

**Step 3: Implement enterprise candidate search**

Service signature:

```ts
export async function searchSalesEnterpriseCandidates(
  input: { query: string },
  deps: SalesCustomerSearchDeps = {},
)
```

Implementation:

1. Call `requireCrmSession("crm.write")`.
2. Call `requireEnterpriseSession("enterprise.read")`.
3. Parse and trim input.
4. Delegate to existing `searchEnterprises({ query, page: 1 })`.
5. Batch-load active/deleted client rows matching either:
   - `enterpriseArchiveId in enterpriseIds`
   - `idType = "USCC"` and `idNumberBlind in USCC blind indexes`
6. Include only open sales leads:
   ```ts
   salesLeads: {
     where: { closedAt: null },
     select: { id: true, ownerId: true, closedAt: true },
     take: 1,
   }
   ```
7. Use `resolveCustomerRelation`.
8. Return safe enterprise fields plus `relation`.

Add a second service:

```ts
export async function previewSalesEnterpriseCandidate(
  enterpriseId: string,
  deps: SalesCustomerSearchDeps = {},
)
```

This second service rechecks permissions and reads only:

- `id`
- `name`
- encrypted USCC
- `legalRepresentative`
- `registrationStatus`
- `province/city/district`
- `registeredAddress`
- `industry`
- primary phone `last4`
- related client IDs/deleted flags/open leads

It must never return `notes`, contacts, matters, linked-client internals, or any other salesperson's `ownerId`.

**Step 4: Add input and audit tests**

Cover:

- Single-character queries return an empty result without hitting enterprise search.
- A deleted enterprise throws `企业档案不存在`.
- Multiple related clients return `MULTIPLE_CLIENTS`.
- No exact owner ID or other owner's lead ID is returned.

**Step 5: Run green tests**

```powershell
npx vitest run src/tests/server/crm-customer-entry-search.test.ts
```

Expected: PASS.

**Step 6: Commit**

```powershell
git add src/server/crm/customer-entry/search.ts src/tests/server/crm-customer-entry-search.test.ts
git commit -m "feat: search enterprise candidates for sales"
```

---

## Task 4: Add Individual Duplicate Search

**Files:**

- Modify: `src/server/crm/customer-entry/search.ts`
- Modify: `src/tests/server/crm-customer-entry-search.test.ts`
- Modify: `src/lib/audit-labels.ts`
- Modify: `src/tests/lib/audit-labels.test.ts`
- Create: `src/tests/integration/crm-customer-entry-search.postgres.test.ts`

**Step 1: Write the failing test**

```ts
it("姓名和手机号完全一致时返回强疑似重复", async () => {
  harness.queryRaw.mockResolvedValue([{ id: "c1" }]);
  harness.findClients.mockResolvedValue([{
    id: "c1",
    name: "张三",
    phone: "138-0000-0000",
    updatedAt: new Date("2026-12-04T08:00:00.000Z"),
    deletedAt: null,
    salesLeads: [],
  }]);
  const result = await searchSalesIndividualDuplicates(
    { name: "张三", phone: "13800000000" },
    harness.deps,
  );
  expect(result.items[0]).toMatchObject({
    id: "c1",
    matchStrength: "STRONG",
    displayName: "张三",
    relation: { status: "REUSE", clientId: "c1" },
  });
});

it("只有手机号一致时遮罩姓名并标记弱疑似", async () => {
  harness.queryRaw.mockResolvedValue([{ id: "c1" }]);
  harness.findClients.mockResolvedValue([{
    id: "c1",
    name: "李四",
    phone: "13800000000",
    updatedAt: new Date("2026-12-04T08:00:00.000Z"),
    deletedAt: null,
    salesLeads: [],
  }]);
  const result = await searchSalesIndividualDuplicates(
    { name: "张三", phone: "13800000000" },
    harness.deps,
  );
  expect(result.items[0]).toMatchObject({
    matchStrength: "WEAK",
    displayName: "李*",
  });
});
```

**Step 2: Confirm failure**

```powershell
npx vitest run src/tests/server/crm-customer-entry-search.test.ts
```

Expected: function not exported.

**Step 3: Implement**

1. Require `crm.write`.
2. Normalize phone with `normalizeEnterprisePhone`.
3. Require at least a name or valid phone.
4. Use parameterized PostgreSQL expression matching to fetch all broad normalized
   name/phone candidates, including NFKC, invisible characters, full-width digits,
   `+86`/`0086`, landline trunk prefixes and 1–6 digit extensions. Deliberately
   omit a final SQL `LIMIT`, because extension-shaped false positives must not
   crowd out true matches before exact review.
5. Load every broad candidate, perform the exact `normalizeEnterprisePhone` and
   normalized-name review plus relation resolution in memory, then sort true
   STRONG before WEAK, `updatedAt` descending, `id` ascending, and finally slice
   to at most 10.
6. Return only:
   ```ts
   {
     id,
     displayName,
     matchStrength,
     relation,
   }
   ```
7. Mask display name for weak phone-only matches.
8. Reuse `resolveCustomerRelation`.
9. Write strict `CRM_CUSTOMER_SEARCH` audit metadata and fail closed on audit
   errors. No normalized-column migration is required for Task 4, but the broad
   candidate query is intentionally unbounded at the SQL layer and performs a
   full scan. Revisit with functional indexes or statement limits if client
   volume makes this endpoint measurable.

**Step 4: Run green test**

```powershell
npx vitest run src/tests/server/crm-customer-entry-search.test.ts
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add src/server/crm/customer-entry/search.ts `
  src/tests/server/crm-customer-entry-search.test.ts `
  src/tests/integration/crm-customer-entry-search.postgres.test.ts `
  src/lib/audit-labels.ts src/tests/lib/audit-labels.test.ts
git commit -m "fix: guarantee exact strong duplicates are ranked"
```

---

## Task 5: Make Customer Source Creation Transaction-Aware

**Files:**

- Modify: `src/server/crm/sources.ts`
- Test: `src/tests/server/crm-sources.test.ts`

**Step 1: Write a failing test**

```ts
it("可在创建事务内复用 Prisma 事务客户端", async () => {
  const tx = {
    clientSource: {
      upsert: vi.fn(async () => ({ id: "source-1" })),
    },
  };
  await ensureClientSource("老客户介绍", "user-1", tx as never);
  expect(tx.clientSource.upsert).toHaveBeenCalledOnce();
});
```

**Step 2: Confirm failure**

```powershell
npx vitest run src/tests/server/crm-sources.test.ts
```

Expected: function accepts only two arguments or uses global Prisma.

**Step 3: Implement optional database parameter**

Change:

```ts
export async function ensureClientSource(
  name: string,
  userId: string,
  db: Pick<PrismaClient, "clientSource"> = prisma,
) {
  // existing validation
  return db.clientSource.upsert(...);
}
```

Use a compatible type for both `PrismaClient` and `Prisma.TransactionClient`.

**Step 4: Run regression tests**

```powershell
npx vitest run src/tests/server/crm-sources.test.ts src/tests/server/crm-leads.test.ts
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add src/server/crm/sources.ts src/tests/server/crm-sources.test.ts
git commit -m "refactor: allow CRM sources inside transactions"
```

---

## Task 6: Create or Reuse an Enterprise Customer and Sales Lead

**Files:**

- Create: `src/server/crm/customer-entry/create.ts`
- Test: `src/tests/server/crm-customer-entry-create.test.ts`

**Step 1: Build the test harness**

Mock:

- `requireCrmSession`
- `requireEnterpriseSession`
- `prisma.$transaction`
- `tx.$queryRaw`
- `tx.enterpriseArchive`
- `tx.client`
- `tx.salesLead`
- `tx.salesLeadOwnershipEvent`
- `generateClientCode`
- `decryptEnterpriseUscc`
- `sealIdNumber`
- `blindIdNumber`
- `ensureClientSource`
- `replayOrReserveOperation`
- `finishOperation`
- `auditTx`

Write failing tests:

```ts
it("新企业创建客户、销售机会、归属事件和审计", async () => {
  const result = await createSalesCustomerWithLead({
    kind: "ENTERPRISE",
    enterpriseArchiveId: ENTERPRISE_ID,
    contactName: "王经理",
    contactPhone: "13800000000",
    operationId: OPERATION_ID,
    lead: { title: "合同纠纷咨询" },
  });
  expect(result).toMatchObject({
    ok: true,
    createdClient: true,
    leadId: "lead-1",
  });
  expect(tx.client.create).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({
        type: "COMPANY",
        cooperationStatus: "POTENTIAL",
        enterpriseArchiveId: ENTERPRISE_ID,
      }),
    }),
  );
});

it("已有可用客户只创建销售机会", async () => {
  tx.client.findMany.mockResolvedValue([
    { id: "client-1", deletedAt: null, salesLeads: [] },
  ]);
  const result = await createSalesCustomerWithLead(enterpriseInput);
  expect(result).toMatchObject({
    createdClient: false,
    clientId: "client-1",
  });
  expect(tx.client.create).not.toHaveBeenCalled();
});

it("已有本人机会直接返回已有机会", async () => {
  tx.client.findMany.mockResolvedValue([
    {
      id: "client-1",
      deletedAt: null,
      salesLeads: [{ id: "lead-existing", ownerId: USER_ID }],
    },
  ]);
  await expect(createSalesCustomerWithLead(enterpriseInput)).resolves.toEqual({
    ok: true,
    createdClient: false,
    createdLead: false,
    clientId: "client-1",
    leadId: "lead-existing",
  });
  expect(tx.salesLead.create).not.toHaveBeenCalled();
});

it("已有他人机会拒绝且不泄露负责人", async () => {
  tx.client.findMany.mockResolvedValue([
    {
      id: "client-1",
      deletedAt: null,
      salesLeads: [{ id: "lead-other", ownerId: "other" }],
    },
  ]);
  const failure = createSalesCustomerWithLead(enterpriseInput).catch(
    (error) => error,
  );
  await expect(failure).resolves.toBeInstanceOf(ActionError);
  await expect(failure).resolves.not.toHaveProperty("message", expect.stringContaining("other"));
});
```

**Step 2: Confirm failure**

```powershell
npx vitest run src/tests/server/crm-customer-entry-create.test.ts
```

Expected: module not found.

**Step 3: Implement the enterprise path**

Required order:

1. `requireCrmSession("crm.write")`.
2. Parse with `salesCustomerCreateSchema`.
3. For `ENTERPRISE`, call `requireEnterpriseSession("enterprise.read")`.
4. Generate one customer code before the create transaction. Gaps are acceptable on reuse/conflict; duplicate codes are not.
5. Open an interactive transaction.
6. Call `replayOrReserveOperation` with:
   ```ts
   {
     operationId,
     actorId: session.user.id,
     action: "CRM_CUSTOMER_CREATE",
     targetId: operationId,
     payload: data,
   }
   ```
7. If replay, parse `resultJson` with the result schema and return it.
8. Lock the enterprise:
   ```sql
   SELECT "id", "name", "unifiedSocialCreditCodeEncrypted",
          "legalRepresentative", "registeredAddress", "industry",
          "deletedAt"
   FROM "EnterpriseArchive"
   WHERE "id" = $1
   FOR UPDATE
   ```
9. Reject missing/deleted enterprise.
10. Decrypt USCC, normalize it, compute its blind index.
11. Find all matching clients, including soft-deleted:
    ```ts
    OR: [
      { enterpriseArchiveId: enterpriseId },
      { idType: "USCC", idNumberBlind: usccBlind },
    ]
    ```
    Include one open sales lead per client.
12. Resolve safe relation.
13. Handle `OWN_OPEN`, `OTHER_OPEN`, `INACTIVE`, `MULTIPLE_CLIENTS`.
14. Create the Client only for `NEW`:
    ```ts
    {
      name: enterprise.name,
      type: "COMPANY",
      idType: "USCC",
      ...sealIdNumber(uscc),
      enterpriseArchiveId: enterprise.id,
      legalRep: enterprise.legalRepresentative,
      address: enterprise.registeredAddress,
      industry: enterprise.industry,
      phone: contactPhone || null,
      cooperationStatus: "POTENTIAL",
      internalCode,
    }
    ```
15. Ensure source inside the same transaction when `sourceName` exists.
16. Create `SalesLead`, ownership event and audit using the same behavior as `createSalesLead`.
17. Finish the operation with:
    ```ts
    {
      ok: true,
      createdClient,
      createdLead,
      clientId,
      leadId,
    }
    ```
18. Revalidate `/crm`, `/crm/leads` and `/clients` after commit.

Use strict audit actions:

- `CRM_CUSTOMER_CREATE` for a new client.
- `CRM_CUSTOMER_REUSE` for an existing client.
- `CRM_SALES_LEAD_CREATE` for a new lead.

**Step 4: Add concurrency/result tests**

Cover:

- Replayed `operationId` returns the stored result and does not create again.
- P2002 from the open-lead index is reconciled by reading the existing lead.
- P2002 from Client USCC uniqueness is reconciled by re-reading the Client.
- No partial Client remains if SalesLead creation fails.

**Step 5: Run green test**

```powershell
npx vitest run src/tests/server/crm-customer-entry-create.test.ts
```

Expected: PASS.

**Step 6: Commit**

```powershell
git add src/server/crm/customer-entry/create.ts src/tests/server/crm-customer-entry-create.test.ts
git commit -m "feat: create enterprise customer and sales lead atomically"
```

---

## Task 7: Create or Reuse an Individual Customer and Sales Lead

**Files:**

- Modify: `src/server/crm/customer-entry/create.ts`
- Modify: `src/tests/server/crm-customer-entry-create.test.ts`

**Step 1: Write failing tests**

Cover:

```ts
it("姓名和手机号强重复且未选择已有客户时要求复用", async () => {
  tx.client.findMany.mockResolvedValue([
    {
      id: "client-1",
      name: "张三",
      phone: "13800000000",
      type: "INDIVIDUAL",
      deletedAt: null,
      salesLeads: [],
    },
  ]);
  await expect(
    createSalesCustomerWithLead({
      ...individualInput,
      confirmPossibleDuplicate: true,
    }),
  ).rejects.toThrow("姓名和手机号均匹配已有客户，请选择已有客户");
});

it("弱重复未确认时要求明确确认新建", async () => {
  tx.client.findMany.mockResolvedValue([
    {
      id: "client-1",
      name: "张三",
      phone: "13900000000",
      type: "INDIVIDUAL",
      deletedAt: null,
      salesLeads: [],
    },
  ]);
  await expect(createSalesCustomerWithLead(individualInput)).rejects.toThrow(
    "发现可能重复的客户，请确认是否仍按新客户创建",
  );
});

it("确认后创建个人客户和销售机会", async () => {
  tx.client.findMany.mockResolvedValue([]);
  const result = await createSalesCustomerWithLead({
    ...individualInput,
    confirmPossibleDuplicate: true,
  });
  expect(result).toMatchObject({ ok: true, createdClient: true });
  expect(tx.client.create).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({
        type: "INDIVIDUAL",
        cooperationStatus: "POTENTIAL",
      }),
    }),
  );
});
```

**Step 2: Confirm failure**

```powershell
npx vitest run src/tests/server/crm-customer-entry-create.test.ts
```

Expected: new tests fail.

**Step 3: Implement individual path**

Rules:

1. Require `crm.write`; no enterprise permission required.
2. Normalize phone.
3. Use the shared individual-match query without a final SQL `LIMIT`, lock all
   active `INDIVIDUAL` candidates in deterministic id order with `FOR SHARE`,
   re-read without `take`, then perform exact normalized name/phone matching in
   memory. Only presentation results may be sorted and capped at 10.
4. If `existingClientId` is supplied:
   - Re-read that active Client.
   - Require `type = INDIVIDUAL`.
   - Require normalized name and phone exact match.
   - Reuse it and create a lead if no open lead exists.
5. Without `existingClientId`:
   - Strong duplicate requires an explicit existing-client choice;
     `confirmPossibleDuplicate` cannot bypass it.
   - Weak duplicate requires `confirmPossibleDuplicate = true`.
6. For a new Client write:
   ```ts
   {
     name,
     type: "INDIVIDUAL",
     phone,
     address: address || null,
     gender: gender || null,
     notes: notes || null,
     cooperationStatus: "POTENTIAL",
     internalCode,
   }
   ```
7. Create the lead through the same shared helper used by the enterprise path.

**Step 4: Run green tests**

```powershell
npx vitest run src/tests/server/crm-customer-entry-create.test.ts
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add src/server/crm/customer-entry/create.ts src/tests/server/crm-customer-entry-create.test.ts
git commit -m "feat: create individual customers from sales CRM"
```

---

## Task 8: Expose Server Actions

**Files:**

- Create: `src/server/crm/customer-entry/actions.ts`
- Test: `src/tests/server/crm-customer-entry-actions.test.ts`

**Step 1: Write failing export-contract test**

```ts
import * as actions from "@/server/crm/customer-entry/actions";

it("只导出快捷建档需要的动作", () => {
  expect(actions).toEqual(
    expect.objectContaining({
      searchSalesEnterpriseCandidatesAction: expect.any(Function),
      previewSalesEnterpriseCandidateAction: expect.any(Function),
      searchSalesIndividualDuplicatesAction: expect.any(Function),
      createSalesCustomerWithLeadAction: expect.any(Function),
    }),
  );
});
```

**Step 2: Confirm failure**

```powershell
npx vitest run src/tests/server/crm-customer-entry-actions.test.ts
```

**Step 3: Implement thin wrappers**

Every exported action must:

- Be marked `"use server"`.
- Accept only the validated action input.
- Delegate to the service.
- Return serializable primitives/dates accepted by React Server Actions.
- Never expose dependencies or database clients.

**Step 4: Run green test**

```powershell
npx vitest run src/tests/server/crm-customer-entry-actions.test.ts
```

**Step 5: Commit**

```powershell
git add src/server/crm/customer-entry/actions.ts src/tests/server/crm-customer-entry-actions.test.ts
git commit -m "feat: expose sales customer entry actions"
```

---

## Task 9: Add the Sales Opportunity Entry Button

**Files:**

- Modify: `src/app/(app)/crm/leads/page.tsx`
- Modify: `src/tests/app/crm-leads-page.test.tsx`

**Step 1: Write failing tests**

```ts
it("在需要 crm.read 的销售机会页中，有 crm.write 时显示新增客户入口", async () => {
  // session: CLIENT_ADVISOR
  render(await CrmLeadsPage({ searchParams: Promise.resolve({}) }));
  expect(screen.getByRole("link", { name: "新增客户" })).toHaveAttribute(
    "href",
    "/crm/customers/new",
  );
});

it("有 crm.read 但没有 crm.write 时不显示新增客户入口", async () => {
  // session: custom role with crm.read only
  render(await CrmLeadsPage({ searchParams: Promise.resolve({}) }));
  expect(
    screen.queryByRole("link", { name: "新增客户" }),
  ).not.toBeInTheDocument();
});
```

**Step 2: Confirm failure**

```powershell
npx vitest run src/tests/app/crm-leads-page.test.tsx
```

**Step 3: Implement**

- Use `crmScopeFor(session.user, "crm.write")`.
- The entry remains visible based only on `crm.write`; it is hosted on
  `/crm/leads`, whose parent CRM layout requires `crm.read`. The target page
  must enforce both permissions independently.
- Render a minimum-44px primary link.
- Use the `UserPlus` or `Plus` Lucide icon.
- Keep the mobile layout full-width and the desktop layout aligned to the existing header.

**Step 4: Run green test**

```powershell
npx vitest run src/tests/app/crm-leads-page.test.tsx
```

**Step 5: Commit**

```powershell
git add "src/app/(app)/crm/leads/page.tsx" src/tests/app/crm-leads-page.test.tsx
git commit -m "feat: add sales customer entry point"
```

---

## Task 10: Build the Responsive Page Shell

**Files:**

- Create: `src/app/(app)/crm/customers/new/page.tsx`
- Create: `src/app/(app)/crm/customers/new/_components/sales-customer-create-page.tsx`
- Create: `src/lib/crm/page-session.ts`
- Create: `src/app/(app)/forbidden.tsx`
- Create: `src/app/(app)/_components/crm-access-denied.tsx`
- Create: `src/app/(app)/crm/forbidden.tsx`
- Modify: `src/lib/crm/session.ts`
- Modify: `src/app/(app)/crm/layout.tsx`
- Modify: `src/components/layout/customer-workspace-nav.tsx`
- Create: `src/tests/lib/crm-page-session.test.ts`
- Create: `src/tests/app/crm-forbidden-boundary.test.ts`
- Create: `src/tests/app/crm-forbidden.test.tsx`
- Create: `src/tests/app/crm-customer-create-page.test.tsx`
- Create: `src/tests/lib/sales-customer-task10-next-cleanup-plan.test.ts`
- Create: `src/tests/lib/sales-customer-task10-env-restore.test.ts`
- Create: `src/tests/lib/sales-customer-task10-generated-dir-guard.test.ts`
- Create: `src/tests/lib/support/pwsh.ts`
- Modify: `src/tests/app/customer-workspace-nav.test.tsx`
- Modify: `vitest.config.ts` only to remove any temporary global `server-only`
  alias; do not replace it with a global stub.
- Modify: `package.json`
- Modify: `package-lock.json`

**Step 1: Write failing tests**

Cover:

- A user with both `crm.read` and `crm.write` can open
  `/crm/customers/new`, and the real parent CRM layout plus page renders rather
  than rejecting the request. Cover `CLIENT_ADVISOR`, `CASE_CONSULTANT`, a
  read+write custom role, and the existing enterprise permission branch. The
  enterprise path additionally requires `enterprise.read`.
- A write-only custom role (no `crm.read`, but `crm.write = OWN`) is rejected by
  the page's own guard even though its write check passes; the client shell or
  create form must not render.
- A read-only custom role is rejected because `crm.write` is also required.
- A user without `crm.write` is safely rejected or redirected by the server
  page's existing CRM permission gate; the create form must not render.
- Authenticated CRM permission denial must call `forbidden()` and render the
  nearest CRM 403 boundary, not leak an uncaught `ActionError` or return 500.
- Next.js treats `layout` as the outer component of its segment while
  `forbidden` is a child boundary. Therefore `CrmLayout` denial must be caught
  by the parent route-group `src/app/(app)/forbidden.tsx`, not by
  `src/app/(app)/crm/forbidden.tsx`. Both boundary files may share the same UI
  component; the deeper CRM file remains the fallback for page-level denial.
- Unauthenticated `requireSession` redirects must propagate unchanged and must
  not be converted to `forbidden()`. Other `ActionError` or session failures
  must also propagate unchanged.
- The CRM 403 boundary must expose a Chinese heading plus accessible links back
  to `/crm/leads` and `/`.
- `/crm/customers/new` must mark the “销售机会” workspace tab active for both
  `/crm/leads` and `/crm/customers` flows.
- No `enterprise.read` disables only the enterprise type; personal remains available.
- Page heading is “新增客户”.
- Back link returns to `/crm/leads`.
- The same client component renders at both breakpoints without separate business logic.
- Do not mock `requireCrmSession` itself for the release-gate cases. Exercise
  the real permission matrix by mocking only the underlying session lookup,
  then compose the real `CrmLayout` and page. Include a direct page call for
  the write-only role so the page guard is proven independently of the parent
  layout.

**Step 2: Confirm failure**

```powershell
npx.cmd vitest run `
  src/tests/lib/sales-customer-task10-next-cleanup-plan.test.ts `
  src/tests/lib/sales-customer-task10-env-restore.test.ts `
  src/tests/lib/sales-customer-task10-generated-dir-guard.test.ts `
  src/tests/lib/crm-page-session.test.ts `
  src/tests/app/crm-forbidden-boundary.test.ts `
  src/tests/app/crm-forbidden.test.tsx `
  src/tests/app/crm-customer-create-page.test.tsx `
  src/tests/app/customer-workspace-nav.test.tsx
```

**Step 3: Implement route**

Server page:

```ts
const { session } = await requireCrmPageSession("crm.write", [
  "crm.read",
]);
const canSearchEnterprise = Boolean(
  enterpriseScopeFor(session.user, "enterprise.read"),
);
return (
  <SalesCustomerCreatePage
    canSearchEnterprise={canSearchEnterprise}
  />
);
```

- `src/lib/crm/page-session.ts` is the Server Component-only CRM page guard.
  It calls `requireCrmSession`, then checks any additional required CRM
  permission via `crmScopeFor`.
- `requireCrmSession` throws a dedicated `CrmPermissionDeniedError` subclass of
  `ActionError` only for CRM permission denial. The page guard catches that
  exact class and calls `forbidden()` outside the `try/catch`.
- Redirects from `requireSession`, authentication/session failures, and other
  `ActionError` instances must rethrow unchanged. Do not classify permission
  errors by message or catch every `ActionError`.
- `CrmLayout` uses `requireCrmPageSession("crm.read")`; the new-customer page
  uses `requireCrmPageSession("crm.write", ["crm.read"])`.
- Add the route-group `src/app/(app)/forbidden.tsx` to catch `forbidden()` from
  `CrmLayout`. Keep `src/app/(app)/crm/forbidden.tsx` as the deeper page
  fallback. Both must export the same shared
  `src/app/(app)/_components/crm-access-denied.tsx` UI so the status and wording
  cannot drift.
- The shared 403 UI must use the existing card, button, token and typography
  patterns and return no customer data. Expose
  `data-forbidden-boundary="route-group"` from the parent boundary and
  `data-forbidden-boundary="crm-segment"` from the deeper fallback so real
  HTTP/browser verification can prove which layer rendered.
- The route-group boundary is generic: title “403 · 无权访问此页面” and only
  a “返回工作台” action to `/`; it must not link back to `/crm/leads`.
  The CRM segment fallback keeps the customer-operation wording and may expose
  both “返回销售机会” and “返回首页”.
- `src/lib/crm/page-session.ts` must start with `import "server-only";`. The
  Next-provided `server-only` marker must not be removed or weakened.
- Add the official `server-only` package as a devDependency so Vitest can
  resolve the module. Keep file-level `vi.mock("server-only")` in the page
  integration and page-session tests. Do not add a repo-wide alias or global
  stub; those would disable detection for future server/client-boundary errors.
- Keep service and Server Action permission failures on `ActionError`; do not
  call `forbidden()` outside Server Component page/layout guards.
- Mark the “销售机会” workspace tab active for `/crm/leads` and
  `/crm/customers` paths.

Client shell:

- `PageHeader` with back link.
- Type switch.
- Single-column mobile layout.
- Two-column desktop layout:
  ```text
  grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)]
  ```
- `pb-[calc(6rem+env(safe-area-inset-bottom))] md:pb-8`.
- Maximum width `max-w-6xl`.

**Step 4: Run green test**

```powershell
npx.cmd vitest run `
  src/tests/lib/sales-customer-task10-next-cleanup-plan.test.ts `
  src/tests/lib/sales-customer-task10-env-restore.test.ts `
  src/tests/lib/sales-customer-task10-generated-dir-guard.test.ts `
  src/tests/lib/crm-page-session.test.ts `
  src/tests/app/crm-forbidden-boundary.test.ts `
  src/tests/app/crm-forbidden.test.tsx `
  src/tests/app/crm-customer-create-page.test.tsx `
  src/tests/app/customer-workspace-nav.test.tsx
```

**Step 5: Commit**

```powershell
git add -- `
  "src/app/(app)/crm/customers/new" `
  "src/app/(app)/forbidden.tsx" `
  "src/app/(app)/_components/crm-access-denied.tsx" `
  "src/app/(app)/crm/forbidden.tsx" `
  "src/app/(app)/crm/layout.tsx" `
  "src/components/layout/customer-workspace-nav.tsx" `
  "src/lib/crm/page-session.ts" `
  "src/lib/crm/session.ts" `
  "src/tests/lib/sales-customer-task10-next-cleanup-plan.test.ts" `
  "src/tests/lib/sales-customer-task10-env-restore.test.ts" `
  "src/tests/lib/sales-customer-task10-generated-dir-guard.test.ts" `
  "src/tests/lib/support/pwsh.ts" `
  "src/tests/lib/crm-page-session.test.ts" `
  "src/tests/app/crm-forbidden-boundary.test.ts" `
  "src/tests/app/crm-forbidden.test.tsx" `
  "src/tests/app/crm-customer-create-page.test.tsx" `
  "src/tests/app/customer-workspace-nav.test.tsx" `
  "vitest.config.ts" `
  "package.json" `
  "package-lock.json"
git commit -m "feat: add responsive sales customer page shell"
```

---

## Task 11: Add Enterprise Search and Preview UI

**Files:**

- Create: `src/app/(app)/crm/customers/new/_components/enterprise-customer-picker.tsx`
- Modify: `src/app/(app)/crm/customers/new/_components/sales-customer-create-page.tsx`
- Test: `src/tests/app/crm-customer-enterprise-picker.test.tsx`

**Step 1: Write failing component tests**

Cover:

```ts
it("企业名称、USCC 和完整电话使用同一个搜索框", () => {
  render(<EnterpriseCustomerPicker {...props} />);
  expect(
    screen.getByRole("searchbox", { name: "搜索企业" }),
  ).toHaveAttribute(
    "placeholder",
    "输入企业名称、统一社会信用代码或完整电话",
  );
});

it("新查询不会覆盖旧查询的过期结果", async () => {
  // resolve query B before query A and assert A never replaces B
});

it("他人跟进中的企业不可提交且不显示负责人", async () => {
  // assert disabled card and text
});
```

Additional cases:

- 250–350ms debounce.
- Clear button resets candidates and selected enterprise.
- `NEW`, `REUSE`, `OWN_OPEN`, `OTHER_OPEN`, `INACTIVE`, `MULTIPLE_CLIENTS`.
- `OWN_OPEN` renders “继续跟进”.
- Selected enterprise fetches trusted preview.
- Loading spinner has text for screen readers.
- Empty result gives “未找到匹配企业” and preserves personal-customer option.

**Step 2: Confirm failure**

```powershell
npx vitest run src/tests/app/crm-customer-enterprise-picker.test.tsx
```

**Step 3: Implement**

- Use `useDeferredValue` or an abortable debounce guarded by request sequence.
- Do not use hover-only actions.
- Each result is a `<button type="button">` with at least 44px height.
- After selection, render a read-only `FieldGrid` or definition list:
  - 企业名称
  - 统一社会信用代码
  - 法定代表人
  - 注册地址
  - 行业
  - 登记状态
  - 企业主电话掩码
- Keep `contactName` and `contactPhone` editable.
- On network failure, show inline retry and retain only in-memory query.

**Step 4: Run green test**

```powershell
npx vitest run src/tests/app/crm-customer-enterprise-picker.test.tsx
```

**Step 5: Commit**

```powershell
git add "src/app/(app)/crm/customers/new/_components" src/tests/app/crm-customer-enterprise-picker.test.tsx
git commit -m "feat: add enterprise customer picker"
```

---

## Task 12: Add Individual Customer and Duplicate Confirmation UI

**Files:**

- Create: `src/app/(app)/crm/customers/new/_components/individual-customer-form.tsx`
- Modify: `src/app/(app)/crm/customers/new/_components/sales-customer-create-page.tsx`
- Test: `src/tests/app/crm-customer-individual-form.test.tsx`

**Step 1: Write failing tests**

Cover:

- Name and phone are required.
- `inputMode="tel"` and `autoComplete="tel"` are used for phone.
- Strong duplicate requires selecting the existing customer.
- Weak duplicate shows “可能重复” and an explicit “仍按新客户创建” checkbox.
- `OWN_OPEN` offers “继续跟进”.
- `OTHER_OPEN` blocks creation without exposing another salesperson.
- Switching between enterprise and personal clears the other type's selected state.

**Step 2: Confirm failure**

```powershell
npx vitest run src/tests/app/crm-customer-individual-form.test.tsx
```

**Step 3: Implement**

Personal fields:

```text
姓名* | 手机号*
性别 | 地址
备注
疑似重复提示
```

Use visible labels. Inline errors appear under the relevant field. On submit failure, focus the error summary container.

**Step 4: Run green test**

```powershell
npx vitest run src/tests/app/crm-customer-individual-form.test.tsx
```

**Step 5: Commit**

```powershell
git add "src/app/(app)/crm/customers/new/_components" src/tests/app/crm-customer-individual-form.test.tsx
git commit -m "feat: add individual customer entry form"
```

---

## Task 13: Add Shared Sales Opportunity Fields and Submission

**Files:**

- Create: `src/app/(app)/crm/customers/new/_components/customer-lead-fields.tsx`
- Modify: `src/app/(app)/crm/customers/new/_components/sales-customer-create-page.tsx`
- Consume from: `src/app/(app)/crm/customers/new/_components/individual-customer-form.tsx`
  (`toIndividualCustomerSubmitFields`; do not duplicate its projection in the page)
- Modify: `src/app/(app)/crm/leads/page.tsx`
- Modify: `src/app/(app)/crm/leads/[id]/page.tsx`
- Modify: `src/app/(app)/crm/_components/lead-card.tsx`
- Modify: `src/server/crm/leads.ts`
- Modify: `src/tests/app/crm-leads-page.test.tsx`
- Create: `src/tests/app/crm-lead-detail-contact.test.tsx`
- Create: `src/tests/app/crm-lead-card-contact.test.tsx`
- Modify: `src/tests/server/crm-leads.test.ts`
- Create: `src/tests/app/crm-customer-create-submit.test.tsx`

**Step 1: Write failing tests**

Cover:

- Title is required and defaults to “法律咨询”.
- Intent A/B/C and next follow-up are optional.
- Double click reuses one `operationId`.
- Success routes to `/crm/leads/{leadId}`.
- `OWN_OPEN` routes to the existing lead.
- Import and use `toIndividualCustomerSubmitFields` from the individual form
  module. Assert the captured individual action payload has exactly the schema
  fields `name`, `phone`, `address`, `gender`, `notes`, nullable
  `existingClientId`, and `confirmPossibleDuplicate`; it must not contain
  `selectedRelation`, `submissionState`, or `leadId`.
- A selected existing customer is submitted only when `existingClientId` and
  `selectedRelation.clientId` are identical and the relation is `REUSE` or
  `OWN_OPEN`; otherwise submission is blocked and the existing selection is
  omitted from the action payload.
- Server `ActionError` is displayed without a false success toast.
- In `src/tests/app/crm-customer-create-submit.test.tsx`, keep an executable
  test named “生产 Flight digest 错误显示中文且无虚假成功”: reject the mocked
  server action with a generic `Error("Minified React error #441")` carrying
  `digest: "ACTION_ERROR:..."`, assert the page renders the digest's Chinese
  message through `actionErrorMessage`, and assert `router.push` plus the
  success toast are not called.
- Offline submit shows “新增客户需要联网完成” and does not call `queueCrmActivity`.
- Claimed owner Leads prefer `lead.contactPhone`; load only fall back to
  `client.phone` when the snapshot phone is empty, and render it in list/detail/dialer.
- Pool, unclaimed, and other-owner Leads without `crm.write=ALL` omit
  `contactName`, `contactPhone`, and `client.phone` from DTO and UI.
- `scope=pool` phone search emits no `client.phone` or `contactPhone` predicate.
- Mixed `scope=all` phone predicates are guarded by non-pool ownership and
  `crm.write=ALL`/owner visibility.
- `crm.read=ALL` with `crm.write=OWN` hides other-owner claimed contact data.

**Step 2: Confirm failure**

```powershell
npx vitest run src/tests/app/crm-customer-create-submit.test.tsx
```

**Step 3: Implement**

- Generate `operationId` once with `crypto.randomUUID()` when the user first submits and retain it for retries.
- Submit both enterprise/individual discriminated inputs to the server action.
- For individuals, build the action input from
  `toIndividualCustomerSubmitFields(individualValue)` and then add only
  `kind`, `operationId`, and `lead`. Never spread `individualValue`,
  `selectedRelation`, `submissionState`, or `leadId` into the action payload.
  Map the projection's nullable `existingClientId` to `undefined` when absent.
- Use `selectedRelation` only in UI state for routing/navigation decisions;
  the server action revalidates the selected client by exact normalized
  identity.
- For visible owned Leads, list/detail/dialer contact display prefers the
  Lead contact snapshot phone and falls back to `client.phone`; pre-claim pool Leads
  never show contact name or phone.
- Use `phone = lead.contactPhone ?? client.phone` only after DTO authorization.
  Detail and dialer use the same resolved phone; pool/unclaimed Leads render no
  contact details and no `tel:` link.
- Render a sticky mobile submit bar above mobile navigation:
  ```tsx
  <div className="fixed inset-x-0 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-30 border-t bg-card p-3 md:static md:border-0 md:bg-transparent md:p-0">
  ```
- On desktop, render the submit action inside the right form panel.
- Disable the submit action while pending and show text feedback.
- On rejected server actions, read the user-facing message with
  `actionErrorMessage`; the same mapping path must cover production Flight
  digest errors rather than relying on `Error.message`.
- Use `router.push` for the returned lead ID and `router.refresh`.

**Step 4: Run green test**

```powershell
npx vitest run src/tests/app/crm-customer-create-submit.test.tsx src/tests/app/crm-leads-page.test.tsx src/tests/app/crm-lead-detail-contact.test.tsx src/tests/app/crm-lead-card-contact.test.tsx src/tests/server/crm-leads.test.ts
```

**Step 5: Commit**

```powershell
git add "src/app/(app)/crm/customers/new/_components" "src/app/(app)/crm/leads/page.tsx" "src/app/(app)/crm/leads/[id]/page.tsx" "src/app/(app)/crm/_components/lead-card.tsx" src/server/crm/leads.ts src/tests/app/crm-customer-create-submit.test.tsx src/tests/app/crm-leads-page.test.tsx src/tests/app/crm-lead-detail-contact.test.tsx src/tests/app/crm-lead-card-contact.test.tsx src/tests/server/crm-leads.test.ts
git commit -m "feat: submit sales customer and lead together"
```

The `_components` path intentionally covers the projection import source; do
not add a second submit-field type or spread UI-only state into the action.

---

## Task 14: Accessibility and Responsive Regression

**Files:**

- Modify: `src/components/patterns/moan.tsx` only to add an optional
  `backClassName` prop for the page-local back link; preserve default output.
- Modify: `src/app/(app)/crm/customers/new/_components/sales-customer-create-page.tsx`
- Modify: `src/app/(app)/crm/customers/new/_components/enterprise-customer-picker.tsx`
- Modify: `src/app/(app)/crm/customers/new/_components/individual-customer-form.tsx`
- Modify: `src/app/(app)/crm/customers/new/_components/customer-lead-fields.tsx`
- Test: `src/tests/app/crm-customer-create-accessibility.test.tsx`
- Modify: `src/tests/app/crm-customer-create-page.test.tsx`
- Modify: `src/tests/app/crm-customer-create-submit.test.tsx`
- Modify: `src/tests/app/crm-customer-individual-form.test.tsx`
- Update: `docs/plans/2026-12-04-sales-customer-quick-create.md`

**Step 1: Write failing accessibility tests**

Cover:

- All form controls have accessible names.
- Type switch uses a `fieldset`/`legend` with native radio semantics, or a
  complete tab implementation with matching tabpanel semantics.
- Search result list has a label and result count.
- Errors are associated with fields.
- Error summary receives focus on failed submit.
- Buttons have accessible names and no hover-only discovery.
- Touch target classes include `min-h-11` on mobile actions.
- The `PageHeader` back link has a touch area of at least 44×44px while
  preserving its visible compact typography.
- Invalid submits remain mouse/touch clickable so the validation summary
  appears and receives focus.
- The page has one top-level form; nested regions use non-form landmarks.
- Customer component IDs come from `useId`, including errors, status,
  result lists and enterprise previews.
- Native customer-type radios use visible labels and descriptions.
- The CRM parent supplies `min-h-dvh`; the page avoids its own `100vh` or
  `100dvh` height.
- Mobile content padding clears both the fixed submit bar and bottom nav.

**Step 2: Confirm failure**

```powershell
npx vitest run src/tests/app/crm-customer-create-accessibility.test.tsx
```

**Step 3: Implement fixes**

- Add `aria-describedby`.
- Use `role="alert"` for submit failures and `tabIndex={-1}`.
- Add `aria-live="polite"` for loading and result count.
- Ensure tab order follows visual order.
- Confirm `prefers-reduced-motion` behavior.
- Disable submit only for pending or offline states; validation still runs on
  click and focuses the page error summary.
- Remove nested form semantics and prevent search Enter from submitting the
  customer form.
- Scope all customer-component IDs and semantic references with `useId`.
- Remove overriding `aria-label` values from native customer-type radios.
- Add an optional `PageHeader.backClassName` (or an equivalently scoped prop)
  and use `min-h-11` for this page's back link. Do not change the shared
  `.mo-back` geometry in this task, because that would silently alter every
  page using `PageHeader`.
- Rely on the CRM layout's `min-h-dvh` and reserve `9rem` above the safe area
  for the fixed submit bar above bottom navigation.

**Step 4: Run green test**

```powershell
npx vitest run src/tests/app/crm-customer-create-accessibility.test.tsx
```

**Step 5: Commit**

```powershell
git add -- `
  "src/components/patterns/moan.tsx" `
  "src/app/(app)/crm/customers/new/_components/sales-customer-create-page.tsx" `
  "src/app/(app)/crm/customers/new/_components/enterprise-customer-picker.tsx" `
  "src/app/(app)/crm/customers/new/_components/individual-customer-form.tsx" `
  "src/app/(app)/crm/customers/new/_components/customer-lead-fields.tsx" `
  "src/tests/app/crm-customer-create-accessibility.test.tsx" `
  "src/tests/app/crm-customer-create-page.test.tsx" `
  "src/tests/app/crm-customer-create-submit.test.tsx" `
  "src/tests/app/crm-customer-individual-form.test.tsx" `
  "docs/plans/2026-12-04-sales-customer-quick-create.md"
git commit -m "fix: correct customer entry accessibility semantics"
```

Before committing, run `git status --short`. If Task14 actually modified any
additional file, add that exact path to both the Files list above and this
`git add` command.

---

## Task 15: PostgreSQL Concurrency and Transaction Integration Tests

**Files:**

- Create: `src/tests/integration/crm-customer-entry.postgres.test.ts`
- Create: `src/tests/integration/counter-schema-postgres-config.ts`,
  `src/tests/lib/counter-schema-postgres-config.test.ts`,
  `src/tests/lib/crm-counter-postgres-runner.test.ts`
- Create: `scripts/test-crm-counter-postgres.mjs`
- Create runner support:
  `scripts/support/counter-test-runner.mjs`,
  `scripts/support/process-tree-runner.mjs`,
  `scripts/support/redact-database-output.mjs`
- Export transaction cores without changing the public authorization path:
  `src/server/crm/customer-entry/create.ts`
- Add the full-chain package script:
  `package.json`
- Restore the existing enterprise policy without schema-based relaxation:
  `src/tests/integration/enterprise-schema-postgres-config.ts`,
  `src/tests/lib/enterprise-schema-postgres-config.test.ts`
- Update verified transaction implementation:
  `src/lib/system-counter.ts`, `src/server/clients/code-generator.ts`
- Update focused coverage:
  `src/tests/lib/system-counter-transaction.test.ts`,
  `src/tests/server/client-code-generator.test.ts`,
  `src/tests/server/crm-customer-entry-create.test.ts`

The completed implementation covers the full CRM customer-entry transaction
and concurrency matrix. It retains the original SystemSetting counter proofs:

- Failed outer transactions roll the counter back and do not consume a number.
- Two increments in one transaction return consecutive values and retain JSONB
  object shape.
- Concurrent transactions return each value from `1..N` exactly once.
- A `connection_limit=1` pool completes an interactive transaction without
  acquiring a nested counter transaction connection.
- The persisted `updatedAt` advances when the counter is upserted.

The same integration file also drives the exported enterprise and individual
transaction cores against a real, fully migrated PostgreSQL schema. This proves
Client/SalesLead atomicity, duplicate constraints, replay, contact snapshots and
all customer-relation branches while keeping public Server Action authorization
unchanged.

**Step 1: Add guarded integration tests**

The counter integration has its own policy and reads only
`CRM_COUNTER_TEST_DATABASE_URL`; it must never fall back to `DATABASE_URL`.
That URL must explicitly contain a schema matching
`^crm_counter_test_[a-z0-9_]+$`. Missing schema, `public`, `foo_test`,
`integration_other`, uppercase names, and production/prod/live/shared markers
in the host, database, or schema are hard failures. Skip locally only when the
dedicated URL is absent; a missing URL under CI is a hard failure. The generic
enterprise guard remains unchanged and continues to read only
`ENTERPRISE_SCHEMA_TEST_DATABASE_URL` with its existing test-database policy.

`scripts/test-crm-counter-postgres.mjs` accepts `DATABASE_URL` only as the admin
connection. It creates an exact random `crm_counter_test_<hex>` schema, copies
the full Prisma schema and all 11 migrations to a temporary migration project,
and prepends a session-local `search_path` setting so migrations can read the
database-global `pg_trgm` extension from `public` while every object creation
still targets the isolated schema. It then runs `prisma migrate deploy`, passes
the generated schema-only `?schema=` URL to Vitest in a child process, and always
drops the exact schema after the child exits.

The child receives both `DATABASE_URL` and `CRM_COUNTER_TEST_DATABASE_URL` set
to the generated schema URL plus a newly generated, never-printed
`STORAGE_ENCRYPTION_KEY`; `PGPASSWORD` and `PGPASSFILE` are removed. Child
stdout/stderr use pipes rather than inherited stdio, and PostgreSQL URLs,
passwords and the temporary encryption key are redacted before forwarding.
Cleanup asserts the schema count is zero, every public table's row count and
`xmin` fingerprint is unchanged, the temporary migration directory is gone,
and the protected parent environment is restored. Migration and Vitest share a
hard 10-minute total deadline. Timeouts and terminal signals terminate the
complete child process tree (`taskkill /T /F` on Windows, process group SIGKILL
on POSIX), wait a bounded five seconds for exit, and then continue through the
same `finally` schema/public/env cleanup path.

The remaining full CRM integration matrix must verify:

1. Two concurrent enterprise creates for the same enterprise produce:
   - one active Client
   - one open SalesLead
   - one success or one safe conflict result
2. USCC partial uniqueness remains intact.
3. Open-lead partial uniqueness remains intact.
4. Failed lead creation rolls back Client creation.
5. Failed strict audit rolls back Client and lead creation.
6. Replayed operation returns the same IDs.
7. A soft-deleted matching Client blocks a new customer.
8. Two historical active Clients for one enterprise return `MULTIPLE_CLIENTS`.
9. SalesLead contact snapshots (`contactName` / `contactPhone`) are written in
   the same transaction; OWN_OPEN updates the locked owned Lead, and replay or
   a failed operation does not create an extra Lead or duplicate an update.
10. Individual duplicate search sets transaction-local `statement_timeout`
    before its broad candidate query, still exact-reviews all candidates in
    memory, and never adds a SQL `LIMIT` that can hide a later true match.
11. With a restricted connection pool, multiple concurrent NEW customer
    transactions complete without deadlock/timeouts; no nested
    `prisma.$transaction` counter connection is acquired.
12. A counter increment inside a failed Client/lead transaction rolls back with
    that transaction and does not consume a number.
13. Concurrent NEW customer transactions receive unique sequential codes.
14. REUSE, OWN_OPEN, OTHER_OPEN, INACTIVE, MULTIPLE_CLIENTS, weak-OTHER and
    validation-rejected paths do not increment the customer counter.

**Step 2: Confirm failure**

```powershell
npx vitest run src/tests/integration/crm-customer-entry.postgres.test.ts
```

Expected before implementation: missing service or failing assertions. With no
local test URL, the command must report an explicit skip and must not be counted
as a pass.

**Step 3: Fix transaction ordering**

- Keep enterprise-row lock -> client row lock/read/write -> lead insert order.
- For OWN_OPEN, lock and re-check the open Lead before updating only its contact
  snapshot; never change owner/stage, and do not lock unrelated tables.
- Keep source creation and audit on the same transaction client.
- Generate client codes with `generateClientCodeWithClient(tx)` only inside a
  NEW Client branch. This executes the atomic SystemSetting upsert through the
  current transaction client and never opens a nested transaction.
- Keep `set_config('statement_timeout', ..., true)` inside the individual-search
  transaction. Do not change instance/global PostgreSQL settings.
- Record the scale follow-up for Task 17: normalized/expression indexes or
  normalized search keys, plus a global infrastructure-level limiter whose
  threshold is validated under realistic client volume.

```powershell
$env:DATABASE_URL = '<existing PostgreSQL admin connection URL>'
npm.cmd run test:crm-customer-entry-postgres
```

Expected: the runner prints the generated schema, Vitest passes all four counter
integration tests, then prints `CRM_COUNTER_SCHEMA_REMOVED=...` and exits zero.
A skipped direct Vitest run without `CRM_COUNTER_TEST_DATABASE_URL` is not
evidence that the restricted-pool scenarios passed.

This task introduces no Prisma migration. It verifies the existing `SystemSetting`
JSONB counter and caller-owned transaction behavior.

**Step 4: Run green test**

```powershell
npm.cmd run test:crm-customer-entry-postgres
```

Actual full-chain verification evidence on 2026-12-05:

- Runner generated `crm_counter_test_3a50aedf7d8a7d1f`, applied all 11
  migrations, executed Vitest, and removed it.
- Result: `1 passed` file and `20 passed` integration tests, including the
  original four counter tests and the complete matrix.
- Post-run read-only check: `crm_counter_test_%` schema count `0`.
- Post-run read-only check: all 25 public tables retained an unchanged
  count/`xmin` fingerprint; runner output also reported
  `CRM_PUBLIC_BUSINESS_TABLES_UNCHANGED=true`.
- Post-run checks: temporary migration directories `0`;
  `CRM_COUNTER_SCHEMA_REMOVED`,
  `CRM_COUNTER_SCHEMA_PATTERN_REMAINING=0`,
  `CRM_TEST_ENV_RESTORED` printed; no child service process remained.
- A controlled `CRM_COUNTER_CHILD_TIMEOUT_MS=1000` smoke run terminated the
  migration process tree, removed its schema, retained the public fingerprint
  and restored the environment as intended.
- Generic CI-equivalent regression excluding this dedicated file:
  `216 passed | 9 skipped` files and `2288 passed | 67 skipped` tests with
  `--maxWorkers=4`; lint and typecheck passed.
- The first full migration attempt failed with PostgreSQL `42704` because the
  database-global `pg_trgm` extension lives in `public` while the temporary
  schema-only `search_path` could not see `gin_trgm_ops`. The final runner copies
  migrations to a temporary project and prepends
  `SET search_path = "<temporary schema>", public`, allowing reads of that
  extension while all unqualified object creation remains in the temporary
  schema. The failed attempt still removed its schema and kept public unchanged.

**Step 5: Commit**

```powershell
git add `
  docs/plans/2026-12-04-sales-customer-quick-create.md `
  package.json `
  scripts/test-crm-counter-postgres.mjs `
  scripts/support/counter-test-runner.mjs `
  scripts/support/process-tree-runner.mjs `
  scripts/support/redact-database-output.mjs `
  src/lib/system-counter.ts `
  src/tests/integration/counter-schema-postgres-config.ts `
  src/tests/integration/enterprise-schema-postgres-config.ts `
  src/tests/lib/crm-counter-postgres-runner.test.ts `
  src/tests/lib/system-counter-transaction.test.ts `
  src/tests/lib/counter-schema-postgres-config.test.ts `
  src/tests/lib/enterprise-schema-postgres-config.test.ts `
  src/tests/server/client-code-generator.test.ts `
  src/tests/server/crm-customer-entry-create.test.ts `
  src/tests/integration/crm-customer-entry.postgres.test.ts `
  src/server/crm/customer-entry/create.ts
git commit -m "test: verify sales customer concurrency"
```

---

## Task 16: Browser Verification on Desktop and Mobile

**Files:**

- Create: `docs/verification/2026-12-04-sales-customer-quick-create.md`
- Create: `docs/verification/assets/task16-http-matrix.json`

**Step 1: Run the app**

```powershell
$workspace = (Resolve-Path -LiteralPath '.').Path
$devDir = Join-Path $workspace '.next-dev'
$buildDir = Join-Path $workspace '.next-build'

function Assert-WorkspaceGeneratedDir {
  param([string]$Path, [string]$ExpectedLeaf)
  $fullPath = [IO.Path]::GetFullPath($Path)
  if (
    [IO.Path]::GetDirectoryName($fullPath) -ne $workspace -or
    [IO.Path]::GetFileName($fullPath) -ne $ExpectedLeaf
  ) {
    throw "Unsafe generated directory: $fullPath"
  }
  if (Test-Path -LiteralPath $fullPath) {
    $item = Get-Item -LiteralPath $fullPath -Force
    if (
      ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or
      -not [string]::IsNullOrEmpty($item.LinkType)
    ) {
      throw "Refusing to use reparse-point generated directory: $fullPath"
    }
    $resolved = (Resolve-Path -LiteralPath $fullPath).Path
    if (
      [IO.Path]::GetDirectoryName($resolved) -ne $workspace -or
      [IO.Path]::GetFileName($resolved) -ne $ExpectedLeaf
    ) {
      throw "Resolved generated directory escaped workspace: $resolved"
    }
    $nestedReparsePoints = @(
      Get-ChildItem -LiteralPath $fullPath -Recurse -Force -Attributes ReparsePoint -ErrorAction Stop
    )
    if ($nestedReparsePoints.Count -gt 0) {
      throw "Refusing to delete directory containing reparse points: $fullPath"
    }
  }
  return $fullPath
}

function Capture-ProcessEnv {
  param([string]$Name)
  $Existed = Test-Path -LiteralPath "Env:$Name"
  $Value = if ($Existed) {
    [Environment]::GetEnvironmentVariable($Name, 'Process')
  } else {
    $null
  }
  [pscustomobject]@{ Existed = $Existed; Value = $Value }
}

function Restore-ProcessEnv {
  param(
    [string]$Name,
    $Captured
  )

  if ($Captured.Existed) {
    $Value = [string]$Captured.Value
    [Environment]::SetEnvironmentVariable($Name, $Value, 'Process')
    if (-not (Test-Path -LiteralPath "Env:$Name")) {
      throw "Environment variable restore mismatch: $Name"
    }
    $current = [Environment]::GetEnvironmentVariable($Name, 'Process')
    if ($current -cne $Value) {
      throw "Environment variable restore mismatch: $Name"
    }
  } else {
    if (Test-Path -LiteralPath "Env:$Name") {
      Remove-Item -LiteralPath "Env:$Name" -ErrorAction Stop
    }
    if (Test-Path -LiteralPath "Env:$Name") {
      throw "Environment variable restore mismatch: $Name"
    }
  }
}

$devDir = Assert-WorkspaceGeneratedDir $devDir '.next-dev'
$buildDir = Assert-WorkspaceGeneratedDir $buildDir '.next-build'

$tracked = git ls-files -- .next-dev .next-build
if ($LASTEXITCODE -ne 0) { throw 'git ls-files failed' }
if ($tracked) { throw "Refusing to use tracked build paths: $tracked" }

$distDirCaptured = Capture-ProcessEnv 'NEXT_DIST_DIR'
$primaryError = $null
$cleanupErrors = [System.Collections.Generic.List[string]]::new()

try {
  $env:NEXT_DIST_DIR = '.next-dev'
  npx.cmd next dev
  $devExitCode = $LASTEXITCODE
  if ($devExitCode -ne 0) {
    throw "next dev failed with exit code $devExitCode"
  }
}
catch {
  $primaryError = $_
}
finally {
  try {
    Restore-ProcessEnv 'NEXT_DIST_DIR' $distDirCaptured
  }
  catch {
    $cleanupErrors.Add("NEXT_DIST_DIR restore failed: $($_.Exception.Message)")
  }
  try {
    $devDir = Assert-WorkspaceGeneratedDir $devDir '.next-dev'
    if (Test-Path -LiteralPath $devDir) {
      Remove-Item -LiteralPath $devDir -Recurse -Force -ErrorAction Stop
    }
  }
  catch {
    $cleanupErrors.Add("$devDir removal failed: $($_.Exception.Message)")
  }
}

try {
  if (Test-Path -LiteralPath $devDir) { throw "$devDir remains after cleanup" }
  if (Test-Path -LiteralPath $buildDir) { throw "$buildDir remains after cleanup" }
  $residual = git status --short --ignored -- .next-dev .next-build
  if ($LASTEXITCODE -ne 0) { throw 'git status --ignored failed' }
  if ($residual) { throw "Generated build paths remain:`n$residual" }
}
catch {
  $cleanupErrors.Add($_.Exception.Message)
}

if ($cleanupErrors.Count -gt 0) {
  $message = "Cleanup verification failed:`n$($cleanupErrors -join "`n")"
  if ($primaryError) {
    $message += "`nPrimary error: $($primaryError.Exception.Message)"
  }
  throw $message
}
if ($primaryError) { throw $primaryError }
```

The dev command restores the prior `NEXT_DIST_DIR` value in `finally` and
removes only the asserted workspace-local `.next-dev` directory. Because both
generated directories are gitignored, the final residual check must use
`git status --short --ignored`.

After the dev terminal reports `Ready`, verify readiness from a second
PowerShell terminal:

```powershell
$ready = Invoke-WebRequest -Uri 'http://127.0.0.1:3000/api/health' -UseBasicParsing
if ($ready.StatusCode -ne 200) {
  throw "next dev readiness failed with HTTP $($ready.StatusCode)"
}
```

PowerShell cleanup behavior is covered by three explicit Task10 tests:

- `sales-customer-task10-next-cleanup-plan.test.ts` validates the checked-in
  plan, wiring, PowerShell patterns, and cleanup contract without spawning a
  process.
- `sales-customer-task10-env-restore.test.ts` executes absent/empty/nonempty
  environment restoration on Windows.
- `sales-customer-task10-generated-dir-guard.test.ts` executes the nested
  junction/reparse-point refusal on Windows.

GitHub Actions on Ubuntu skips the Windows-only junction behavior. That CI
result does not replace the mandatory Windows-local Task17 cleanup gate.

Task 17's production build uses a one-off random `STORAGE_ENCRYPTION_KEY` only
for the build process. It must not be logged, persisted, or reused for runtime
data encryption.

**Step 2: Use GEO browser**

Verify with fictitious data only:

1. 1440px desktop:
   - Enterprise search by name.
   - Enterprise search by full phone.
   - Enterprise search by USCC.
   - Existing customer reuse.
   - Own-open lead redirect.
   - Other-owner block.
   - Claimed Leads use `lead.contactPhone` before `client.phone`; pool Leads
     expose no `contactName`, `contactPhone`, or `client.phone` before claim.
2. 390px mobile:
   - Touch all controls.
   - Open and close soft keyboard.
   - Scroll long registered address.
   - Submit sticky action above mobile bottom navigation.
   - Personal duplicate confirmation.
3. Permission checks:
   - Built-in `CLIENT_ADVISOR` and `CASE_CONSULTANT`: `crm.read + crm.write`
     succeed, enterprise remains available through `enterprise.read`, and the
     target route returns 200 with the “新增客户” heading.
   - Custom `crm.read + crm.write`: the target route returns 200 with the
     “新增客户” heading.
   - Custom write-only (`crm.write = OWN`, no `crm.read`): the complete route
     is rejected first by the parent CRM layout, returns HTTP 403, and renders
     the route-group forbidden boundary instead of the create shell. Confirm
     the response/DOM contains `data-forbidden-boundary="route-group"`, has no
     “返回销售机会” link, contains “返回工作台” to `/`, and clicking it reaches
     the workbench rather than another 403 loop.
   - Custom read-only (`crm.read`, no `crm.write`): no entry button; direct
     navigation reaches the page guard, returns HTTP 403, and renders the CRM
     segment fallback. Confirm the response/DOM contains
     `data-forbidden-boundary="crm-segment"` and exposes both “返回销售机会”
     and “返回首页”.
   - Unauthenticated direct navigation redirects to `/login` and must not render
     the CRM 403 boundary.
   - Custom `crm.read + crm.write` without `enterprise.read`: personal path
     remains usable and enterprise is explicitly unavailable.
4. Offline:
   - Disable network.
   - Confirm submit explains that network is required.
   - Confirm no new customer data is saved to IndexedDB.

Use GEO browser for this access matrix. Capture the actual navigation status
for each identity, including the 200 sales page, authenticated 403 CRM
forbidden boundary, and unauthenticated redirect to `/login`. This
browser/HTTP matrix is the Task 16 release gate and cannot be replaced by a
page test that directly mocks the CRM permission function.

**Step 3: Record evidence**

Write:

- machine-readable HTTP matrix in
  `docs/verification/assets/task16-http-matrix.json`, including the build
  commit, response status/location, forbidden-boundary evidence, create-shell
  detection, body-text phrases, and response-body hashes
- viewport sizes
- test identities/roles
- HTTP status for allowed 200, authenticated 403 and unauthenticated redirect
  cases
- actions performed
- result
- screenshots or artifact references
- any residual risks

**Step 4: Commit**

```powershell
git add docs/verification/2026-12-04-sales-customer-quick-create.md
git commit -m "docs: verify sales customer quick create"
```

---

## Task 17: Full Verification and Release Handoff

**Files:**

- Update: `.github/workflows/ci.yml`,
  `src/tests/lib/enterprise-ci-workflow.test.ts`,
  `src/tests/lib/sales-customer-task10-next-cleanup-plan.test.ts`, and
  verification documentation when the CI gate or release evidence changes.
- Update: `.dockerignore`, `.gitignore`, and
  `src/tests/server/enterprise-import.test.ts` for Docker build-context
  exclusions and the single committed PostgreSQL evidence log.
- Create:
  `docs/verification/2026-12-04-sales-customer-release-handoff.md` and
  `docs/verification/assets/task17-postgres-evidence.log`.

**Step 1: Run all related suites**

Run the generic related suite with its default file parallelism, excluding only
the dedicated full-CRM PostgreSQL file. The counter/code-generator files remain
authoritative unit coverage. The dedicated file is then executed by its runner
against a random migrated schema; it may skip only on a local machine without
an isolated database and must never skip in CI. The URL must contain a schema
matching `^crm_counter_test_[a-z0-9_]+$`; missing or invalid CI configuration
fails the counter guard test.

```powershell
npx.cmd vitest run --exclude src/tests/integration/crm-customer-entry.postgres.test.ts `
  src/tests/lib/sales-customer-task10-next-cleanup-plan.test.ts `
  src/tests/lib/sales-customer-task10-env-restore.test.ts `
  src/tests/lib/sales-customer-task10-generated-dir-guard.test.ts `
  src/tests/lib/system-counter-transaction.test.ts `
  src/tests/lib/counter-schema-postgres-config.test.ts `
  src/tests/lib/enterprise-schema-postgres-config.test.ts `
  src/tests/lib/crm-counter-postgres-runner.test.ts `
  src/tests/server/crm-customer-entry-schema.test.ts `
  src/tests/server/client-code-generator.test.ts `
  src/tests/server/crm-customer-entry-status.test.ts `
  src/tests/server/crm-customer-entry-actions.test.ts `
  src/tests/server/crm-customer-entry-search.test.ts `
  src/tests/server/crm-customer-entry-create.test.ts `
  src/tests/server/crm-customer-entry-individual-match.test.ts `
  src/tests/app/crm-customer-create-page.test.tsx `
  src/tests/lib/crm-page-session.test.ts `
  src/tests/app/crm-forbidden-boundary.test.ts `
  src/tests/app/crm-forbidden.test.tsx `
  src/tests/server/crm-leads.test.ts `
  src/tests/app/crm-leads-page.test.tsx `
  src/tests/app/crm-mobile-nav.test.tsx `
  src/tests/app/customer-workspace-nav.test.tsx `
  src/tests/server/enterprise-search-sql.test.ts `
  src/tests/server/enterprise-actions.test.ts
```

The dedicated runner is the release evidence for the full 20-test CRM
transaction/concurrency matrix:

```powershell
$env:DATABASE_URL = '<existing PostgreSQL admin connection URL>'
npm.cmd run test:crm-customer-entry-postgres
```

It must report `20 passed`, remove the generated schema even on timeout/failure,
and leave zero `crm_counter_test_%` schemas before Task17 can be considered
complete. The runner has one hard 10-minute total budget shared by migration and
Vitest, and terminates the complete process tree on Windows and POSIX. The
runner contract test verifies that the child's `DATABASE_URL` and
`CRM_COUNTER_TEST_DATABASE_URL` both equal the generated test URL, credentials
are redacted, and timeout/kill plans are safe.

GitHub Actions intentionally uses a stricter two-step gate after typecheck and
before build: the full Vitest suite excluding only the dedicated CRM
PostgreSQL file, followed by
`npm run test:crm-customer-entry-postgres`. The full exclusion command is a
superset of the 24-file related command above and is accepted as the CI gate.
The local 24-file run is focused release evidence, not a substitute for remote
CI. The CI job timeout must be 30 minutes so the generic suite plus the isolated
full-CRM PostgreSQL runner both complete. The generic step must not use
`CRM_COUNTER_TEST_DATABASE_URL`; the runner creates and owns the random schema.

Remote CI cannot be green until an explicitly authorized push/PR runs the
workflow. A successful push/PR workflow on the final release commit is a
required release gate before any NAS deployment.

**Step 2: Complete the Windows PowerShell cleanup gate**

The Step 1 command is the authoritative related-suite run. It uses the default
parallel execution and must complete without test or subprocess timeouts.

- GitHub Actions Ubuntu skips nested junction behavior because junctions are a
  Windows construct. The static plan test must still pass.
- On Windows, PowerShell 7 (`pwsh`) is required. The environment test fails with
  the probe stdout/stderr when `pwsh` is missing.
- The Windows-local release gate is mandatory: run Step 1 with `pwsh` available
  and record that absent, empty, and nonempty environment restoration plus the
  nested junction refusal all passed.
- PowerShell behavior tests use a 30-second Vitest timeout and a 15-second
  per-subprocess timeout. A timeout, non-zero exit, or signal termination is a
  release blocker.

**Step 3: Run static checks**

```powershell
$workspace = (Resolve-Path -LiteralPath '.').Path
$devDir = Join-Path $workspace '.next-dev'
$buildDir = Join-Path $workspace '.next-build'

function Assert-WorkspaceGeneratedDir {
  param([string]$Path, [string]$ExpectedLeaf)
  $fullPath = [IO.Path]::GetFullPath($Path)
  if (
    [IO.Path]::GetDirectoryName($fullPath) -ne $workspace -or
    [IO.Path]::GetFileName($fullPath) -ne $ExpectedLeaf
  ) {
    throw "Unsafe generated directory: $fullPath"
  }
  if (Test-Path -LiteralPath $fullPath) {
    $item = Get-Item -LiteralPath $fullPath -Force
    if (
      ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or
      -not [string]::IsNullOrEmpty($item.LinkType)
    ) {
      throw "Refusing to use reparse-point generated directory: $fullPath"
    }
    $resolved = (Resolve-Path -LiteralPath $fullPath).Path
    if (
      [IO.Path]::GetDirectoryName($resolved) -ne $workspace -or
      [IO.Path]::GetFileName($resolved) -ne $ExpectedLeaf
    ) {
      throw "Resolved generated directory escaped workspace: $resolved"
    }
    $nestedReparsePoints = @(
      Get-ChildItem -LiteralPath $fullPath -Recurse -Force -Attributes ReparsePoint -ErrorAction Stop
    )
    if ($nestedReparsePoints.Count -gt 0) {
      throw "Refusing to delete directory containing reparse points: $fullPath"
    }
  }
  return $fullPath
}

function Capture-ProcessEnv {
  param([string]$Name)
  $Existed = Test-Path -LiteralPath "Env:$Name"
  $Value = if ($Existed) {
    [Environment]::GetEnvironmentVariable($Name, 'Process')
  } else {
    $null
  }
  [pscustomobject]@{ Existed = $Existed; Value = $Value }
}

function Restore-ProcessEnv {
  param(
    [string]$Name,
    $Captured
  )

  if ($Captured.Existed) {
    $Value = [string]$Captured.Value
    [Environment]::SetEnvironmentVariable($Name, $Value, 'Process')
    if (-not (Test-Path -LiteralPath "Env:$Name")) {
      throw "Environment variable restore mismatch: $Name"
    }
    $current = [Environment]::GetEnvironmentVariable($Name, 'Process')
    if ($current -cne $Value) {
      throw "Environment variable restore mismatch: $Name"
    }
  } else {
    if (Test-Path -LiteralPath "Env:$Name") {
      Remove-Item -LiteralPath "Env:$Name" -ErrorAction Stop
    }
    if (Test-Path -LiteralPath "Env:$Name") {
      throw "Environment variable restore mismatch: $Name"
    }
  }
}

$devDir = Assert-WorkspaceGeneratedDir $devDir '.next-dev'
$buildDir = Assert-WorkspaceGeneratedDir $buildDir '.next-build'

$tracked = git ls-files -- .next-dev .next-build
if ($LASTEXITCODE -ne 0) { throw 'git ls-files failed' }
if ($tracked) { throw "Refusing to use tracked build paths: $tracked" }

$distDirCaptured = Capture-ProcessEnv 'NEXT_DIST_DIR'
$primaryError = $null
$cleanupErrors = [System.Collections.Generic.List[string]]::new()

try {
  $env:NEXT_DIST_DIR = '.next-dev'
  npx.cmd next typegen
  if ($LASTEXITCODE -ne 0) { throw "next typegen failed with exit code $LASTEXITCODE" }
  npx.cmd tsc --noEmit
  if ($LASTEXITCODE -ne 0) { throw "tsc failed with exit code $LASTEXITCODE" }
  npm run lint
  if ($LASTEXITCODE -ne 0) { throw "lint failed with exit code $LASTEXITCODE" }
}
catch {
  $primaryError = $_
}
finally {
  try {
    Restore-ProcessEnv 'NEXT_DIST_DIR' $distDirCaptured
  }
  catch {
    $cleanupErrors.Add("NEXT_DIST_DIR restore failed: $($_.Exception.Message)")
  }
  try {
    $devDir = Assert-WorkspaceGeneratedDir $devDir '.next-dev'
    if (Test-Path -LiteralPath $devDir) {
      Remove-Item -LiteralPath $devDir -Recurse -Force -ErrorAction Stop
    }
  }
  catch {
    $cleanupErrors.Add("$devDir removal failed: $($_.Exception.Message)")
  }
}

try {
  if (Test-Path -LiteralPath $devDir) { throw "$devDir remains after cleanup" }
  if (Test-Path -LiteralPath $buildDir) { throw "$buildDir remains after cleanup" }
  $residual = git status --short --ignored -- .next-dev .next-build
  if ($LASTEXITCODE -ne 0) { throw 'git status --ignored failed' }
  if ($residual) { throw "Generated build paths remain:`n$residual" }
}
catch {
  $cleanupErrors.Add($_.Exception.Message)
}

if ($cleanupErrors.Count -gt 0) {
  $message = "Cleanup verification failed:`n$($cleanupErrors -join "`n")"
  if ($primaryError) {
    $message += "`nPrimary error: $($primaryError.Exception.Message)"
  }
  throw $message
}
if ($primaryError) { throw $primaryError }
```

Static checks restore `NEXT_DIST_DIR`, force-remove only the asserted
`.next-dev` directory, and use `git status --short --ignored` because generated
Next directories are gitignored.

**Step 4: Verify the Task 9–Task 10 release gate**

- Confirm `/crm/customers/new` returns 200 for built-in sales roles and a
  custom role with both `crm.read` and `crm.write`; the entry from
  `/crm/leads` must navigate to that route and must not 404.
- 精确验证 write-only 双层边界：直接进入页面时由 page guard 转换为
  `forbidden()`；通过完整路由进入时由父 CRM layout 先转换为 `forbidden()`。
  read-only 角色通过完整路由时由 page guard 转换为 `forbidden()`。这些
  authenticated denial 均须返回 HTTP 403。write-only 完整路由必须由
  `src/app/(app)/forbidden.tsx` 渲染并包含
  `data-forbidden-boundary="route-group"`；read-only 页面拒绝必须由
  `src/app/(app)/crm/forbidden.tsx` 渲染并包含
  `data-forbidden-boundary="crm-segment"`。两种情况均不得渲染客户页面壳或
  创建表单，也不得返回 500。route-group 403 不得包含“返回销售机会”，只能
  提供指向 `/` 的“返回工作台”，点击后不得再次进入 403 循环；CRM segment
  可保留“返回销售机会”和“返回首页”。
- 未登录直接访问必须保留 `requireSession` 的 `/login` redirect，不得被误转为
  CRM 403；验证 transport/session 的 redirect 错误原样传播。
- Confirm a read+write user without `enterprise.read` can still use the
  personal path while enterprise is unavailable.
- Require the routed tests to exercise the real `requireCrmSession` matrix and
  parent `CrmLayout`; mocking the CRM permission gate itself does not satisfy
  this release gate. Direct page-guard behavior and complete-route behavior
  must agree.
- Require a successful production build containing `/crm/customers/new` and
  both forbidden boundary modules, plus the Task 16 real HTTP matrix. A passing
  shallow/mock test cannot substitute for the layout-boundary HTTP evidence.
- Require the Task 16 GEO browser/HTTP evidence for 200 sales access,
  authenticated 403 CRM forbidden boundaries at the two expected layers, and
  unauthenticated `/login` redirects.
- Do not approve release if the route is missing, the entry 404s, the task
  tests mock away the gate dependency, or any read/write/enterprise permission
  branch fails.

**Step 5: Run production build**

```powershell
$workspace = (Resolve-Path -LiteralPath '.').Path
$devDir = Join-Path $workspace '.next-dev'
$buildDir = Join-Path $workspace '.next-build'

function Assert-WorkspaceGeneratedDir {
  param([string]$Path, [string]$ExpectedLeaf)
  $fullPath = [IO.Path]::GetFullPath($Path)
  if (
    [IO.Path]::GetDirectoryName($fullPath) -ne $workspace -or
    [IO.Path]::GetFileName($fullPath) -ne $ExpectedLeaf
  ) {
    throw "Unsafe generated directory: $fullPath"
  }
  if (Test-Path -LiteralPath $fullPath) {
    $item = Get-Item -LiteralPath $fullPath -Force
    if (
      ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or
      -not [string]::IsNullOrEmpty($item.LinkType)
    ) {
      throw "Refusing to use reparse-point generated directory: $fullPath"
    }
    $resolved = (Resolve-Path -LiteralPath $fullPath).Path
    if (
      [IO.Path]::GetDirectoryName($resolved) -ne $workspace -or
      [IO.Path]::GetFileName($resolved) -ne $ExpectedLeaf
    ) {
      throw "Resolved generated directory escaped workspace: $resolved"
    }
    $nestedReparsePoints = @(
      Get-ChildItem -LiteralPath $fullPath -Recurse -Force -Attributes ReparsePoint -ErrorAction Stop
    )
    if ($nestedReparsePoints.Count -gt 0) {
      throw "Refusing to delete directory containing reparse points: $fullPath"
    }
  }
  return $fullPath
}

function Capture-ProcessEnv {
  param([string]$Name)
  $Existed = Test-Path -LiteralPath "Env:$Name"
  $Value = if ($Existed) {
    [Environment]::GetEnvironmentVariable($Name, 'Process')
  } else {
    $null
  }
  [pscustomobject]@{ Existed = $Existed; Value = $Value }
}

function Restore-ProcessEnv {
  param(
    [string]$Name,
    $Captured
  )

  if ($Captured.Existed) {
    $Value = [string]$Captured.Value
    [Environment]::SetEnvironmentVariable($Name, $Value, 'Process')
    if (-not (Test-Path -LiteralPath "Env:$Name")) {
      throw "Environment variable restore mismatch: $Name"
    }
    $current = [Environment]::GetEnvironmentVariable($Name, 'Process')
    if ($current -cne $Value) {
      throw "Environment variable restore mismatch: $Name"
    }
  } else {
    if (Test-Path -LiteralPath "Env:$Name") {
      Remove-Item -LiteralPath "Env:$Name" -ErrorAction Stop
    }
    if (Test-Path -LiteralPath "Env:$Name") {
      throw "Environment variable restore mismatch: $Name"
    }
  }
}

$devDir = Assert-WorkspaceGeneratedDir $devDir '.next-dev'
$buildDir = Assert-WorkspaceGeneratedDir $buildDir '.next-build'

$tracked = git ls-files -- .next-dev .next-build
if ($LASTEXITCODE -ne 0) { throw 'git ls-files failed' }
if ($tracked) { throw "Refusing to use tracked build paths: $tracked" }

$storageKeyCaptured = Capture-ProcessEnv 'STORAGE_ENCRYPTION_KEY'
$telemetryCaptured = Capture-ProcessEnv 'NEXT_TELEMETRY_DISABLED'
$distDirCaptured = Capture-ProcessEnv 'NEXT_DIST_DIR'
$primaryError = $null
$cleanupErrors = [System.Collections.Generic.List[string]]::new()

try {
  $env:STORAGE_ENCRYPTION_KEY = [Convert]::ToBase64String(
    [Security.Cryptography.RandomNumberGenerator]::GetBytes(32)
  )
  $env:NEXT_TELEMETRY_DISABLED = '1'
  $env:NEXT_DIST_DIR = '.next-build'

  npx.cmd next build --webpack
  if ($LASTEXITCODE -ne 0) {
    throw "next build failed with exit code $LASTEXITCODE"
  }
}
catch {
  $primaryError = $_
}
finally {
  try {
    Restore-ProcessEnv 'STORAGE_ENCRYPTION_KEY' $storageKeyCaptured
  }
  catch {
    $cleanupErrors.Add("STORAGE_ENCRYPTION_KEY restore failed: $($_.Exception.Message)")
  }
  try {
    Restore-ProcessEnv 'NEXT_TELEMETRY_DISABLED' $telemetryCaptured
  }
  catch {
    $cleanupErrors.Add("NEXT_TELEMETRY_DISABLED restore failed: $($_.Exception.Message)")
  }
  try {
    Restore-ProcessEnv 'NEXT_DIST_DIR' $distDirCaptured
  }
  catch {
    $cleanupErrors.Add("NEXT_DIST_DIR restore failed: $($_.Exception.Message)")
  }
  try {
    $buildDir = Assert-WorkspaceGeneratedDir $buildDir '.next-build'
    if (Test-Path -LiteralPath $buildDir) {
      Remove-Item -LiteralPath $buildDir -Recurse -Force -ErrorAction Stop
    }
  }
  catch {
    $cleanupErrors.Add("$buildDir removal failed: $($_.Exception.Message)")
  }
}

try {
  if (Test-Path -LiteralPath $devDir) { throw "$devDir remains after cleanup" }
  if (Test-Path -LiteralPath $buildDir) { throw "$buildDir remains after cleanup" }
  $residual = git status --short --ignored -- .next-dev .next-build
  if ($LASTEXITCODE -ne 0) { throw 'git status --ignored failed' }
  if ($residual) { throw "Generated build paths remain:`n$residual" }
}
catch {
  $cleanupErrors.Add($_.Exception.Message)
}

if ($cleanupErrors.Count -gt 0) {
  $message = "Cleanup verification failed:`n$($cleanupErrors -join "`n")"
  if ($primaryError) {
    $message += "`nPrimary error: $($primaryError.Exception.Message)"
  }
  throw $message
}
if ($primaryError) { throw $primaryError }
```

The random build key exists only in the build process. It must never be printed,
persisted to a file, reused for runtime data encryption, or treated as a
deployment secret. The `finally` block restores all three environment variables
and removes only the asserted workspace-local `.next-build` directory. Both
generated directories are gitignored, so the residual assertion uses
`git status --short --ignored`.

**Step 6: Report**

Report:

- files changed
- test counts
- HTTP status matrix: allowed 200, authenticated 403, unauthenticated redirect
- build result
- confirmation that `.next-dev` and `.next-build` are absent from Git index/status
- browser verification result
- known limitations
- Known limitation: individual duplicate-search throttling is an in-process
  fixed-window guard keyed by user and action. It caps one application process
  but is not a global hard limit across multiple instances or workers.
- Scale gate: before multi-instance/high-volume rollout, add normalized search
  keys or expression indexes and an infrastructure-level limiter; validate the
  threshold and 3-second transaction-local `statement_timeout` under
  production-representative client volume.
- Known limitation: existing soft-deleted Clients may still retain open Leads;
  customer-deletion cleanup/enforcement is a separate follow-up outside this release.
- deployment status

Do not deploy without a new explicit user instruction containing “部署”.

### Task17 Execution Evidence (2026-12-05)

- Verification baseline:
  `feature/client-crm-mobile-pool` at
  `d686450b1ebf39085a0e30dfbe6fe2c7dff08a47`.
- Docs-only Task17 baseline:
  `495e478bb9b76f73573a410fa809fbadbd02c114`; the release-control revision is
  the later docs/config/log commit whose immutable SHA is reported after commit.
- Planned related suite: 24 files and 377 tests passed with default file
  parallelism; no test or subprocess timeout occurred.
- Windows cleanup gate rerun: 3 files and 10 tests passed. Absent, empty, and
  nonempty environment restoration plus nested junction refusal all passed.
- Task10 routed permission gate rerun: 8 files and 31 tests passed against the
  real `CrmLayout` and page guard, including write-only parent rejection,
  write-only direct page rejection, and read-only page rejection.
- Real PostgreSQL runner: UTC `2026-12-05T03:26:52.718Z`, PostgreSQL `18.1`,
  random schema `crm_counter_test_64519dc0e5ff9d55`, all 11 migrations applied,
  `1 passed` file, `20 passed` tests, zero skipped. The runner reported
  `CRM_COUNTER_SCHEMA_REMOVED`, `CRM_COUNTER_SCHEMA_PATTERN_REMAINING=0`,
  `CRM_PUBLIC_BUSINESS_TABLES_UNCHANGED=true`, and
  `CRM_TEST_ENV_RESTORED=true`, with exit code 0. Sanitized raw evidence is
  `docs/verification/assets/task17-postgres-evidence.log`.
- Static checks: Next `typegen`, `tsc --noEmit`, and ESLint passed using the
  asserted `.next-dev` cleanup path.
- Docker build context: `.dockerignore` excludes `.tmp/`, `.next/`,
  `.next-dev/`, `.next-build/`, `.next-*/`, `tsconfig.tsbuildinfo`, and nested
  logs while retaining source paths. The existing
  `enterprise-import.test.ts` build-context gate passed.
- Release runbook: all seven deploy shell blocks start with
  `set -euo pipefail`; migration and verification share one fail-fast block;
  image pull/load authorization, exact tag/digest/container image ID recording,
  exact pre-deploy rollback reference verification, post-start image ID
  assertions, and `curl --fail` health checks are locked by the Task17 static
  test. No `docker compose ... ps` follows the health checks to mask a failure.
- Production build: `npx.cmd next build --webpack` passed with a random,
  never-printed 32-byte temporary `STORAGE_ENCRYPTION_KEY` and isolated
  `.next-build`. The route table included `├ ƒ /crm/customers/new`; app path
  evidence was `/(app)/crm/customers/new/page`. Production static chunks
  included `app/(app)/forbidden-*.js` and `app/(app)/crm/forbidden-*.js`.
  The build output contained both `route-group` and `crm-segment` markers.
  `.next-dev` and `.next-build` were removed after capturing this text.
- Task16 committed HTTP evidence: four allowed identities returned 200 with
  create shells, write-only returned 403 at `route-group`, read-only returned
  403 at `crm-segment`, and anonymous navigation returned 307 to
  `/login?callbackUrl=%2Fcrm%2Fcustomers%2Fnew`.
- CI workflow: YAML parsed successfully; the full Vitest exclusion command
  precedes the dedicated PostgreSQL runner; build follows both; job timeout is
  30 minutes. `enterprise-ci-workflow.test.ts` passed 4/4 locally. This command
  is stricter than the 24-file related suite. Remote CI has not run because the
  branch was not pushed; an authorized push/PR with a green final-commit
  workflow remains a mandatory pre-deployment gate.
- Release handoff:
  `docs/verification/2026-12-04-sales-customer-release-handoff.md`.

