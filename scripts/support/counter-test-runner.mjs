const passwordParameterPattern = /pass(?:word)?|pwd|secret|token/i;

function addSecret(secrets, value) {
  if (!value) return;
  secrets.add(value);
  try {
    secrets.add(decodeURIComponent(value));
  } catch {
    // Keep the original value when percent-decoding fails.
  }
  secrets.add(encodeURIComponent(value));
}

export function databaseUrlSecrets(inputUrls) {
  const secrets = new Set();
  for (const inputUrl of inputUrls.flat(Infinity)) {
    if (typeof inputUrl !== "string" || !inputUrl) continue;
    secrets.add(inputUrl);

    try {
      const parsed = new URL(inputUrl);
      addSecret(secrets, parsed.password);
      for (const [key, value] of parsed.searchParams) {
        if (passwordParameterPattern.test(key)) {
          addSecret(secrets, value);
        }
      }
    } catch {
      // The raw invalid value is still redacted exactly.
    }
  }
  return [...secrets];
}

export function buildCounterChildEnv(parentEnv, testDatabaseUrl) {
  const env = {
    ...parentEnv,
    CI: "true",
    DATABASE_URL: testDatabaseUrl,
    CRM_COUNTER_TEST_DATABASE_URL: testDatabaseUrl,
    STORAGE_ENCRYPTION_KEY:
      parentEnv.STORAGE_ENCRYPTION_KEY ||
      Buffer.alloc(32, 1).toString("base64"),
  };
  delete env.PGPASSWORD;
  delete env.PGPASSFILE;
  return env;
}
