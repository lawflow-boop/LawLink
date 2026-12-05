const databaseUrlPattern =
  /postgres(?:ql)?:\/\/[^\s"'`<>]+/gi;
const passwordQueryPattern =
  /((?:password|pass|pwd|sslpassword)=)([^&\s]+)/gi;

export function redactDatabaseOutput(output, knownSecrets = []) {
  let redacted = String(output).replace(
    databaseUrlPattern,
    "[REDACTED_DATABASE_URL]",
  );
  redacted = redacted.replace(
    passwordQueryPattern,
    "$1[REDACTED]",
  );

  const secrets = [...new Set(
    knownSecrets
      .flat(Infinity)
      .filter((value) => typeof value === "string" && value.length > 0),
  )].sort((left, right) => right.length - left.length);

  for (const secret of secrets) {
    redacted = redacted.split(secret).join("[REDACTED]");
  }
  return redacted;
}
