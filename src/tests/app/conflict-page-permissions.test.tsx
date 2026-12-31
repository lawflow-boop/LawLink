import { beforeEach, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import ConflictsPage from "@/app/(app)/conflicts/page";

const session = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/session",()=>({getSession:session}));
vi.mock("@/lib/prisma",()=>({prisma:{}}));
vi.mock("@/server/conflicts/coordination-queue",()=>({coordinationQueue:async()=>[{scope:"a"}]}));
vi.mock("@/server/conflicts/review-queue",()=>({readConflictReviewQueue:async()=>[{key:"test"}]}));
vi.mock("@/server/conflicts/matter-review",()=>({readMatterReview:vi.fn()}));
vi.mock("@/app/(app)/matters/[id]/_components/conflict-review",()=>({MatterConflictReview:()=>null}));
vi.mock("@/app/(app)/conflicts/_components/conflicts-view-v4",()=>({ConflictsViewV4:()=> <button>开始预检</button>}));
vi.mock("@/app/(app)/conflicts/_components/coordination-queue",()=>({CoordinationQueue:()=> <div>协调待办</div>}));
vi.mock("@/app/(app)/conflicts/_components/conflict-review-queue",()=>({ConflictReviewQueue:()=> <div>放行待办</div>}));

beforeEach(()=>session.mockReset());
it("没有收案登记权限时不展示预检表单，独立授权的待办仍可办理",async()=>{
  session.mockResolvedValue({user:{id:"u",role:"CUSTOM",rolePermissions:[{permissionKey:"clients.read",scope:"ALL"}]}});
  render(await ConflictsPage({searchParams:Promise.resolve({name:"预填客户"})}));
  expect(screen.queryByRole("button",{name:"开始预检"})).toBeNull();
  expect(screen.getByText("协调待办")).toBeInTheDocument();
  expect(screen.getByText("放行待办")).toBeInTheDocument();
});
it("赋予收案登记权限后保留预检表单",async()=>{
  session.mockResolvedValue({user:{id:"u",role:"CUSTOM",rolePermissions:[{permissionKey:"intakes.create",scope:"OWN"}]}});
  render(await ConflictsPage({searchParams:Promise.resolve({})}));
  expect(screen.getByRole("button",{name:"开始预检"})).toBeInTheDocument();
});
