import { z } from "zod";
import { storage } from "@/lib/storage";
import { decryptBuffer, encryptBuffer, sha256 } from "@/lib/storage/crypto";
import { validateUploadedFile } from "@/lib/storage/file-validator";
import { ActionError } from "@/lib/action-error";

export const attachment = z.object({
  name:z.string(), path:z.string(), mimeType:z.string(), hash:z.string(),
  iv:z.string(), tag:z.string()
});
export type Attachment = z.infer<typeof attachment>;
export async function saveFiles(form: FormData, saved: Attachment[]) {
  const primary = form.get("primary");
  const extras = form.getAll("extras").filter(f =>
    !(f instanceof File && !f.size && (!f.name || f.name === "blob"))
  );
  const files = [primary,...extras];
  if (files.length > 6 || files.reduce<number>((sum,f)=>sum+(f instanceof File ? f.size : 0),0)>20*1024*1024)
    throw new ActionError("主票及附件合计最多6份、20MB");
  for (const file of files) {
    if (!(file instanceof File) || !file.name) throw new ActionError("请上传主票");
    if (!/\.(pdf|jpe?g|png)$/i.test(file.name)) throw new ActionError("请上传 PDF、JPG 或 PNG 文件");
    const {mimeType} = validateUploadedFile(file,{purpose:"invoice",maxBytes:10*1024*1024});
    const data = Buffer.from(await file.arrayBuffer());
    const hash = sha256(data);
    if (saved.some(f => f.hash === hash)) throw new ActionError("请勿重复上传相同文件");
    const sealed = encryptBuffer(data);
    const path = await storage.writeFile("reimbursements",sealed.ciphertext);
    saved.push({name:file.name,mimeType,hash,path,iv:sealed.iv.toString("base64"),tag:sealed.authTag.toString("base64")});
  }
}
export async function readAttachment(file: Attachment) {
  const data = decryptBuffer(await storage.readFile(file.path),file.iv,file.tag);
  if (sha256(data) !== file.hash) throw new ActionError("附件校验失败");
  return data;
}
