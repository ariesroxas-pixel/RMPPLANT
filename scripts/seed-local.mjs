// Loads demo users and SAMPLE master data into the LOCAL Supabase (never a real project).
// Usage: npm run supabase:start
//        npm run seed                 (users, sample master data, sample company settings)
//        npm run seed -- --activity   (also October opening balances and a month of November entries)
import { createClient } from "@supabase/supabase-js";
import { LOCAL_URL, SERVICE_KEY, ANON_KEY } from "./local-supabase.mjs";

// Safety: the keys above only work with the local development stack.
if (!/^http:\/\/127\.0\.0\.1:/.test(LOCAL_URL))
  throw new Error("The seed script only runs against the local Supabase.");

const DEMO_PASSWORD = "ChangeMe123!";

const USERS = [
  {
    displayName: "Aries Roxas",
    email: "aries@demo.local",
    position: "Inventory Management Head",
    roles: ["admin", "manager", "billing"],
  },
  {
    displayName: "Erwin Escauriaga",
    email: "erwin@demo.local",
    position: "Inventory Controller (RMP)",
    roles: ["admin", "inventoryController", "billing"],
  },
  { displayName: "Carmela Agustin", email: "carmela@demo.local", position: "MIC Staff", roles: ["staff"] },
  { displayName: "Alberto Dela Cruz", email: "alberto@demo.local", position: "MIC Staff", roles: ["staff"] },
  {
    displayName: "Mike Renzel Lopez",
    email: "mike@demo.local",
    position: "Inventory Accuracy Specialist",
    roles: ["auditor"],
  },
];

const service = createClient(LOCAL_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

async function upsertAuthUser(email) {
  const { data, error } = await service.auth.admin.createUser({ email, password: DEMO_PASSWORD, email_confirm: true });
  if (!error) return data.user.id;
  const { data: list, error: listError } = await service.auth.admin.listUsers({ perPage: 1000 });
  if (listError) throw listError;
  const found = list.users.find((u) => u.email === email);
  if (!found) throw error;
  return found.id;
}

const ids = {};
for (const user of USERS) ids[user.email] = await upsertAuthUser(user.email);
const adminId = ids[USERS[0].email];
for (const user of USERS) {
  const id = ids[user.email];
  const { error } = await service.from("profiles").upsert({
    id,
    display_name: user.displayName,
    email: user.email,
    position: user.position,
    roles: user.roles,
    active: true,
    must_change_password: false,
    created_by: adminId,
    updated_by: adminId,
  });
  if (error) throw error;
  console.log(`  ${user.displayName.padEnd(20)} ${user.email.padEnd(22)} ${user.roles.join(", ")}`);
}
console.log(`\nSeeded ${USERS.length} demo users. Password for all: ${DEMO_PASSWORD}`);

// Everything else goes through the app's database functions, signed in as the first Admin,
// so it is validated and audited exactly like data typed in the app.
const aries = createClient(LOCAL_URL, ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
{
  const { error } = await aries.auth.signInWithPassword({ email: USERS[0].email, password: DEMO_PASSWORD });
  if (error) throw error;
}
async function call(name, args) {
  const { data, error } = await aries.rpc(name, args);
  if (error) throw new Error(`${name}: ${error.message}`);
  return data;
}

// ---------- SAMPLE master data (illustrative values, not the plant's real factors) ----------

const material = (code, name, type, murReport, bucketCapacity, unitWeight, sellingPrice, reorderPoint) => ({
  code,
  name,
  type,
  murReport,
  bucketCapacity,
  unitWeight,
  sellingPrice,
  reorderPoint,
  active: true,
});
const party = (code, name, contactPerson = "", phone = "", address = "") => ({
  code,
  name,
  contactPerson,
  phone,
  address,
  active: true,
});

const SAMPLE = {
  materials: [
    material("BOULDERS", "Boulders", "raw", "boulders", 1.8, 1.6, 0, 300),
    material("RCA", "RCA (recycled concrete)", "raw", "rca", 1.8, 1.5, 0, 100),
    material("G1", "G1", "product", "aggregates", 1.5, 1.55, 1200, 100),
    material("AGG-34", '3/4" Aggregate', "product", "aggregates", 1.5, 1.55, 1150, 100),
    material("AGG-38", '3/8" Aggregate', "product", "aggregates", 1.5, 1.5, 1100, 80),
    material("S1", "S1 Sand", "product", "aggregates", 1.4, 1.6, 950, 80),
    material("WASTE", "Waste / Fines", "byproduct", "aggregates", 1.5, 1.6, 0, 0),
    material("BASECOURSE", "Base Course", "blended", "aggregates", 1.6, 1.8, 900, 50),
  ],
  materialCosts: [
    ["BOULDERS", 450],
    ["RCA", 200],
    ["G1", 650],
    ["AGG-34", 640],
    ["AGG-38", 630],
    ["S1", 520],
    ["WASTE", 0],
    ["BASECOURSE", 480],
  ].map(([code, standardCost]) => ({ code, standardCost })),
  designMixes: [
    {
      code: "BC-STD",
      name: "Base course (standard)",
      outputMaterial: "BASECOURSE",
      components: [
        { materialCode: "G1", percent: 30 },
        { materialCode: "AGG-34", percent: 25 },
        { materialCode: "S1", percent: 25 },
        { materialCode: "WASTE", percent: 20 },
      ],
      active: true,
    },
  ],
  suppliers: [party("SAMPLE-ROCK", "Sample Rock Supply", "Juan Santos", "0917 000 0000", "Rizal")],
  haulers: [party("SAMPLE-HAUL", "Sample Hauling Services", "Pedro Reyes", "0918 000 0000")],
  operators: [
    { code: "OP-SAMPLE-1", name: "Sample Operator One", active: true },
    { code: "OP-SAMPLE-2", name: "Sample Operator Two", active: true },
  ],
  trucks: [
    { plateNumber: "SMP 1001", haulerCode: "SAMPLE-HAUL", bodyVolume: 12, active: true },
    { plateNumber: "SMP 1002", haulerCode: "SAMPLE-HAUL", bodyVolume: 18, active: true },
  ],
  customers: [
    {
      ...party("SAMPLE-BUILD", "Sample Builders Inc.", "Maria Cruz", "0919 000 0000", "Pasig"),
      tin: "",
      creditTermsDays: 30,
      prices: { BASECOURSE: 880 },
    },
  ],
};
const snake = (record) =>
  Object.fromEntries(Object.entries(record).map(([k, v]) => [k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`), v]));

{
  const { count } = await service.from("materials").select("code", { count: "exact", head: true });
  if (!count) {
    const order = [
      "materials",
      "haulers",
      "operators",
      "suppliers",
      "customers",
      "materialCosts",
      "trucks",
      "designMixes",
    ];
    const items = order.flatMap((kind) => SAMPLE[kind].map((record) => ({ kind, record: snake(record) })));
    const saved = await call("import_master", { p_items: items, p_openings: [] });
    console.log(`Seeded ${saved} SAMPLE master records (illustrative values only).`);
  } else {
    console.log("Master data already present; skipped.");
  }
}

// ---------- optional SAMPLE activity: `npm run seed -- --activity` ----------
// Opening balances on 2026-10-31 and a month of November entries, to try closing and the MUR.
if (process.argv.includes("--activity")) {
  const { count } = await service.from("ledger").select("id", { count: "exact", head: true });
  if (!count) {
    const openings = [
      ["BOULDERS", 400],
      ["RCA", 120],
      ["G1", 150],
      ["AGG-34", 90],
      ["S1", 60],
      ["WASTE", 40],
    ].map(([materialCode, quantity]) => ({ materialCode, quantity, asOfDate: "2026-10-31" }));
    await call("import_master", { p_items: [], p_openings: openings });
    // A purchase order for the boulders, and a requisition slip from the batching plant.
    await call("save_purchase_order", {
      p: {
        poNumber: "PO-SAMPLE-001",
        supplierCode: "SAMPLE-ROCK",
        date: "2026-11-01",
        lines: [{ materialCode: "BOULDERS", quantity: 600 }],
        notes: "SAMPLE",
      },
    });
    const rsId = await call("save_requisition", {
      p: {
        docType: "RS",
        docNumber: "RS-SAMPLE-001",
        unitCode: "BATCHING",
        date: "2026-11-01",
        dateNeeded: "2026-11-30",
        requestedBy: "Sample Requester",
        approvedBy: "Sample Approver",
        lines: [{ materialCode: "G1", description: "Gravel G1", quantity: 200, unit: "cu.m" }],
        notes: "SAMPLE",
      },
    });
    const writes = [];
    for (let day = 2; day <= 28; day += 1) {
      const date = `2026-11-${String(day).padStart(2, "0")}`;
      const d = String(day).padStart(2, "0");
      writes.push([
        null,
        {
          type: "delivery",
          date,
          remarks: "",
          poNumber: "PO-SAMPLE-001",
          supplierCode: "SAMPLE-ROCK",
          qdrNumber: `D11${d}`,
          plateNumber: "RKS 3344",
          materialCode: "BOULDERS",
          quantity: 18,
        },
      ]);
      if (day % 2 === 0) {
        writes.push([
          null,
          {
            type: "feed",
            date,
            remarks: "",
            operatorCode: "OP-SAMPLE-1",
            equipment: "WL-1",
            materialCode: "BOULDERS",
            buckets: 20,
            bucketCapacity: 1.8,
            unitWeight: 1.6,
            quantity: 36,
            formNumber: `LBB-11${d}`,
            hours: [
              { slot: "07", buckets: 12, note: "" },
              { slot: "08", buckets: 8, note: "Crusher stopped 10 mins" },
            ],
          },
        ]);
        writes.push([
          null,
          {
            type: "production",
            date,
            remarks: "",
            operatorCode: "OP-SAMPLE-2",
            equipment: "WL-2",
            materialCode: "G1",
            buckets: 12,
            bucketCapacity: 1.5,
            unitWeight: 1.55,
            quantity: 18,
            formNumber: `LBA-11${d}`,
            hours: [
              { slot: "08", buckets: 7, note: "" },
              { slot: "09", buckets: 5, note: "" },
            ],
          },
        ]);
      }
      if (day % 3 === 0) {
        writes.push([
          null,
          {
            type: "issuance",
            date,
            remarks: "",
            requisitionId: rsId,
            docType: "RS",
            docNumber: "RS-SAMPLE-001",
            unitCode: "BATCHING",
            lineIndex: 0,
            materialCode: "G1",
            unit: "cu.m",
            issuedQty: 12,
            quantity: 12,
            tons: 18.6,
            unitWeight: 1.55,
            slipNumber: `RMP-0${5700 + day}`,
            plateNumber: "SMP 1001",
            driver: "Sample Driver",
            helper: "",
            addressProject: "Batching Plant",
            length: null,
            width: null,
            height: null,
            checkedBy: "MIC",
            approvedBy: "Prod'n Supv",
            receivedBy: "Sample Driver",
          },
        ]);
      }
    }
    writes.push([
      null,
      {
        type: "blending",
        date: "2026-11-20",
        remarks: "",
        operatorCode: "OP-SAMPLE-1",
        equipment: "",
        mixCode: "BC-STD",
        outputMaterial: "BASECOURSE",
        buckets: 10,
        bucketCapacity: 1.6,
        quantity: 16,
        components: [
          { materialCode: "G1", percent: 30, quantity: 4.8 },
          { materialCode: "AGG-34", percent: 25, quantity: 4 },
          { materialCode: "S1", percent: 25, quantity: 4 },
          { materialCode: "WASTE", percent: 20, quantity: 3.2 },
        ],
      },
    ]);
    writes.push([
      null,
      {
        type: "waste",
        date: "2026-11-21",
        remarks: "",
        operatorCode: "",
        materialCode: "WASTE",
        quantity: 5,
        estimated: true,
      },
    ]);
    for (const [, entry] of writes) {
      await call("record_entry", {
        p_id: crypto.randomUUID(),
        p_entry: entry,
        p_client_created_at: new Date().toISOString(),
      });
    }
    console.log(`Seeded ${openings.length} opening balances and ${writes.length} SAMPLE November entries.`);
  } else {
    console.log("The ledger already has entries; activity skipped.");
  }
}

// ---------- SAMPLE company settings (replace in Company settings) ----------
{
  const { data } = await service.from("company_settings").select("company_name").eq("id", 1).single();
  if (!data?.company_name) {
    await call("save_company_settings", {
      p: {
        company_name: "Sample Crushing Plant Co.",
        address: "Sample address, Philippines",
        tin: "000-000-000-000",
        phone: "",
        email: "",
        site_location: "Sample site",
        vat_enabled: false,
        vat_rate: 12,
        invoice_footer: "",
        mobile_automation_enabled: false,
      },
    });
    console.log("Seeded SAMPLE company settings.");
  }
}
