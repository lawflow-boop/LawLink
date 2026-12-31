import {it,expect} from "vitest";
import {validCalendarDay,noticeTime} from "@/lib/sms/event-time";
import {uniqueNoticeMatter} from "@/lib/sms/procedure-match";
import {assertDeadlineAction,reviewReason} from "@/lib/service-events/review";
it("无效日历日和越界时刻不能滚动为另一天",()=>{
 expect(validCalendarDay("2027-02-29")).toBe(false);
 expect(validCalendarDay("2028-02-29")).toBe(true);
 expect(()=>noticeTime("HEARING",{dateText:"2027-01-11",timeText:"24:15"})).toThrow();
});
it("多个案件不自动关联，多个程序同案可识别案件",()=>{
 expect(uniqueNoticeMatter([{matterId:"a"},{matterId:"b"}])).toBeNull();
 expect(uniqueNoticeMatter([{matterId:"a"},{matterId:"a"}])?.matterId).toBe("a");
});
it.each(["UNVERIFIED","NEEDS_CHECK"])("争议送达 %s 不得确认、普通改期或办结",status=>{
 const d={originId:"id",origin:{meta:{verification:{status}}}};
 for(const action of ["confirm","complete","adjust","review"] as const) expect(()=>assertDeadlineAction(d,action)).toThrow();
 expect(reviewReason(d)).toBeTruthy();
});
