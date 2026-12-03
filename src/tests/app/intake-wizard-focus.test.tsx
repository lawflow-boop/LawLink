import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const { push, refresh } = vi.hoisted(() => ({
  push: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, refresh }),
}));
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { id: "test-user" } } }),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
vi.mock("@/server/intakes/actions", () => ({
  createIntake: vi.fn(),
  resubmitIntake: vi.fn(),
}));
vi.mock("@/server/intakes/revision-actions", () => ({
  saveIntakeRevision: vi.fn(),
}));
vi.mock("@/server/documents/actions", () => ({
  uploadDocument: vi.fn(),
}));
vi.mock("@/server/ai/parse-pleading", () => ({
  parsePleading: vi.fn(),
}));
vi.mock("@/server/ai/recommend-cause", () => ({
  recommendCause: vi.fn(),
}));
vi.mock("@/server/yuandian/enterprise", () => ({
  searchEnterpriseCandidates: vi.fn(async () => ({ configured: false, items: [] })),
  getEnterpriseDetail: vi.fn(async () => ({ configured: false, info: null })),
}));
vi.mock("@/server/conflicts/actions", () => ({
  runCheckAndSave: vi.fn(),
}));
vi.mock("@/server/clients/dedup", () => ({
  checkClientDuplicate: vi.fn(async () => null),
}));

import { IntakeWizard } from "@/app/(app)/intakes/_components/intake-wizard";

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("新建收案身份证输入", () => {
  it("父级收案表单重渲染后仍保持输入焦点", async () => {
    render(
      <IntakeWizard
        open
        onOpenChange={() => undefined}
        clientOptions={[]}
        colleagues={[]}
      />,
    );

    const inputs = await screen.findAllByPlaceholderText("18 位，仅数字或末位 X");
    const input = inputs[0];
    input.focus();

    for (const value of ["1", "13", "131"]) {
      fireEvent.change(input, { target: { value } });
      expect(input).toHaveFocus();
      expect(input).toHaveValue(value);
    }

    await waitFor(() => expect(screen.getByText(/当前 3 位/)).toBeInTheDocument());
  });
});
