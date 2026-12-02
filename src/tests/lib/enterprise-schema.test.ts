// @vitest-environment node
import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";

const models = () =>
  Prisma.dmmf.datamodel.models.map((model) => model.name);

describe("企业档案 Prisma 契约", () => {
  it("包含企业主档和子表", () => {
    expect(models()).toEqual(
      expect.arrayContaining([
        "EnterpriseArchive",
        "EnterprisePhone",
        "EnterpriseEmail",
        "EnterpriseFormerName",
        "EnterpriseIdentifier",
        "EnterpriseImportBatch",
      ]),
    );
  });
});
