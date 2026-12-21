import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { hashPassword, normalizeEmail } from "../netlify/functions/lib/auth.mjs";
import { createStoreFromSettings } from "../netlify/functions/lib/cache.mjs";
import { getSettings } from "../netlify/functions/lib/config.mjs";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

try {
  process.loadEnvFile(path.join(ROOT_DIR, ".env"));
} catch {
  // .env is optional
}

if (!process.env.LOCAL_DEV_STORE_FILE) {
  process.env.LOCAL_DEV_STORE_FILE = path.join(ROOT_DIR, "data", "dev_store.json");
}

function sqlLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

async function main() {
  const args = process.argv.slice(2);
  const flags = new Set(args.filter((a) => a.startsWith("--")));
  const positional = args.filter((a) => !a.startsWith("--"));

  const [rawEmail, rawPassword] = positional;
  if (!rawEmail || !rawPassword) {
    console.error(
      "Usage: node scripts/create-user.mjs <email> <password> [--admin] [--sql]"
    );
    process.exit(1);
  }

  const email = normalizeEmail(rawEmail);
  const passwordHash = await hashPassword(rawPassword, email);
  const role = flags.has("--admin") ? "admin" : "user";
  const id = crypto.randomUUID();

  if (flags.has("--sql")) {
    console.log("-- Paste and run this in Supabase SQL Editor:");
    console.log(
      `INSERT INTO users (id, email, password_hash, role) VALUES (${sqlLiteral(id)}, ${sqlLiteral(email)}, ${sqlLiteral(passwordHash)}, ${sqlLiteral(role)}) ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = EXCLUDED.role;`
    );
    return;
  }

  const store = createStoreFromSettings(getSettings());
  await store.createUser({ id, email, passwordHash, role });
  console.log(`Created ${role} account for ${email} in ${store.backendName}.`);
}

main().catch((err) => {
  console.error(`Error: ${err?.message || err}`);
  process.exit(1);
});
