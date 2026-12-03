import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActionError } from "@/lib/action-error";
import type { EnterpriseImportBatchSummary } from "@/server/enterprise/actions";
import type { PublicEnterpriseImportSummary } from "@/server/enterprise/import-public";

const mocks = vi.hoisted(() => ({
  apply: vi.fn(),
  getSession: vi.fn(),
  list: vi.fn(),
  poll: vi.fn(),
  preview: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  usePathname: () => "/admin/enterprise-import",
  useRouter: () => ({ refresh: mocks.refresh }),
}));
vi.mock("next-auth/react", () => ({
  signOut: vi.fn(),
}));
vi.mock("@/lib/auth/session", () => ({
  getSession: mocks.getSession,
}));
vi.mock("@/server/enterprise/import-actions", () => ({
  applyEnterpriseImportAction: mocks.apply,
  pollEnterpriseImportBatchAction: mocks.poll,
  previewEnterpriseImportAction: mocks.preview,
}));
vi.mock("@/server/enterprise/actions", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/server/enterprise/actions")>();
  return {
    ...actual,
    listEnterpriseImportBatches: mocks.list,
  };
});

import EnterpriseImportPage from "@/app/(admin)/admin/enterprise-import/page";
import AdminHomePage from "@/app/(admin)/admin/page";
import {
  EnterpriseImportView,
} from "@/app/(admin)/admin/enterprise-import/_components/enterprise-import-view";
import {
  normalizeEnterpriseImportFile,
  validateEnterpriseImportFile,
} from "@/app/(admin)/admin/enterprise-import/_components/import-file-validation";
import {
  MAX_ENTERPRISE_IMPORT_BYTES,
} from "@/lib/enterprise/import-policy";
import {
  adminNavigation,
  adminWorkspaceHomeHref,
  adminWorkspaceModeLabel,
  canSeeAdminNavItem,
} from "@/components/layout/admin-shell";

const NOW = new Date("2026-12-03T08:00:00.000Z");
const XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, reject, resolve };
}

function file(
  name = "爱企查企业导出.xlsx",
  bytes = ZIP_MAGIC,
  options: { size?: number; type?: string } = {},
) {
  const selected = new File([new Uint8Array(bytes)], name, {
    type: options.type ?? XLSX_MIME,
  });
  Object.defineProperty(selected, "slice", {
    configurable: true,
    value: () => ({
      arrayBuffer: async () => Uint8Array.from(bytes).buffer,
    }),
  });
  if (options.size !== undefined) {
    Object.defineProperty(selected, "size", {
      configurable: true,
      value: options.size,
    });
  }
  return selected;
}

function previewSummary(
  overrides: Partial<PublicEnterpriseImportSummary> = {},
): PublicEnterpriseImportSummary {
  const issues = Array.from({ length: 25 }, (_, index) => ({
    row: index + 2,
    column: 5,
    header: "企业名称",
    reason: "PHONE_INVALID",
    rawCell: "SECRET_RAW_CELL",
    enterpriseName: "SECRET_ENTERPRISE",
    phone: "13800000000",
    uscc: "91440300MA5T000001",
    email: "secret@example.test",
  }));
  return {
    batchId: "batch-preview-1",
    status: "PREVIEW",
    fileName: "爱企查企业导出.xlsx",
    fileSha256: "SECRET_FILE_SHA",
    totalRows: 120,
    insertedRows: 78,
    updatedRows: 21,
    skippedRows: 15,
    failedRows: 6,
    startedAt: null,
    completedAt: null,
    issues,
    issueCount: 25,
    conflicts: [
      {
        entity: "PHONE",
        reason: "CONTACT_CONFLICT",
        blindIndex: "SECRET_BLIND",
        last4: "0000",
        storedAs: "ENCRYPTED",
      },
    ],
    conflictCount: 3,
    infrastructureFailure: false,
    reused: false,
    ...overrides,
  } as unknown as PublicEnterpriseImportSummary;
}

function completedSummary(
  overrides: Partial<PublicEnterpriseImportSummary> = {},
): PublicEnterpriseImportSummary {
  return {
    ...previewSummary(),
    status: "COMPLETED",
    startedAt: NOW,
    completedAt: new Date("2026-12-03T08:05:00.000Z"),
    ...overrides,
  };
}

function historyItem(
  overrides: Partial<EnterpriseImportBatchSummary> = {},
): EnterpriseImportBatchSummary {
  return {
    id: "batch-history-1",
    fileName: "爱企查历史批次.xlsx",
    status: "COMPLETED",
    counts: {
      total: 80,
      inserted: 50,
      updated: 20,
      skipped: 8,
      failed: 2,
    },
    times: {
      startedAt: NOW,
      completedAt: new Date("2026-12-03T08:02:00.000Z"),
      createdAt: NOW,
      updatedAt: NOW,
    },
    errorSummary: {
      present: true,
      conflictCount: 2,
    },
    ...overrides,
  };
}

function historicalResponse() {
  return [
    {
      ...historyItem(),
      storagePath: "/secret/nas/storage/path",
      fileSha256: "SECRET_HISTORY_SHA",
      issues: [{ rawCell: "SECRET_HISTORY_RAW" }],
    } as EnterpriseImportBatchSummary,
  ];
}

async function chooseFile(selected: File) {
  const input = screen.getByLabelText("企业档案文件");
  await act(async () => {
    fireEvent.change(input, { target: { files: [selected] } });
    await Promise.resolve();
  });
}

async function showPreview(summary = previewSummary()) {
  mocks.preview.mockResolvedValueOnce(summary);
  render(<EnterpriseImportView initialHistory={[]} />);
  await chooseFile(file());
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "预检" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "预检" }));
  expect(
    await screen.findByRole("heading", { name: "预检结果" }),
  ).toBeVisible();
  return summary;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.list.mockResolvedValue([]);
  mocks.poll.mockResolvedValue(null);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("企业档案导入文件校验", () => {
  it("拒绝 xls/csv、伪装 xlsx 和超大文件，接受正确扩展、MIME 与 ZIP magic", async () => {
    render(<EnterpriseImportView initialHistory={[]} />);

    await chooseFile(file("错误.xls"));
    const invalidAlert = await screen.findByRole("alert");
    expect(invalidAlert).toHaveTextContent(
      /仅支持.*\.xlsx/,
    );
    await waitFor(() => expect(document.activeElement).toBe(invalidAlert));
    expect(screen.getByRole("button", { name: "预检" })).toBeDisabled();

    await chooseFile(file("错误.csv"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /仅支持.*\.xlsx/,
    );

    await chooseFile(file("伪装.xlsx", [0x4e, 0x4f, 0x54, 0x5a]));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "不是有效的 XLSX 工作簿",
    );

    await chooseFile(file("错误类型.xlsx", ZIP_MAGIC, {
      type: "application/pdf",
    }));
    expect(await screen.findByRole("alert")).toHaveTextContent("文件类型");

    await expect(validateEnterpriseImportFile({
      name: "刚好20MB.xlsx",
      size: MAX_ENTERPRISE_IMPORT_BYTES,
      type: XLSX_MIME,
      slice: () => ({
        arrayBuffer: async () => Uint8Array.from(ZIP_MAGIC).buffer,
      }),
    } as File)).resolves.toBeNull();
    await expect(validateEnterpriseImportFile({
      name: "超过20MB.xlsx",
      size: MAX_ENTERPRISE_IMPORT_BYTES + 1,
      type: XLSX_MIME,
      slice: () => ({
        arrayBuffer: async () => Uint8Array.from(ZIP_MAGIC).buffer,
      }),
    } as File)).resolves.toContain("20 MB");
    expect(mocks.preview).not.toHaveBeenCalled();

    await chooseFile(file("官方导出.XLSX"));
    const uploader = screen.getByRole("region", { name: "上传企业档案" });
    expect(
      within(uploader).getAllByText("官方导出.XLSX").length,
    ).toBeGreaterThan(0);
    expect(screen.getByText("4 B")).toBeVisible();
    expect(screen.getByText(/文件上限 20 MB/)).toBeVisible();
    expect(screen.getByRole("button", { name: "预检" })).toBeEnabled();
  });

  it("空或 octet-stream MIME 通过 magic 校验后重建为标准 XLSX MIME", async () => {
    const summary = previewSummary();
    mocks.preview.mockResolvedValueOnce(summary);
    render(<EnterpriseImportView initialHistory={[]} />);
    const octetStream = normalizeEnterpriseImportFile(
      file("无类型.xlsx", ZIP_MAGIC, { type: "application/octet-stream" }),
    );
    const emptyType = normalizeEnterpriseImportFile(
      file("空类型.xlsx", ZIP_MAGIC, { type: "" }),
    );
    expect(octetStream.type).toBe(XLSX_MIME);
    expect(emptyType.type).toBe(XLSX_MIME);
    await expect(
      validateEnterpriseImportFile(octetStream),
    ).resolves.toBeNull();

    await chooseFile(octetStream);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "预检" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "预检" }));
    await screen.findByRole("heading", { name: "预检结果" });

    const formData = mocks.preview.mock.calls[0]?.[0] as FormData;
    const submitted = formData.get("file") as File;
    expect(submitted.type).toBe(XLSX_MIME);
    expect(submitted.name).toBe("无类型.xlsx");
  });
});

describe("企业档案导入预检与确认", () => {
  it("预检显示 loading，失败后聚焦可读错误并恢复按钮", async () => {
    const pending = deferred<PublicEnterpriseImportSummary>();
    mocks.preview.mockReturnValueOnce(pending.promise);
    render(<EnterpriseImportView initialHistory={[]} />);
    await chooseFile(file());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "预检" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "预检" }));
    expect(screen.getByRole("button", { name: "预检中" })).toBeDisabled();

    await act(async () => {
      pending.reject(new ActionError("预检失败的安全提示"));
    });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("预检失败的安全提示");
    await waitFor(() => expect(document.activeElement).toBe(alert));
    expect(screen.getByRole("button", { name: "预检" })).toBeEnabled();
  });

  it("预检显示预计计数和前20条安全问题，不显示 PII/原值/hash", async () => {
    await showPreview();

    const preview = screen.getByRole("region", { name: "预检结果" });
    expect(within(preview).getByText("120")).toBeVisible();
    expect(within(preview).getByText("预计新增").parentElement).toHaveTextContent(
      "78",
    );
    expect(within(preview).getByText("预计更新").parentElement).toHaveTextContent(
      "21",
    );
    expect(within(preview).getByText("跳过").parentElement).toHaveTextContent(
      "15",
    );
    expect(within(preview).getByText("失败").parentElement).toHaveTextContent(
      "6",
    );

    const issueRegion = within(preview).getByRole("region", {
      name: "预检问题",
    });
    expect(within(issueRegion).getAllByRole("row")).toHaveLength(21);
    expect(within(issueRegion).getByText("还有 5 条问题未显示")).toBeVisible();
    expect(document.body.textContent).not.toContain("SECRET_ENTERPRISE");
    expect(document.body.textContent).not.toContain("13800000000");
    expect(document.body.textContent).not.toContain("91440300MA5T000001");
    expect(document.body.textContent).not.toContain("secret@example.test");
    expect(document.body.textContent).not.toContain("SECRET_RAW_CELL");
    expect(document.body.textContent).not.toContain("SECRET_FILE_SHA");
    expect(document.body.textContent).not.toContain("SECRET_BLIND");
    expect(document.activeElement).toBe(
      within(preview).getByRole("heading", { name: "预检结果" }),
    );
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it("确认导入位于预览区之后，必须勾选核对项，取消和 Escape 可关闭", async () => {
    await showPreview();
    const uploader = screen.getByRole("region", { name: "上传企业档案" });
    expect(
      within(uploader).queryByRole("button", { name: /确认导入/ }),
    ).not.toBeInTheDocument();
    expect(mocks.apply).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "确认导入" }));
    const dialogTitle = await screen.findByRole("heading", {
      name: "确认导入企业档案",
    });
    expect(dialogTitle).toBeVisible();
    await waitFor(() => expect(document.activeElement).toBe(dialogTitle));
    const confirmBatch = screen.getByRole("button", {
      name: "确认导入批次",
    });
    expect(confirmBatch).toBeDisabled();
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("爱企查企业导出.xlsx")).toBeVisible();
    expect(within(dialog).getByText(/预计 120 行/)).toBeVisible();
    expect(within(dialog).getByText(/失败 6 行/)).toBeVisible();

    fireEvent.click(screen.getByLabelText("我已核对预检结果"));
    expect(confirmBatch).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("heading", { name: "确认导入企业档案" }),
      ).not.toBeInTheDocument(),
    );

    fireEvent.click(screen.getByRole("button", { name: "确认导入" }));
    await screen.findByRole("heading", { name: "确认导入企业档案" });
    fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
    await waitFor(() =>
      expect(
        screen.queryByRole("heading", { name: "确认导入企业档案" }),
      ).not.toBeInTheDocument(),
    );
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it("应用后显示不可关闭进度与轮询状态，阻止重复提交并显示最终结果", async () => {
    const pending = deferred<PublicEnterpriseImportSummary>();
    const final = completedSummary();
    mocks.apply.mockReturnValueOnce(pending.promise);
    mocks.poll.mockResolvedValue({
      ...previewSummary(),
      status: "RUNNING",
      insertedRows: 10,
      updatedRows: 2,
      skippedRows: 0,
      failedRows: 0,
    });
    await showPreview();
    fireEvent.click(screen.getByRole("button", { name: "确认导入" }));
    await screen.findByRole("heading", { name: "确认导入企业档案" });
    fireEvent.click(screen.getByLabelText("我已核对预检结果"));
    const confirm = screen.getByRole("button", { name: "确认导入批次" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);

    expect(mocks.apply).toHaveBeenCalledOnce();
    expect(mocks.apply).toHaveBeenCalledWith({ batchId: "batch-preview-1" });
    const progress = await screen.findByRole("region", { name: "导入进度" });
    expect(progress).toHaveAttribute("aria-busy", "true");
    expect(progress).toHaveAttribute("aria-live", "polite");
    expect(progress).toHaveTextContent("正在导入");
    expect(progress).toHaveTextContent(/RUNNING|导入中/);
    expect(screen.getByLabelText("企业档案文件")).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: "关闭" }),
    ).not.toBeInTheDocument();

    await act(async () => pending.resolve(final));
    const result = await screen.findByRole("region", { name: "导入结果" });
    expect(result).toHaveTextContent("已完成");
    expect(result).toHaveTextContent("78");
    expect(result).toHaveTextContent("21");
    expect(result).toHaveTextContent("15");
    expect(result).toHaveTextContent("6");
    expect(result).toHaveTextContent("25");
    expect(result).toHaveTextContent("3");
    expect(mocks.refresh).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(
      within(result).getByRole("heading", { name: "导入结果" }),
    );
  });

  it("轮询终态可接管仍挂起的 apply Promise，并阻止旧结果覆盖", async () => {
    const pending = deferred<PublicEnterpriseImportSummary>();
    const final = completedSummary();
    mocks.apply.mockReturnValueOnce(pending.promise);
    mocks.poll.mockResolvedValueOnce(final);
    await showPreview();
    fireEvent.click(screen.getByRole("button", { name: "确认导入" }));
    await screen.findByRole("heading", { name: "确认导入企业档案" });
    fireEvent.click(screen.getByLabelText("我已核对预检结果"));
    fireEvent.click(screen.getByRole("button", { name: "确认导入批次" }));

    const result = await screen.findByRole("region", { name: "导入结果" });
    expect(result).toHaveTextContent("已完成");
    expect(screen.queryByRole("region", { name: "导入进度" }))
      .not.toBeInTheDocument();
    expect(mocks.refresh).toHaveBeenCalledTimes(2);

    await act(async () => {
      pending.reject(new Error("late apply failure"));
    });
    expect(screen.getByRole("region", { name: "导入结果" }))
      .toHaveTextContent("已完成");
    expect(
      screen.queryByRole("heading", { name: "导入未完成" }),
    ).not.toBeInTheDocument();
  });

  it("轮询到 FAILED 立即停止进度并允许再次确认重试", async () => {
    const pending = deferred<PublicEnterpriseImportSummary>();
    const failed = {
      ...previewSummary(),
      status: "FAILED" as const,
      completedAt: new Date("2026-12-03T08:03:00.000Z"),
    };
    mocks.apply.mockReturnValueOnce(pending.promise);
    mocks.poll.mockResolvedValueOnce(failed);
    await showPreview();
    fireEvent.click(screen.getByRole("button", { name: "确认导入" }));
    await screen.findByRole("heading", { name: "确认导入企业档案" });
    fireEvent.click(screen.getByLabelText("我已核对预检结果"));
    fireEvent.click(screen.getByRole("button", { name: "确认导入批次" }));

    const result = await screen.findByRole("region", { name: "导入结果" });
    expect(result).toHaveTextContent("导入失败");
    expect(screen.queryByRole("region", { name: "导入进度" }))
      .not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "确认导入" })).toBeEnabled();
    await act(async () => pending.reject(new Error("late failure")));
  });

  it("apply reject 时先按 batchId 回查终态，不再显示错误", async () => {
    const final = completedSummary();
    const applyFailure = deferred<PublicEnterpriseImportSummary>();
    mocks.apply.mockReturnValueOnce(applyFailure.promise);
    mocks.poll
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(final);
    await showPreview();
    fireEvent.click(screen.getByRole("button", { name: "确认导入" }));
    await screen.findByRole("heading", { name: "确认导入企业档案" });
    fireEvent.click(screen.getByLabelText("我已核对预检结果"));
    fireEvent.click(screen.getByRole("button", { name: "确认导入批次" }));
    await waitFor(() => expect(mocks.poll).toHaveBeenCalledOnce());
    await act(async () => {
      applyFailure.reject(new Error("apply transport failed"));
    });

    const result = await screen.findByRole("region", { name: "导入结果" });
    expect(result).toHaveTextContent("已完成");
    expect(
      screen.queryByRole("heading", { name: "导入未完成" }),
    ).not.toBeInTheDocument();
    expect(mocks.poll).toHaveBeenLastCalledWith({
      batchId: "batch-preview-1",
    });
  });

  it.each(["COMPLETED", "FAILED"] as const)(
    "apply reject 后回查 RUNNING，保持进度并轮询到 %s",
    async (terminalStatus) => {
      const running = previewSummary({ status: "RUNNING" });
      const terminal =
        terminalStatus === "COMPLETED"
          ? completedSummary()
          : {
              ...previewSummary(),
              status: "FAILED" as const,
              completedAt: new Date("2026-12-03T08:03:00.000Z"),
            };
      mocks.apply.mockRejectedValueOnce(
        new ActionError("导入连接中断"),
      );
      mocks.poll.mockResolvedValue(running);
      await showPreview();
      fireEvent.click(screen.getByRole("button", { name: "确认导入" }));
      await screen.findByRole("heading", { name: "确认导入企业档案" });
      fireEvent.click(screen.getByLabelText("我已核对预检结果"));
      fireEvent.click(
        screen.getByRole("button", { name: "确认导入批次" }),
      );

      expect(
        await screen.findByText(/连接中断，服务端仍在导入/),
      ).toBeVisible();
      const progress = screen.getByRole("region", {
        name: "导入进度",
      });
      expect(progress).toHaveAttribute("aria-busy", "true");
      expect(progress).toHaveTextContent("batch-preview-1");
      expect(screen.getByLabelText("企业档案文件")).toBeDisabled();
      const confirmAgain = screen.getByRole("button", {
        name: "确认导入",
      });
      expect(confirmAgain).toBeDisabled();
      fireEvent.click(confirmAgain);
      expect(mocks.apply).toHaveBeenCalledOnce();
      expect(
        screen.queryByRole("heading", { name: "导入未完成" }),
      ).not.toBeInTheDocument();

      mocks.poll.mockResolvedValue(terminal);
      const result = await screen.findByRole(
        "region",
        { name: "导入结果" },
        { timeout: 4_000 },
      );
      expect(result).toHaveTextContent(
        terminalStatus === "COMPLETED" ? "已完成" : "导入失败",
      );
      expect(
        screen.queryByRole("region", { name: "导入进度" }),
      ).not.toBeInTheDocument();
      expect(screen.queryByText(/连接中断，服务端仍在导入/))
        .not.toBeInTheDocument();
      if (terminalStatus === "FAILED") {
        expect(
          screen.getByRole("button", { name: "确认导入" }),
        ).toBeEnabled();
      } else {
        expect(
          screen.queryByRole("button", { name: "确认导入" }),
        ).not.toBeInTheDocument();
      }
    },
    10_000,
  );

  it.each(["preview", "null", "error"] as const)(
    "apply reject 且按 batchId 回查为 %s 时显示错误",
    async (mode) => {
      mocks.apply.mockRejectedValueOnce(new ActionError("导入服务暂不可用"));
      if (mode === "preview") {
        mocks.poll.mockResolvedValue(previewSummary({ status: "PREVIEW" }));
      } else if (mode === "null") {
        mocks.poll.mockResolvedValue(null);
      } else {
        mocks.poll.mockRejectedValue(new Error("poll unavailable"));
      }
      await showPreview();
      fireEvent.click(screen.getByRole("button", { name: "确认导入" }));
      await screen.findByRole("heading", { name: "确认导入企业档案" });
      fireEvent.click(screen.getByLabelText("我已核对预检结果"));
      fireEvent.click(screen.getByRole("button", { name: "确认导入批次" }));

      expect(
        await screen.findByRole("heading", { name: "导入未完成" }),
      ).toBeVisible();
      expect(
        within(screen.getByRole("region", { name: "导入失败" })).getByText(
          /batch-preview-1/,
        ),
      ).toBeVisible();
      expect(
        screen.queryByRole("region", { name: "导入进度" }),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "确认导入" }),
      ).toBeEnabled();
    },
  );

  it("失败保留批次 ID 和重试说明，可重新打开确认", async () => {
    mocks.apply.mockRejectedValueOnce(new ActionError("导入服务暂不可用"));
    await showPreview();
    fireEvent.click(screen.getByRole("button", { name: "确认导入" }));
    await screen.findByRole("heading", { name: "确认导入企业档案" });
    fireEvent.click(screen.getByLabelText("我已核对预检结果"));
    fireEvent.click(screen.getByRole("button", { name: "确认导入批次" }));

    expect(
      await screen.findByRole("heading", { name: "导入未完成" }),
    ).toBeVisible();
    const failure = screen.getByRole("region", { name: "导入失败" });
    expect(within(failure).getByText(/batch-preview-1/)).toBeVisible();
    expect(screen.getByText(/可再次确认导入重试/)).toBeVisible();
    expect(screen.getByRole("button", { name: "确认导入" })).toBeEnabled();
  });

  it.each([
    {
      status: "PREVIEW" as const,
      reused: true,
      enabled: true,
      message: /复用了已有待确认批次/,
    },
    {
      status: "FAILED" as const,
      reused: true,
      enabled: true,
      message: /复用了已有失败批次/,
    },
    {
      status: "RUNNING" as const,
      reused: false,
      enabled: false,
      message: /正在导入，不能重复应用/,
    },
    {
      status: "COMPLETED" as const,
      reused: false,
      enabled: false,
      message: /已完成，不能再次应用/,
    },
  ])("reused/状态应用矩阵：$status/$reused", async (state) => {
    await showPreview(previewSummary(state));
    const preview = screen.getByRole("region", { name: "预检结果" });
    expect(within(preview).getByText(state.message)).toBeVisible();
    const confirm = within(preview).queryByRole("button", {
      name: "确认导入",
    });
    if (state.enabled) {
      expect(confirm).toBeEnabled();
    } else {
      expect(confirm).not.toBeInTheDocument();
    }
  });

  it.each([
    ["RUNNING", "批次正在导入"],
    ["COMPLETED", "批次已完成"],
    ["FAILED", "批次导入失败"],
  ] as const)("%s 状态的 aria-live 不复用预检完成文案", async (status, message) => {
    await showPreview(previewSummary({ status }));
    const preview = screen.getByRole("region", { name: "预检结果" });
    expect(within(preview).getByRole("status")).toHaveTextContent(message);
    expect(within(preview).getByRole("status")).not.toHaveTextContent(
      "预检完成",
    );
  });
});

describe("企业档案导入历史", () => {
  it("桌面表格与移动卡片只显示安全元数据", async () => {
    render(
      <EnterpriseImportView initialHistory={historicalResponse()} />,
    );

    const history = screen.getByRole("region", { name: "导入历史" });
    expect(within(history).getAllByText("爱企查历史批次.xlsx").length)
      .toBeGreaterThanOrEqual(2);
    expect(within(history).getAllByText("已完成").length).toBeGreaterThanOrEqual(2);
    const desktop = within(history).getByRole("region", {
      name: "桌面导入历史",
    });
    expect(within(desktop).getByRole("table")).toBeVisible();
    expect(desktop).toHaveTextContent("50");
    expect(desktop).toHaveTextContent("冲突 2");
    const mobile = within(history).getByRole("region", {
      name: "移动导入历史",
    });
    expect(mobile.className).toContain("md:hidden");
    expect(document.body.textContent).not.toContain("/secret/nas/storage/path");
    expect(document.body.textContent).not.toContain("SECRET_HISTORY_SHA");
    expect(document.body.textContent).not.toContain("SECRET_HISTORY_RAW");
  });
});

describe("企业档案导入权限", () => {
  it("系统接入导航仅对 enterprise.import 可见", () => {
    const group = adminNavigation.find((entry) =>
      entry.items.some((item) => item.href === "/admin/enterprise-import"),
    );
    const item = group?.items.find(
      (entry) => entry.href === "/admin/enterprise-import",
    );
    expect(group?.label).toBe("系统接入");
    expect(item?.label).toBe("企业档案导入");

    expect(
      canSeeAdminNavItem(item!, {
        canImportEnterprise: true,
        canUseAdminWorkspace: false,
        isSystemAdmin: false,
      }),
    ).toBe(true);
    expect(
      canSeeAdminNavItem(item!, {
        canImportEnterprise: false,
        canUseAdminWorkspace: true,
        isSystemAdmin: true,
      }),
    ).toBe(false);
    expect(
      canSeeAdminNavItem(item!, {
        canImportEnterprise: false,
        canUseAdminWorkspace: true,
        isSystemAdmin: false,
      }),
    ).toBe(false);

    const overview = adminNavigation
      .flatMap((entry) => entry.items)
      .find((entry) => entry.href === "/admin");
    expect(
      canSeeAdminNavItem(overview!, {
        canImportEnterprise: true,
        canUseAdminWorkspace: false,
        isSystemAdmin: false,
      }),
    ).toBe(false);
    expect(
      canSeeAdminNavItem(overview!, {
        canImportEnterprise: false,
        canUseAdminWorkspace: true,
        isSystemAdmin: false,
      }),
    ).toBe(true);
    expect(adminWorkspaceHomeHref(false)).toBe(
      "/admin/enterprise-import",
    );
    expect(adminWorkspaceHomeHref(true)).toBe("/admin");
    expect(adminWorkspaceModeLabel(false)).toBe("数据导入模式");
    expect(adminWorkspaceModeLabel(true)).toBe("系统管理模式");
  });

  it("页面未登录 redirect 登录，lawyer/manager-only 无权限 redirect /admin", async () => {
    mocks.getSession.mockResolvedValueOnce(null);
    await expect(EnterpriseImportPage()).rejects.toThrow("REDIRECT:/login");

    for (const user of [
      { id: "u1", role: "LAWYER" },
      { id: "u2", role: "LAWYER", managerAuthorized: true },
    ]) {
      mocks.getSession.mockResolvedValueOnce({ user });
      await expect(EnterpriseImportPage()).rejects.toThrow("REDIRECT:/admin");
    }
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it("principal 与 custom import 用户可加载最近20批历史", async () => {
    for (const user of [
      { id: "u1", role: "PRINCIPAL_LAWYER" },
      {
        id: "u2",
        role: "CUSTOM",
        rolePermissions: [
          { permissionKey: "enterprise.import", scope: "ALL" },
        ],
      },
    ]) {
      mocks.getSession.mockResolvedValueOnce({ user });
      const page = await EnterpriseImportPage();
      expect(page).toBeTruthy();
      expect(mocks.list).toHaveBeenLastCalledWith({ take: 20 });
    }
  });

  it("仅企业导入权限用户访问 /admin 时转到企业导入页", async () => {
    mocks.getSession.mockResolvedValueOnce({
      user: {
        id: "u-import",
        role: "CUSTOM",
        rolePermissions: [
          { permissionKey: "enterprise.import", scope: "ALL" },
        ],
      },
    });
    await expect(AdminHomePage()).rejects.toThrow(
      "REDIRECT:/admin/enterprise-import",
    );
  });
});
