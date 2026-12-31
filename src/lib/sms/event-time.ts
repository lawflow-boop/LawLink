import { ActionError } from "@/lib/action-error";

export function validCalendarDay(day:string) {
  const d=new Date(day+"T00:00:00Z");
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(+d) && d.toISOString().slice(0,10)===day;
}

export function parseNoticeTime(day:string,time:string) {
  const date=day.trim();
  if(!validCalendarDay(date)) throw new ActionError("文书日期无效，请核对原件");
  const t=/^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if(!t)throw new ActionError("文书时刻格式无法解析，请人工核对");
  if(+t[1]>23||+t[2]>59)throw new ActionError("文书时刻越界，请人工核对");
  return new Date(date+"T"+t[1].padStart(2,"0")+":"+t[2]+":00+08:00");
}

export function noticeTime(kind:string,payload:Record<string,unknown>) {
  const day=String(payload.dateText??"").trim(),time=String(payload.timeText??"").trim();
  if(kind==="HEARING"&&!time) throw new ActionError("开庭时刻待核，请核对原件并补全时刻");
  // 仅有日期的期限沿用上海日历日中午载体，界面与依据不显示为具体截止时刻。
  return { day, time, at:parseNoticeTime(day,time||"12:00") };
}
