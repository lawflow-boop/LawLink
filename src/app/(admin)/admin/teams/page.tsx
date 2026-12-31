import { requireSystemAdminPage } from "@/lib/auth/session";
import { listTeams } from "@/server/teams/actions";
import { listUsers } from "@/server/users/actions";
import { TeamsView } from "./_components/teams-view";

export default async function TeamsPage() {
  await requireSystemAdminPage();
  const [teams, users] = await Promise.all([listTeams(), listUsers()]);
  return <TeamsView teams={teams} users={users.map(({ id, name, role, active, roleActive }) => ({ id, name, role, active: active && roleActive }))} />;
}
