export function shouldNotifyPoolWarning(input: {
  lastNotifiedAt: Date | null;
  now: Date;
}): boolean {
  if (!input.lastNotifiedAt) return true;
  return (
    input.lastNotifiedAt.toLocaleDateString("sv-SE", {
      timeZone: "Asia/Shanghai",
    }) !==
    input.now.toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" })
  );
}
