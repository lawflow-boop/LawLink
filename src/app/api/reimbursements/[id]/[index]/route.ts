import { getSession } from "@/lib/auth/session";
import { prisma } from "@/lib/prisma";
import { viewExpense } from "@/server/reimbursements/access";
import { attachment, readAttachment } from "@/server/reimbursements/files";
import { auditStrict } from "@/server/audit";

export async function GET(_request: Request, context: { params: Promise<{id:string;index:string}> }) {
  const {id,index} = await context.params;
  const session = await getSession();
  const expense = session && await viewExpense(prisma,session.user,id);
  if (!session || !expense || !/^[0-5]$/.test(index)) return new Response(null,{status:404});
  const file = attachment.array().parse(expense.row.files)[Number(index)];
  if (!file) return new Response(null,{status:404});
  const data = await readAttachment(file);
  await auditStrict({userId:session.user.id,action:"REIMBURSE_DOWNLOAD",targetType:"Reimbursement",targetId:id,detail:{index}});
  return new Response(new Uint8Array(data),{headers:{
    "Content-Type":file.mimeType, "Cache-Control":"private, no-store", "X-Content-Type-Options":"nosniff",
    "Content-Disposition":"attachment; filename*=UTF-8''"+encodeURIComponent(file.name)
  }});
}
