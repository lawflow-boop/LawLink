import { getNotificationPage } from "@/server/notifications/actions";
import { NotificationList } from "./notification-list";

export default async function NotificationsPage({searchParams}:{
  searchParams: Promise<{view?:string;page?:string}>
}) {
  const params = await searchParams;
  const view = params.view==="unread" || params.view==="important" ? params.view : "all";
  const data = await getNotificationPage(view,Number(params.page));
  return <NotificationList data={data} view={view}/>;
}
