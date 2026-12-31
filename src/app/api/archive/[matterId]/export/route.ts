import { hasCustomPermission } from "@/lib/roles/catalog";
import { matterExportFilter } from "@/lib/permissions";
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { prisma } from "@/lib/prisma";
import { audit } from "@/server/audit";
import { buildCombinedArchiveZip, buildArchiveZip } from "@/server/archive/export";
import { storage } from "@/lib/storage";
import { actionErrorMessage } from "@/lib/action-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ matterId: string }> }
) {
  const { matterId } = await params;
  const session = await getSession();
  if (!session?.user) {
    return NextResponse.json({ error: "未登录" }, { status: 401 });
  }
  if (!hasCustomPermission(session.user, "matters.export")) return NextResponse.json({ error: "无导出权限" }, { status: 403 });
  if (!hasCustomPermission(session.user, "matters.read") || !hasCustomPermission(session.user, "archive.read") || !hasCustomPermission(session.user, "documents.download")) return NextResponse.json({ error: "导出归档材料需要案件查看、归档查看和材料下载权限" }, { status: 403 });

  // 权限：主任律师或案件成员
  const matter = await prisma.matter.findFirst({
    where: { id: matterId, ...matterExportFilter(session.user) },
    select: { id: true, status: true, internalCode: true }
  });
  if (!matter) return NextResponse.json({ error: "案件不存在" }, { status: 404 });
  if (matter.status !== "ARCHIVED") {
    return NextResponse.json({ error: "案件尚未归档" }, { status: 400 });
  }

  const requestedArchiveId = new URL(req.url).searchParams.get("archiveId");
  const combined = new URL(req.url).searchParams.get("scope")==="all";
  if (combined && requestedArchiveId) return NextResponse.json({error:"合卷不能指定单个批次"},{status:400});
  const archive = await prisma.archiveRecord.findFirst({
    where: {
      matterId: matter.id,
      status: "APPROVED",
      ...(requestedArchiveId ? { id: requestedArchiveId } : {supplementOfId:null})
    },
    orderBy: { reviewedAt: "desc" },
    select: { id: true, archiveNo: true }
  });
  if (!archive) return NextResponse.json({ error: "指定归档记录不存在或尚未批准" }, { status: 404 });

  let result;
  try {
    result = combined ? await buildCombinedArchiveZip(matter.id,session.user) : await buildArchiveZip(archive.id, session.user);
  } catch (err) {
    console.error("[archive export] 构建失败：", err);
    return NextResponse.json(
      { error: err instanceof Error ? actionErrorMessage(err) : "导出失败" },
      { status: 500 }
    );
  }

  // 合卷不回写任何单卷的校验值。
  if (!combined) try {
    const storagePath = await storage.writeFile(`archive_${matter.id}`, result.buffer);
    await prisma.archiveRecord.update({
      where: { id: archive.id },
      data: { exportPath: storagePath, checksum: result.checksum }
    });
  } catch (err) {
    console.error("[archive export] 落盘失败（不阻断下载）：", err);
  }

  await audit({
    userId: session.user.id,
    action: "ARCHIVE_EXPORT",
    targetType: "ArchiveRecord",
    targetId: archive.id,
    detail: { combined, matterId: matter.id, archiveNo: archive.archiveNo, size: result.size, checksum: result.checksum }
  });

  const ab = result.buffer.buffer.slice(
    result.buffer.byteOffset,
    result.buffer.byteOffset + result.buffer.byteLength
  ) as ArrayBuffer;

  return new NextResponse(ab, {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Length": String(result.size),
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(result.fileName)}`
    }
  });
}
