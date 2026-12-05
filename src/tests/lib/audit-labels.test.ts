/**
 * 审计标签完整性（第七轮体检）。
 *
 * auditActionLabel 按词拼装：action 的任何一个词未在 words 中登记，整条即降级为
 * 「其他操作（详见技术详情）」。补词是新增审计动作时最容易漏的一步，而漏掉的
 * 代价落在审计页可读性上——体检当时全仓 199 个 action 有 48 个命中降级，其中含
 * 证件号/电话明文查看、财务更正、二次验证变更等敏感操作。
 *
 * 本测试扫描全仓 action/targetType 字面量做元断言，防止同类回归。
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { auditActionLabel, auditTargetLabel } from "@/lib/audit-labels";

const sourceRoots = ["src/server", "src/app", "src/lib"].map((item) =>
  path.join(process.cwd(), item),
);

function sourceFiles(directory: string): string[] {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(fullPath);
    return /\.(?:ts|tsx)$/.test(entry.name) ? [fullPath] : [];
  });
}

function scan(pattern: RegExp): string[] {
  const values = sourceRoots.flatMap((root) =>
    sourceFiles(root).flatMap((file) =>
      [...fs.readFileSync(file, "utf8").matchAll(pattern)].flatMap((match) =>
        match[1] ? [match[1]] : [],
      ),
    ),
  );
  return [...new Set(values)].sort();
}

describe("审计动作标签", () => {
  it("全仓每个 action 都能拼出中文，不落到「其他操作」", () => {
    const actions = scan(/action:\s*"([A-Z_]+)"/g);
    expect(actions.length).toBeGreaterThan(150); // 扫描确实生效
    const degraded = actions.filter((a) => auditActionLabel(a) === "其他操作（详见技术详情）");
    expect(degraded, `以下动作缺词条，请补 src/lib/audit-labels.ts 的 words：\n${degraded.join("\n")}`).toEqual([]);
  });

  it("全仓每个 targetType 都有中文标签，不落到「其他对象」", () => {
    const types = scan(/targetType:\s*"([A-Za-z_]+)"/g);
    expect(types.length).toBeGreaterThan(40);
    const degraded = types.filter((t) => auditTargetLabel(t) === "其他对象");
    expect(degraded, `以下对象缺标签，请补 src/lib/audit-labels.ts 的 targetLabels：\n${degraded.join("\n")}`).toEqual([]);
  });

  it("本轮补齐的敏感操作可读", () => {
    expect(auditActionLabel("CLIENT_ID_REVEAL")).toBe("客户 · 证件号 · 查看明文");
    expect(auditActionLabel("ARCHIVE_BORROW_RETURN")).toBe("归档 · 借阅 · 归还");
    expect(auditActionLabel("USER_TOTP_REBIND_RESET")).toBe("用户 · 二次验证 · 重新绑定 · 重置");
    expect(auditTargetLabel("ArchiveBorrowRequest")).toBe("案卷借阅申请");
    expect(auditActionLabel("ENTERPRISE_IMPORT_JANITOR")).toBe(
      "企业 · 导入 · 清理",
    );
    expect(auditTargetLabel("EnterpriseImportBatch")).toBe(
      "企业导入批次",
    );
    expect(auditActionLabel("ENTERPRISE_PHONE_REVEAL")).toBe(
      "企业 · 电话 · 查看明文",
    );
    expect(auditActionLabel("ENTERPRISE_EMAIL_REVEAL")).toBe(
      "企业 · 邮箱 · 查看明文",
    );
    expect(auditActionLabel("ENTERPRISE_SEARCH_EXACT")).toBe(
      "企业 · 检索 · 精确",
    );
    expect(auditActionLabel("ENTERPRISE_DETAIL_OPEN")).toBe(
      "企业 · 详情 · 打开",
    );
    expect(auditActionLabel("CRM_CUSTOMER_SEARCH")).toBe(
      "客户经营 · 客户 · 检索",
    );
    expect(auditActionLabel("CRM_CUSTOMER_CREATE")).toBe(
      "客户经营 · 客户 · 创建",
    );
    expect(auditActionLabel("CRM_CUSTOMER_REUSE")).toBe(
      "客户经营 · 客户 · 复用",
    );
    expect(auditActionLabel("CRM_SALES_LEAD_CREATE")).toBe(
      "客户经营 · 销售 · 销售机会 · 创建",
    );
    expect(auditTargetLabel("EnterprisePhone")).toBe("企业电话");
    expect(auditTargetLabel("EnterpriseEmail")).toBe("企业邮箱");
    expect(auditTargetLabel("EnterpriseArchive")).toBe("企业档案");
  });
});
