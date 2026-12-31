"use server";

import { revalidatePath } from "next/cache";
import { visibleNotifications } from "./visibility";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/auth/session";
import { ActionError } from "@/lib/action-error";

export async function getNotifications(params?: { unreadOnly?: boolean; limit?: number; unreadFirst?: boolean }) {
  const session = await requireSession("personal");
  const limit = params?.limit ?? 30;

  return visibleNotifications(session.user, await prisma.notification.findMany({
    where: {
      userId: session.user.id,
      ...(params?.unreadOnly ? { read: false } : {}),
    },
    orderBy: [...(params?.unreadFirst ? [{read:"asc" as const}] : []), {createdAt:"desc"}, {id:"desc"}],
    take: Math.max(1, Math.min(limit, 100)),
  }));
}

export async function getUnreadCount() {
  const session = await requireSession("personal");
  return prisma.notification.count({
    where: { userId: session.user.id, read: false },
  });
}

export async function getNotificationPage(view: "all"|"unread"|"important", requestedPage: number) {
  const {user} = await requireSession("personal");
  const base = {userId:user.id};
  const important = {priority:{in:["URGENT","HIGH"] as ("URGENT"|"HIGH")[]}};
  const where = {...base,...(view==="important" ? important : view==="unread" ? {read:false} : {})};
  const size = 25;
  const result = await prisma.$transaction(async tx=>{
    const [all,unread,high] = await Promise.all([
      tx.notification.count({where:base}),tx.notification.count({where:{...base,read:false}}),
      tx.notification.count({where:{...base,...important}})
    ]);
    const total = view==="important" ? high : view==="unread" ? unread : all;
    const pages = Math.max(1,Math.ceil(total/size));
    const page = Number.isSafeInteger(requestedPage) ? Math.min(Math.max(1,requestedPage),pages) : 1;
    const rows = await tx.notification.findMany({where,orderBy:[{createdAt:"desc"},{id:"desc"}],skip:(page-1)*size,take:size});
    return {all, unread, high, page, pages, total, rows};
  },{isolationLevel:"RepeatableRead"});
  return {...result,rows:await visibleNotifications(user,result.rows)};
}

export async function markNotificationRead(id: string) {
  const session = await requireSession("personal");
  const where = {id,userId:session.user.id};
  const {count} = await prisma.notification.updateMany({
    where:{...where,read:false}, data:{read:true,readAt:new Date()}
  });
  if (!count && !await prisma.notification.count({where})) throw new ActionError("通知不存在");
  if (count) revalidatePath("/notifications");
  return {id,read:true,changed:count>0};
}

export async function markAllNotificationsRead() {
  const session = await requireSession("personal");
  await prisma.notification.updateMany({
    where: { userId: session.user.id, read: false },
    data: { read: true, readAt: new Date() },
  });
  revalidatePath("/notifications");
  return { ok: true };
}
