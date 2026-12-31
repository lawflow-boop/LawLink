import {afterEach,expect,it} from "vitest";
import {cleanup,fireEvent,render,screen} from "@testing-library/react";
import {DeskList,ManagementWatch} from "@/components/dashboard/desk-list";
import {WorkQueueCard} from "@/components/dashboard/work-queue-card";
import {formatRevenueAxisTick} from "@/components/dashboard/revenue-chart";
import type {WorkQueue} from "@/server/dashboard/actions";
afterEach(cleanup);
const rows=Array.from({length:6},(_,i)=>({key:String(i),title:"任务"+i,context:"测试",href:"/schedule#work-"+i,
  label:"临期未接",date:"",invitation:i===3,today:i===2,overdue:i===1}));
it("完整清单可翻页，选择今日及逾期或待承接后回到第一页",()=>{
  render(<DeskList rows={rows} view="mine"/>);
  fireEvent.click(screen.getByRole("button",{name:"下一页"}));
  expect(screen.getByText("任务5").closest("a")).toHaveAttribute("href","/schedule#work-5");
  fireEvent.click(screen.getByText("今日及逾期 2"));
  expect(screen.getAllByRole("link").filter(a=>a.textContent?.includes("任务"))).toHaveLength(2);
  fireEvent.click(screen.getByText("待承接 1"));
  expect(screen.getByText("任务3")).toBeInTheDocument();
  expect(screen.queryByText("任务1")).toBeNull();
});
it("管理异常无授权或没有异常时不占位置，展示时不叠加额外底部外边距",()=>{
  const {container,rerender}=render(<ManagementWatch scope="" rows={rows}/>);
  expect(container).toBeEmptyDOMElement();
  rerender(<ManagementWatch scope="可见案件" rows={[]}/>);
  expect(container).toBeEmptyDOMElement();
  rerender(<ManagementWatch scope="可见案件" rows={rows}/>);
  expect(container.querySelector("details")).not.toHaveClass("mb-3.5");
});

it("审批与申请卡与待办卡对称最多预览 4 条并保留总件数说明",()=>{
  const queue: WorkQueue = {
    unread: 2,
    approvalTotal: 6,
    waitingTwoDays: 3,
    approvalUnavailable: false,
    approvals: Array.from({ length: 5 }, (_, i) => ({
      id: `ap-${i}`,
      action: "SEAL_APPROVE",
      title: `用章单-${i}`,
      requester: "叶森",
      matter: "测试案件",
      waitDays: i + 1,
      task: "approve"
    })),
    followUp: { returned: 0, waiting: 0, execution: 0, returns: [], pending: [] },
    desk: { mine: rows, procedures: [], exceptions: [], oversight: "" }
  };
  render(<WorkQueueCard queue={queue} alerts={[]} approvalsOnly />);
  expect(screen.getAllByRole("link").filter((a) => a.textContent?.includes("用章单-"))).toHaveLength(4);
  expect(screen.queryByText(/用章单-4/)).toBeNull();
  expect(screen.getByText("共 6 件")).toBeInTheDocument();
});

it("实收趋势坐标轴对退款净负额同样缩写为 K，避免长数字溢出轴宽",()=>{
  expect(formatRevenueAxisTick(0)).toBe("0");
  expect(formatRevenueAxisTick(200_000)).toBe("200K");
  expect(formatRevenueAxisTick(-200_000)).toBe("-200K");
  expect(formatRevenueAxisTick(-9_500)).toBe("-9500");
});
