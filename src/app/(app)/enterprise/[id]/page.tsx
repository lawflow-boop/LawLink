import { notFound } from "next/navigation";
import { ActionError } from "@/lib/action-error";
import { getEnterpriseArchive } from "@/server/enterprise/detail";
import { EnterpriseDetail } from "../_components/enterprise-detail";

export default async function EnterpriseDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  let detail;
  try {
    detail = await getEnterpriseArchive(id);
  } catch (error) {
    if (
      error instanceof ActionError &&
      (error.message === "企业档案不存在" ||
        error.message === "企业档案编号无效")
    ) {
      notFound();
    }
    throw error;
  }

  return <EnterpriseDetail detail={detail} />;
}
