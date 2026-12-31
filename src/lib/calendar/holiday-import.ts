// 年度通知仅作后台录入底稿，不替代数据库配置，不直接改变已确认期限。
type YearPlan = { source: string; breaks: [string, number, number, number][]; work: string[] };
const plans: Record<number, YearPlan> = {
  2026: {
    source: "https://www.beijing.gov.cn/fuwu/bmfw/sy/jrts/202511/t20251104_4258838.html",
    breaks: [["元旦",1,1,3],["春节",2,15,23],["清明节",4,4,6],["劳动节",5,1,5],
      ["端午节",6,19,21],["中秋节",9,25,27],["国庆节",10,1,7]],
    work: ["01-04","02-14","02-28","05-09","09-20","10-10"]
  },
  2027: {
    source: "https://chinajob.mohrss.gov.cn/h5/c/2026-11-09/635850.shtml",
    breaks: [["元旦",1,1,3],["春节",2,5,13],["清明节",4,3,5],["劳动节",5,1,5],
      ["端午节",6,9,9],["中秋节",9,15,15],["国庆节",10,1,7]],
    work: ["01-31","02-14","05-08","09-26","10-09"]
  }
};

export function holidayImport(year: number) {
  const plan = plans[year];
  if (!plan) return null;
  const entries = plan.work.map(md => ({date:year+"-"+md, name:"调休上班", kind:"WORKDAY"}));
  for (const [name,month,first,last] of plan.breaks) {
    for (let day=first; day<=last; day++) entries.push({
      date: new Date(Date.UTC(year,month-1,day)).toISOString().slice(0,10), name, kind:"HOLIDAY"
    });
  }
  return { source:plan.source, entries:entries.sort((a,b)=>a.date.localeCompare(b.date)) };
}
