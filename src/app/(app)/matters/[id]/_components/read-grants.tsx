import { readGrantPanel } from "@/server/matters/read-grants";
import { ReadGrantsDialogButton } from "./read-grants-dialog";

export async function ReadGrants({ matterId }: { matterId: string }) {
  const panel = await readGrantPanel(matterId);
  if (!panel) return null;
  return (
    <ReadGrantsDialogButton
      matterId={matterId}
      grants={panel.grants.map((g) => ({
        id: g.id,
        userName: g.user.name,
        reason: g.reason,
        expiresAt: g.expiresAt ? g.expiresAt.toISOString() : null
      }))}
      people={panel.people.map((p) => ({ id: p.id, name: p.name }))}
    />
  );
}
