import Link from "next/link";
import { Button } from "@/components/ui/button";
import { approvalHref } from "@/lib/approvals/workspace";

export function IntakeActions({ intakeId, canApprove, requester }: {
  intakeId: string; canApprove: boolean; requester: boolean;
}) {
  const href = approvalHref("INTAKE_APPROVE", intakeId);
  return (
    <Button size="sm" variant={canApprove ? "default" : "secondary"} asChild>
      <Link href={!canApprove && requester ? href + "&tab=mine" : href}>
        {canApprove ? "前往审批" : "查看审批进度"}
      </Link>
    </Button>
  );
}
