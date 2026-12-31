import { AlignmentType, Document, Packer, Paragraph, TextRun } from "docx";
import PizZip from "pizzip";

// 导出同一批次时不让 Word 包的生成时刻改变归档校验值。
export async function archiveForm(title: string, lines: string[], timestamp: Date) {
  const content = [title, ...lines.flatMap((line) => line.split(/\r?\n/))];
  const doc = new Document({
    creator: "LawLink",
    title,
    sections: [
      {
        properties: { page: { margin: { top: 1440, bottom: 1440, left: 1500, right: 1500 } } },
        children: content.map(
          (text, i) =>
            new Paragraph({
              alignment: i ? AlignmentType.LEFT : AlignmentType.CENTER,
              spacing: { after: i ? 120 : 400, line: 440 },
              keepNext: i === 0,
              children: [new TextRun({ text, size: i ? 24 : 36, bold: i === 0, font: i ? "宋体" : "黑体" })],
            }),
        ),
      },
    ],
  });
  const zip = new PizZip(await Packer.toBuffer(doc));
  const core = zip.file("docProps/core.xml")!;
  zip.file(
    core.name,
    core
      .asText()
      .replace(/(<dcterms:(?:created|modified)[^>]*>)[^<]+/g, (_, tag) => tag + timestamp.toISOString()),
  );
  for (const file of Object.values(zip.files)) file.date = timestamp;
  return zip.generate({ type: "nodebuffer", compression: "DEFLATE" });
}
