"use server";
import { ActionError } from "@/lib/action-error";
import { requireSession } from "@/lib/auth/session";
import { revalidatePath } from "next/cache";
import { approvalTransaction } from "@/lib/approvals/service";
import { storage } from "@/lib/storage";
import { reimbursementInput, type Decision } from "@/lib/approvals/reimbursements";
import { type Attachment, saveFiles } from "./files";
import { submitTx, decideTx } from "./workflow";

function refresh() {
  revalidatePath("/approvals","layout");
  revalidatePath("/finance","layout");
  revalidatePath("/");
  revalidatePath("/notifications");
  revalidatePath("/matters/[id]","page");
}

export async function submitReimbursement(form: FormData) {
  const {user} = await requireSession("approval");
  const input = Object.fromEntries(form);
  if (input.matterId === "public") input.matterId = "";
  else if (!input.matterId) throw new ActionError("请选择费用归属");
  reimbursementInput.parse(input);
  const saved: Attachment[] = [];
  let id: string;
  try {
    await saveFiles(form,saved);
    id = await approvalTransaction(db=>submitTx(db,user.id,input,saved));
  } catch(error) {
    await Promise.allSettled(saved.map(file=>storage.deleteFile(file.path)));
    throw error;
  }
  refresh();
  return id;
}

export async function processReimbursement(input: Decision) {
  const {user} = await requireSession("approval");
  await approvalTransaction(db=>decideTx(db,user.id,input));
  refresh();
}
