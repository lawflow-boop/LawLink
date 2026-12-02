import { forbidden, notFound } from "next/navigation";
import { ActionError } from "@/lib/action-error";
import { getEnterpriseArchive } from "@/server/enterprise/detail";
import { isEnterpriseAccessDenied } from "@/server/enterprise/access";
import { EnterpriseDetail } from "../_components/enterprise-detail";

export default async function EnterpriseDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  let detail;
  let accessDenied = false;
  try {
    detail = await getEnterpriseArchive(id);
  } catch (error) {
    if (isEnterpriseAccessDenied(error)) {
      accessDenied = true;
    }
    if (
      error instanceof ActionError &&
      (error.message === "企业档案不存在" ||
        error.message === "企业档案编号无效")
    ) {
      notFound();
    }
    if (!accessDenied) throw error;
  }

  if (accessDenied) forbidden();
  if (!detail) throw new Error("企业档案详情读取状态异常");
  return <EnterpriseDetail detail={detail} />;
}
