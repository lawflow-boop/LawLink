import {
  AiqichaImportError,
  parseAiqichaWorkbook,
} from "@/server/enterprise/parser";
import {
  AIQICHA_COLUMN_COUNT,
} from "@/server/enterprise/import-schema";

const HELP = `用法:
  npx tsx scripts/verify-aiqicha-import.ts --file <爱企查导出.xlsx>
  npx tsx scripts/verify-aiqicha-import.ts --help

仅输出结构统计，不输出企业名称、电话、邮箱、地址或证件号码。`;

function fileArgument(args: readonly string[]): string | null {
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--file") return args[index + 1] ?? null;
    if (args[index].startsWith("--file=")) {
      return args[index].slice("--file=".length) || null;
    }
  }
  return null;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(HELP);
    return;
  }

  const filePath = fileArgument(args);
  if (!filePath) {
    process.stderr.write("error=MISSING_FILE_ARGUMENT\n");
    process.exitCode = 1;
    return;
  }

  const result = await parseAiqichaWorkbook(filePath);
  console.log(`rows=${result.totalRows}`);
  console.log(`headers=${AIQICHA_COLUMN_COUNT}`);
  console.log(`failed_rows=${result.failedRows}`);
  console.log(
    `unexpected_column_errors=${result.unexpectedColumnErrorCount}`,
  );
  console.log(`valid_uscc=${result.validUsccRows}`);
  console.log(`invalid_uscc=${result.invalidUsccRows}`);
  console.log(`duplicate_uscc=${result.duplicateUsccRows.length}`);
  console.log(`missing_phone=${result.missingPhoneRows}`);
  console.log(`valid_dates=${result.validDateValues}`);
}

main().catch((error: unknown) => {
  const code =
    error instanceof AiqichaImportError ? error.code : "UNEXPECTED_PARSE_ERROR";
  process.stderr.write(`error=${code}\n`);
  process.exitCode = 1;
});
