import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const noStoreHeaders = {
  "Cache-Control": "no-store",
};

export async function GET() {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return Response.json(
      {
        status: "ready",
        database: "ok",
      },
      { headers: noStoreHeaders },
    );
  } catch {
    return Response.json(
      {
        status: "not_ready",
        database: "unavailable",
      },
      {
        status: 503,
        headers: noStoreHeaders,
      },
    );
  }
}
