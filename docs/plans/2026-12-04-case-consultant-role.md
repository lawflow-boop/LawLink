# 谈案助理岗位与业绩归属 Implementation Plan

> **For implementer:** TDD throughout. Write the failing test first, run it, then implement minimally.

**Goal:** Add a built-in case consultant role, two intake attribution fields, and secure sales-to-intake attribution without granting case-body access.

**Architecture:** Add `CASE_CONSULTANT` to the user role model and explicit permission matrix. Store `intakeAdvisorId` and `caseConsultantId` on `Intake`; preserve them through conversion via the existing `Matter.intake` relation. Keep the new roles outside `MatterMember`.

**Tech Stack:** Prisma/PostgreSQL, Next.js Server Actions, Zod, React Hook Form, Vitest.

---

### Task 1: Add role and intake attribution schema

**Files:**
- Modify: `prisma/schema.prisma`
- Create: `prisma/migrations/20261204170000_case_consultant/migration.sql`
- Test: `src/tests/lib/role-schema.test.ts`

Add `CASE_CONSULTANT` to `UserRole`; add nullable `intakeAdvisorId` and `caseConsultantId` to `Intake`, relations to `User`, and indexes.

Run:

```powershell
npx vitest run src/tests/lib/role-schema.test.ts
npx prisma validate
```

Commit: `feat: add case consultant role schema`

### Task 2: Add permission matrix and fail-closed behavior

**Files:**
- Modify: `src/lib/roles/catalog.ts`
- Modify: `src/lib/roles/service.ts`
- Modify: `src/lib/auth/session.ts`
- Modify: `src/server/users/actions.ts`
- Test: `src/tests/lib/case-consultant-permissions.test.ts`

Add `CASE_CONSULTANT_GRANTS` as CLIENT_ADVISOR grants plus client/intake/document/finance read-write scopes needed for intake. Add built-in presentation and user-role schema support. Ensure unsupported permissions fail closed.

Run:

```powershell
npx vitest run src/tests/lib/case-consultant-permissions.test.ts
npx vitest run src/tests/server/client-advisor-session.test.ts
```

Commit: `feat: define case consultant permissions`

### Task 3: Scope visibility and preserve case privacy

**Files:**
- Modify: `src/lib/permissions/index.ts`
- Modify: `src/lib/approvals/service.ts`
- Modify: `src/lib/roles/report-scope.ts`
- Test: `src/tests/lib/case-consultant-visibility.test.ts`
- Test: `src/tests/server/case-consultant-case-denied.test.ts`

Grant intake and related-client visibility. Return no matters, matter finance, case documents, or approval access. Test fail-closed behavior.

Run:

```powershell
npx vitest run src/tests/lib/case-consultant-visibility.test.ts src/tests/server/case-consultant-case-denied.test.ts
```

Commit: `feat: isolate case consultant data access`

### Task 4: Add intake fields and validation

**Files:**
- Modify: `src/server/intakes/schemas.ts`
- Modify: `src/server/intakes/actions.ts`
- Test: `src/tests/server/case-consultant-intake.test.ts`

Add optional CUID fields. Validate users are active and have the correct role:
- advisor: `CLIENT_ADVISOR` or `CASE_CONSULTANT`
- consultant: `CASE_CONSULTANT`

Allow same user for both fields. Persist on create/update/resubmit.

Run:

```powershell
npx vitest run src/tests/server/case-consultant-intake.test.ts
```

Commit: `feat: assign intake advisor and case consultant`

### Task 5: Add intake UI selectors

**Files:**
- Modify: `src/app/(app)/intakes/_components/intake-wizard.tsx`
- Modify: `src/app/(app)/matters/_components/matters-view-v4.tsx`
- Test: `src/tests/app/case-consultant-intake-form.test.tsx`

Add two optional selectors below the lawyer/assistant row. Filter advisor choices to CLIENT_ADVISOR/CASE_CONSULTANT and consultant choices to CASE_CONSULTANT. Both allow the same person.

Run:

```powershell
npx vitest run src/tests/app/case-consultant-intake-form.test.tsx
```

Commit: `feat: add intake attribution selectors`

### Task 6: Show attribution in details and approval

**Files:**
- Modify: `src/app/(app)/intakes/[id]/page.tsx`
- Modify: `src/server/approval-permissions/intake-detail.ts`
- Modify: `src/app/(app)/approvals/intake-approval-content.tsx`
- Modify: `src/server/intakes/revision-history.ts`
- Test: `src/tests/server/case-consultant-intake-detail.test.ts`

Render both names in intake detail, approval detail, revision history, and confirmation summary. For a converted matter, read through `Matter.intake`.

Run:

```powershell
npx vitest run src/tests/server/case-consultant-intake-detail.test.ts
```

Commit: `feat: show intake performance attribution`

### Task 7: Full regression

Run:

```powershell
npx vitest run src/tests/lib/crm-permissions.test.ts src/tests/lib/custom-roles.test.ts src/tests/server/users-actions.test.ts src/tests/server/intake-schema.test.ts src/tests/server/intake-convert.test.ts src/tests/app/users-view.test.tsx
$env:NEXT_DIST_DIR = '.next-dev'; npx next typegen; npx tsc --noEmit
npm run lint
npm run build
```

Do not deploy without explicit user instruction.

