"use server";

import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/auth/session";
import { scopeFor,hasCustomPermission } from "@/lib/roles/catalog";
import { resolveRoleUser,checkRoleMutation } from "@/lib/roles/service";
import { parseSms } from "@/lib/sms-parser";
import { storage } from "@/lib/storage";
import { sha256 } from "@/lib/storage/crypto";
import { validateUploadedFile } from "@/lib/storage/file-validator";
import { ActionError } from "@/lib/action-error";
import { auditTx } from "@/server/audit";
import { availableApproverWhere } from "@/lib/approvals/availability";

async function triageUser() {
  const {user}=await requireSession("personal");
  if(user.role!=="CUSTOM"||scopeFor(user,"sms.triage")!=="OWN")throw new ActionError("未授予法院来件代收权限");
  return user;
}

export async function triageDesk() {
  const user=await triageUser();
  const people=await prisma.user.findMany({
    where:{AND:[availableApproverWhere(),{id:{not:user.id},OR:[
      {role:{in:["LAWYER","INDEPENDENT_LAWYER","PRINCIPAL_LAWYER"]}},
      {role:"CUSTOM",roleDefinition:{active:true,AND:["matters.read","matters.write","schedule.write"].map(permissionKey=>({permissions:{some:{permissionKey}}}))}}
    ]}]},select:{id:true,name:true},orderBy:{name:"asc"}
  });
  // 代收回执不返回案件、来件正文、附件、归属结果或律师的操作意见。
  const history=await prisma.auditLog.findMany({where:{userId:user.id,action:"SMS_TRIAGE",targetType:"SmsMessage"},
    select:{id:true,targetId:true,createdAt:true},orderBy:{createdAt:"desc"},take:40});
  const receipts=await prisma.smsMessage.findMany({where:{id:{in:history.flatMap(h=>h.targetId?[h.targetId]:[])}},
    select:{id:true,processed:true,receivedBy:{select:{name:true,active:true}}}});
  return {people,history:history.map(h=>{
    const receipt=receipts.find(r=>r.id===h.targetId);
    return {id:h.id,at:h.createdAt,name:receipt?.receivedBy.name??"—",
      status:!receipt?"请管理员核对":receipt.processed?"已处理":receipt.receivedBy.active?"已转交，待处理":"接收人已停用，请联系管理员"};
  })};
}

export async function dispatchNotice(fd:FormData){
  const user=await triageUser();
  const receiver=z.string().cuid().parse(fd.get("receiver"));
  const text=z.string().trim().min(1,"请填写来件原文").max(10000).parse(fd.get("text"));
  const note=z.string().trim().max(300).parse(fd.get("note")??"");
  const files=fd.getAll("files").filter((f):f is File=>f instanceof File&&f.size>0);
  if(files.reduce((n,f)=>n+f.size,0)>20*1024*1024) throw new ActionError("单次转交附件合计不能超过 20 MB");
  const parsed=parseSms(text);
  const rawTextHash=createHash("sha256").update(text).digest("hex");
  if(await prisma.smsMessage.findFirst({where:{receivedById:receiver,rawTextHash},select:{id:true}}))
    throw new ActionError("接收人已有这条来件，请联系其核对，勿重复转交");
  const attachments=[];
  for(const file of files){
    const validated=validateUploadedFile(file,{purpose:"document",maxBytes:20*1024*1024});
    const data=Buffer.from(await file.arrayBuffer());
    attachments.push({originalName:file.name,mimeType:validated.mimeType,size:file.size,sha256:sha256(data),data});
  }
  const stored:Array<{originalName:string;mimeType:string;sha256:string;size:number;storageKey:string}>=[];
  for(const {data,...meta} of attachments) stored.push({...meta,storageKey:await storage.writeFile("sms-inbound",data)});
  try{
    await prisma.$transaction(async tx=>{
      await checkRoleMutation(tx,user,"sms.triage");
      const recipient=await tx.user.findFirst({where:{...availableApproverWhere(),id:receiver},select:{id:true,role:true}});
      if(!recipient||receiver===user.id||!["LAWYER","INDEPENDENT_LAWYER","PRINCIPAL_LAWYER","CUSTOM"].includes(recipient.role))
        throw new ActionError("接收人不可用，请重新选择");
      const role=await resolveRoleUser(receiver,recipient.role,tx);
      if(!role.enabled||!hasCustomPermission(role,"matters.write")||!hasCustomPermission(role,"matters.read")||!hasCustomPermission(role,"schedule.write"))
        throw new ActionError("接收人缺少案件或日程办理资格");
      const sms=await tx.smsMessage.create({data:{receivedById:receiver,rawText:text,rawTextHash,smsType:parsed.smsType,
        matchedBy:"UNMATCHED",processingState:"NEEDS_MATCH",parsedJson:JSON.parse(JSON.stringify({...parsed,triage:{from:user.name,note}}))}});
      if(stored.length)await tx.smsInboundFile.createMany({skipDuplicates:true,data:stored.map(f=>({...f,smsId:sms.id,downloadedById:user.id,sourceUrl:"manual-upload",uploadSource:"MANUAL_UPLOAD" as const}))});
      await tx.notification.create({data:{userId:receiver,type:"SYSTEM",priority:"HIGH",title:"有转交的法院来件待核对",href:"/inbox?focus="+sms.id,refType:"SmsMessage",refId:sms.id}});
      await auditTx(tx,{userId:user.id,action:"SMS_TRIAGE",targetType:"SmsMessage",targetId:sms.id,detail:{receiver,attachments:stored.length}});
    },{isolationLevel:"Serializable"});
  }catch(e){
    if((e as {code?:string})?.code==="P2002")throw new ActionError("接收人已有这条来件，请联系其核对，勿重复转交");
    throw e;
  }
  revalidatePath("/inbox");
  return {ok:true};
}
