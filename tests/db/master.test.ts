import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  MATERIAL,
  PEOPLE,
  admin,
  as,
  ensureUsers,
  hidden,
  ok,
  refused,
  resetData,
  seed,
  seedMasters,
  seedProfiles,
} from "./helpers";

beforeAll(async () => {
  await ensureUsers();
});
beforeEach(async () => {
  resetData();
  await seedProfiles();
});

const save = async (person: (typeof PEOPLE)[keyof typeof PEOPLE], kind: string, record: Record<string, unknown>) =>
  (await as(person)).rpc("save_master", { p_kind: kind, p_record: record });

describe("materials and costs", () => {
  it("Admin/Manager create materials, audited; IC, Staff and Auditor can't", async () => {
    await ok(save(PEOPLE.aries, "materials", MATERIAL("G1", "product")));
    for (const p of [PEOPLE.icOnly, PEOPLE.carmela, PEOPLE.mike]) {
      await refused(save(p, "materials", MATERIAL("G2", "product")), /permission/);
    }
    const { data } = await admin.from("audit_logs").select("action, entity_id");
    expect(data).toEqual([{ action: "material.create", entity_id: "G1" }]);
  });

  it("validates fields", async () => {
    await refused(save(PEOPLE.aries, "materials", MATERIAL("G1", "product", { bucket_capacity: 0 })));
    await refused(save(PEOPLE.aries, "materials", MATERIAL("G1", "gold")));
    await refused(save(PEOPLE.aries, "materials", MATERIAL('3/4"', "product")));
  });

  it("Billing may change only the selling price", async () => {
    await seed("materials", MATERIAL("G1", "product"));
    await ok(save(PEOPLE.billingOnly, "materials", MATERIAL("G1", "product", { selling_price: 1300 })));
    await refused(
      save(PEOPLE.billingOnly, "materials", MATERIAL("G1", "product", { unit_weight: 2 })),
      /selling price only/,
    );
    await refused(save(PEOPLE.billingOnly, "materials", MATERIAL("NEW", "product")), /selling price only/);
  });

  it("standard costs are hidden from Staff and the Auditor", async () => {
    await seedMasters();
    await hidden((await as(PEOPLE.carmela)).from("material_costs").select("*"));
    await hidden((await as(PEOPLE.mike)).from("material_costs").select("*"));
    expect((await (await as(PEOPLE.erwin)).from("material_costs").select("*")).data).toHaveLength(1);
    expect((await (await as(PEOPLE.carmela)).from("materials").select("code")).data).toHaveLength(4);
  });

  it("costs need an existing material and Admin/Manager", async () => {
    await seed("materials", MATERIAL("G1", "product"));
    await ok(save(PEOPLE.aries, "materialCosts", { code: "G1", standard_cost: 700 }));
    await refused(save(PEOPLE.icOnly, "materialCosts", { code: "G1", standard_cost: 1 }));
    await refused(save(PEOPLE.aries, "materialCosts", { code: "NOPE", standard_cost: 1 }));
  });
});

describe("design mixes", () => {
  beforeEach(async () => {
    await seed("materials", [
      MATERIAL("G1", "product"),
      MATERIAL("WASTE", "byproduct"),
      MATERIAL("BC", "blended"),
      MATERIAL("BOULDERS", "raw"),
    ]);
  });
  const mix = (components: { materialCode: string; percent: number }[], extra = {}) => ({
    code: "BC-A",
    name: "Mix A",
    output_material: "BC",
    components,
    active: true,
    ...extra,
  });

  it("checks the recipe: 100%, products only, blended output", async () => {
    await refused(
      save(PEOPLE.aries, "designMixes", mix([{ materialCode: "G1", percent: 90 }])),
      /add up to 100 \(now 90/,
    );
    await refused(
      save(PEOPLE.aries, "designMixes", mix([{ materialCode: "BOULDERS", percent: 100 }])),
      /can't be used for blending/,
    );
    await refused(
      save(PEOPLE.aries, "designMixes", mix([{ materialCode: "G1", percent: 100 }], { output_material: "G1" })),
    );
    await ok(
      save(
        PEOPLE.aries,
        "designMixes",
        mix([
          { materialCode: "G1", percent: 75 },
          { materialCode: "WASTE", percent: 25 },
        ]),
      ),
    );
  });

  it("keeps the recipe once saved; the name and status can change", async () => {
    const recipe = [
      { materialCode: "G1", percent: 75 },
      { materialCode: "WASTE", percent: 25 },
    ];
    await ok(save(PEOPLE.aries, "designMixes", mix(recipe)));
    await ok(save(PEOPLE.aries, "designMixes", mix(recipe, { name: "Renamed", active: false })));
    await refused(
      save(PEOPLE.aries, "designMixes", mix([{ materialCode: "G1", percent: 100 }])),
      /Recipes can't change/,
    );
  });
});

describe("suppliers, haulers, operators, trucks, customers", () => {
  it("the Inventory Controller manages suppliers, haulers, operators and trucks", async () => {
    await ok(save(PEOPLE.icOnly, "haulers", { code: "JMT", name: "JMT Trucking" }));
    await ok(save(PEOPLE.icOnly, "operators", { code: "OP1", name: "Juan" }));
    await ok(
      save(PEOPLE.icOnly, "trucks", { plate_number: " abc  1234 ", hauler_code: "JMT", body_volume: 12, active: true }),
    );
    const { data } = await admin.from("trucks").select("id, plate_number").single();
    expect(data).toEqual({ id: "ABC1234", plate_number: "ABC 1234" });
    await refused(save(PEOPLE.icOnly, "trucks", { plate_number: "XYZ 9", hauler_code: "NOPE", body_volume: 12 }));
    await refused(save(PEOPLE.carmela, "suppliers", { code: "S1", name: "S" }), /permission/);
  });

  it("Billing manages customers; credit terms are whole days", async () => {
    const customer = { code: "ACME", name: "Acme", credit_terms_days: 30, prices: { G1: 1150 }, active: true };
    await ok(save(PEOPLE.billingOnly, "customers", customer));
    await refused(save(PEOPLE.billingOnly, "customers", { ...customer, credit_terms_days: 7.5 }));
    await refused(save(PEOPLE.carmela, "customers", { ...customer, code: "X" }), /permission/);
  });
});

describe("Excel import", () => {
  it("is all-or-nothing: one bad row and nothing is saved", async () => {
    const aries = await as(PEOPLE.aries);
    await refused(
      aries.rpc("import_master", {
        p_items: [
          { kind: "materials", record: MATERIAL("G1", "product") },
          { kind: "materials", record: MATERIAL("BAD", "product", { unit_weight: -1 }) },
        ],
        p_openings: [],
      }),
    );
    expect((await admin.from("materials").select("code")).data).toEqual([]);
  });

  it("imports materials, costs and opening balances (Admin only for openings, once per material)", async () => {
    const items = [
      { kind: "materials", record: MATERIAL("G1", "product") },
      { kind: "materialCosts", record: { code: "G1", standard_cost: 650 } },
    ];
    const openings = [{ materialCode: "G1", quantity: 120.5, asOfDate: "2026-11-30" }];
    await refused(
      (await as(PEOPLE.billingOnly)).rpc("import_master", { p_items: items, p_openings: [] }),
      /permission/,
    );
    expect(
      (await ok((await as(PEOPLE.aries)).rpc("import_master", { p_items: items, p_openings: openings }))).data,
    ).toBe(3);
    await refused(
      (await as(PEOPLE.aries)).rpc("import_master", { p_items: [], p_openings: openings }),
      /already has an opening balance/,
    );
    const { data } = await admin.from("ledger").select("type, material_code, entry").single();
    expect(data).toMatchObject({ type: "opening", material_code: "G1", entry: { quantity: 120.5 } });
  });
});
