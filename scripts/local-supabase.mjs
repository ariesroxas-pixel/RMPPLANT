// Local Supabase for development and tests.
//
//   node scripts/local-supabase.mjs start    start the stack and apply new migrations
//   node scripts/local-supabase.mjs reset    wipe the database, start again, apply all migrations
//   node scripts/local-supabase.mjs migrate  apply new migrations only
//   node scripts/local-supabase.mjs stop     stop the stack (data is kept)
//   node scripts/local-supabase.mjs keys     print the URL and keys for .env.local
//
// Uses a fixed development JWT secret. Never use these keys for the real project.
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const LOCAL = path.join(ROOT, "supabase", "local");
const MIGRATIONS = path.join(ROOT, "supabase", "migrations");
export const LOCAL_URL = "http://127.0.0.1:54321";
const JWT_SECRET = "local-dev-only-jwt-secret-cp-inventory-0123456789";
const POSTGRES_PASSWORD = "postgres";

const b64url = (data) => Buffer.from(data).toString("base64url");
export function signJwt(payload, secret = JWT_SECRET) {
  const head = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64url(JSON.stringify(payload));
  const sig = createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}

const exp = Math.floor(Date.UTC(2036, 0, 1) / 1000);
export const ANON_KEY = signJwt({ iss: "supabase-local", role: "anon", exp });
export const SERVICE_KEY = signJwt({ iss: "supabase-local", role: "service_role", exp });

function writeEnv() {
  writeFileSync(
    path.join(LOCAL, ".env"),
    [
      `POSTGRES_PASSWORD=${POSTGRES_PASSWORD}`,
      `JWT_SECRET=${JWT_SECRET}`,
      `SECRET_KEY_BASE=${"x".repeat(64)}`,
      "",
    ].join("\n"),
  );
}

function compose(...args) {
  writeEnv();
  return execFileSync(
    "docker",
    ["compose", "-f", path.join(LOCAL, "docker-compose.yml"), "--env-file", path.join(LOCAL, ".env"), ...args],
    { stdio: ["pipe", "pipe", "inherit"], encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
}

function psql(sql, { quiet = false } = {}) {
  return execFileSync(
    "docker",
    [
      "compose",
      "-f",
      path.join(LOCAL, "docker-compose.yml"),
      "--env-file",
      path.join(LOCAL, ".env"),
      "exec",
      "-T",
      "-e",
      `PGPASSWORD=${POSTGRES_PASSWORD}`,
      "db",
      "psql",
      "-h",
      "localhost",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-v",
      "ON_ERROR_STOP=1",
      "-X",
      "-q",
      "-t",
      "-A",
    ],
    { input: sql, encoding: "utf8", stdio: ["pipe", "pipe", quiet ? "pipe" : "inherit"], maxBuffer: 64 * 1024 * 1024 },
  );
}

async function waitFor(url, label, timeoutMs = 180_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url, { headers: { apikey: ANON_KEY } });
      if (res.status < 500) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`${label} did not start within ${timeoutMs / 1000}s`);
}

function migrate() {
  // Kept out of the API's schema so the app can't see or change it.
  psql(
    "create schema if not exists app_private; revoke all on schema app_private from public;" +
      " create table if not exists app_private.local_migrations (name text primary key, applied_at timestamptz default now());",
  );
  const applied = new Set(psql("select name from app_private.local_migrations;").split("\n").filter(Boolean));
  const files = readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = readFileSync(path.join(MIGRATIONS, file), "utf8");
    psql(`begin;\n${sql}\ninsert into app_private.local_migrations(name) values ('${file}');\ncommit;`);
    console.log(`  applied ${file}`);
  }
  // Local only: anyone may run first-run setup (production needs the Admin's email listed).
  psql("insert into app_private.setup_emails (email) values ('*') on conflict do nothing;");
  psql("notify pgrst, 'reload schema';");
}

async function start() {
  compose("up", "-d", "--wait", "db");
  compose("up", "-d");
  await waitFor(`${LOCAL_URL}/auth/v1/health`, "Auth");
  await waitFor(`${LOCAL_URL}/rest/v1/`, "REST API");
  migrate();
  await new Promise((r) => setTimeout(r, 1500)); // PostgREST schema reload
  keys();
}

function keys() {
  console.log(`\nLocal Supabase is running at ${LOCAL_URL}\n`);
  console.log(`NEXT_PUBLIC_SUPABASE_URL=${LOCAL_URL}`);
  console.log(`NEXT_PUBLIC_SUPABASE_ANON_KEY=${ANON_KEY}`);
}

const command = process.argv[2] ?? "start";
if (import.meta.url === `file://${process.argv[1]}`) {
  switch (command) {
    case "start":
      await start();
      break;
    case "reset":
      compose("down", "-v", "--remove-orphans");
      await start();
      break;
    case "migrate":
      migrate();
      break;
    case "stop":
      compose("stop");
      break;
    case "keys":
      keys();
      break;
    default:
      console.error(`Unknown command "${command}". Use start, reset, migrate, stop or keys.`);
      process.exit(1);
  }
}
