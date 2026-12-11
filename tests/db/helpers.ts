/**
 * Helpers for the database security tests. They run against the local Supabase
 * (`npm run supabase:start`), signed in as each demo user through the real API.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { ANON_KEY, LOCAL_URL, SERVICE_KEY } from "../../scripts/local-supabase.mjs";

export const PASSWORD = "Test-pass-123";

/** Service-role client: bypasses row-level security, used only to set up test data. */
export const admin: SupabaseClient = createClient(LOCAL_URL, SERVICE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

export interface Person {
  key: string;
  roles: string[];
  active?: boolean;
}

export const PEOPLE = {
  aries: { key: "aries", roles: ["admin", "manager", "billing"] },
  erwin: { key: "erwin", roles: ["admin", "inventoryController", "billing"] },
  carmela: { key: "carmela", roles: ["staff"] },
  mike: { key: "mike", roles: ["auditor"] },
  formerAdmin: { key: "formeradmin", roles: ["admin"], active: false },
  icOnly: { key: "iconly", roles: ["inventoryController"] },
  billingOnly: { key: "billingonly", roles: ["billing"] },
} satisfies Record<string, Person>;

const ids = new Map<string, string>();

export function idOf(person: Person): string {
  const id = ids.get(person.key);
  if (!id) throw new Error(`call ensureUsers() first (${person.key})`);
  return id;
}

/** Creates the login for each person once (kept across tests). */
export async function ensureUsers(): Promise<void> {
  const { data } = await admin.auth.admin.listUsers({ perPage: 200 });
  for (const person of Object.values(PEOPLE)) {
    const email = `${person.key}@test.local`;
    let user = data.users.find((u) => u.email === email);
    if (!user) {
      const created = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
      if (created.error) throw created.error;
      user = created.data.user!;
    }
    ids.set(person.key, user.id);
  }
}

const TABLES = [
  "announcements",
  "requisitions",
  "purchase_orders",
  "requesting_units",
  "invoiced_hauls",
  "payments",
  "invoices",
  "counters",
  "adjustment_requests",
  "periods",
  "alerts",
  "material_costs",
  "audit_logs",
  "trucks",
  "design_mixes",
  "operators",
  "suppliers",
  "haulers",
  "profiles",
];

/** Runs SQL as the database owner (test setup only). */
export function sql(statement: string): void {
  execFileSync(
    "docker",
    [
      "compose",
      "-f",
      path.resolve("supabase/local/docker-compose.yml"),
      "--env-file",
      path.resolve("supabase/local/.env"),
      "exec",
      "-T",
      "-e",
      "PGPASSWORD=postgres",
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
      "-q",
      "-c",
      statement,
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
}

/** Empties the app's tables (the ledger is emptied with its dependants). */
export function resetData(): void {
  sql(
    `truncate ${["ledger", "sales_orders", "customers", "materials", ...TABLES].map((t) => `public.${t}`).join(", ")} cascade;`,
  );
}

/** Inserts profiles for the given people directly (as if they had been set up). */
export async function seedProfiles(people: Person[] = Object.values(PEOPLE)): Promise<void> {
  const { error } = await admin.from("profiles").insert(
    people.map((p) => ({
      id: idOf(p),
      display_name: p.key,
      email: `${p.key}@test.local`,
      roles: p.roles,
      active: p.active ?? true,
      must_change_password: false,
    })),
  );
  if (error) throw error;
}

/** Inserts rows directly, bypassing the rules (test setup only). */
export async function seed(table: string, rows: Record<string, unknown> | Record<string, unknown>[]): Promise<void> {
  const { error } = await admin.from(table).insert(rows);
  if (error) throw new Error(`seed ${table}: ${error.message}`);
}

const clients = new Map<string, SupabaseClient>();

/** A client signed in as the person. */
export async function as(person: Person): Promise<SupabaseClient> {
  const cached = clients.get(person.key);
  if (cached) return cached;
  const client = createClient(LOCAL_URL, ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await client.auth.signInWithPassword({ email: `${person.key}@test.local`, password: PASSWORD });
  if (error) throw error;
  clients.set(person.key, client);
  return client;
}

export const anon = (): SupabaseClient =>
  createClient(LOCAL_URL, ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

interface Result {
  error: { message: string; code?: string } | null;
  data?: unknown;
}

export async function ok<T extends Result>(promise: PromiseLike<T>): Promise<T> {
  const result = await promise;
  if (result.error) throw new Error(`Expected success, got: ${result.error.message} (${result.error.code})`);
  return result;
}

/** Expects the call to be refused; returns the message for further checks. */
export async function refused(promise: PromiseLike<Result>, pattern?: RegExp): Promise<string> {
  const result = await promise;
  if (!result.error)
    throw new Error(`Expected the call to be refused, but it succeeded: ${JSON.stringify(result.data)}`);
  if (pattern && !pattern.test(result.error.message)) {
    throw new Error(`Refused with "${result.error.message}", expected ${pattern}`);
  }
  return result.error.message;
}

/** Expects a select to return no rows (row-level security hides them). */
export async function hidden(promise: PromiseLike<{ data: unknown[] | null; error: unknown }>): Promise<void> {
  const { data, error } = await promise;
  if (error) return;
  if (data && data.length > 0) throw new Error(`Expected no visible rows, got ${data.length}`);
}

export const MATERIAL = (code: string, type: string, extra: Record<string, unknown> = {}) => ({
  code,
  name: code,
  type,
  mur_report: type === "raw" ? "boulders" : "aggregates",
  bucket_capacity: 1.5,
  unit_weight: 1.6,
  selling_price: 1000,
  reorder_point: 0,
  active: true,
  ...extra,
});

export const PO_ID = "77777777-7777-4777-8777-777777777777";

/** Standard master data used by several test files. */
export async function seedMasters(): Promise<void> {
  await seed("materials", [
    MATERIAL("BOULDERS", "raw"),
    MATERIAL("G1", "product"),
    MATERIAL("WASTE", "byproduct"),
    MATERIAL("BASECOURSE", "blended"),
  ]);
  await seed("material_costs", { code: "G1", standard_cost: 650 });
  await seed("suppliers", { code: "SUP", name: "Supplier" });
  await seed("haulers", [
    { code: "H1", name: "Hauler" },
    { code: "H2", name: "Other hauler" },
  ]);
  await seed("trucks", { id: "ABC1234", plate_number: "ABC 1234", hauler_code: "H1", body_volume: 12 });
  await seed("operators", { code: "OP1", name: "Operator" });
  await seed("customers", [
    { code: "C1", name: "Customer" },
    { code: "C2", name: "Other customer" },
  ]);
  await seed("purchase_orders", {
    id: PO_ID,
    po_number: "PO-1",
    supplier_code: "SUP",
    date: "2026-11-01",
    lines: [{ materialCode: "BOULDERS", quantity: 1000 }],
  });
  await seed("requesting_units", [
    { code: "BATCHING", name: "Batching Plant", kind: "plant" },
    { code: "SITE1", name: "Project Site 1", kind: "project" },
  ]);
  await seed("design_mixes", {
    code: "BC",
    name: "Mix",
    output_material: "BASECOURSE",
    components: [
      { materialCode: "G1", percent: 80 },
      { materialCode: "WASTE", percent: 20 },
    ],
  });
}
