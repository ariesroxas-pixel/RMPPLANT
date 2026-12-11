import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ENTRIES } from "./ledger.test";
import { PEOPLE, PO_ID, admin, as, ensureUsers, ok, refused, resetData, seedMasters, seedProfiles } from "./helpers";

beforeAll(async () => {
  await ensureUsers();
});
beforeEach(async () => {
  resetData();
  await seedProfiles();
  await seedMasters();
});

const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date());
type Who = (typeof PEOPLE)[keyof typeof PEOPLE];

const record = async (person: Who, entry: Record<string, unknown>, id = randomUUID()) =>
  (await as(person)).rpc("record_entry", {
    p_id: id,
    p_entry: { date: TODAY, remarks: "", ...entry },
    p_client_created_at: new Date().toISOString(),
  });

describe("purchase orders (receiving)", () => {
  const po = (extra: Record<string, unknown> = {}) => ({
    poNumber: "po 2026-001",
    supplierCode: "SUP",
    date: TODAY,
    lines: [{ materialCode: "BOULDERS", quantity: 500 }],
    notes: "",
    ...extra,
  });

  it("Staff encode POs (number normalised, unique); the Auditor can't", async () => {
    await ok((await as(PEOPLE.carmela)).rpc("save_purchase_order", { p: po() }));
    const { data } = await admin.from("purchase_orders").select("po_number").eq("po_number", "PO 2026-001").single();
    expect(data?.po_number).toBe("PO 2026-001");
    await refused((await as(PEOPLE.carmela)).rpc("save_purchase_order", { p: po() }), /already exists/);
    await refused((await as(PEOPLE.mike)).rpc("save_purchase_order", { p: po({ poNumber: "X" }) }), /permission/);
    await refused(
      (await as(PEOPLE.carmela)).rpc("save_purchase_order", {
        p: po({ poNumber: "Y", lines: [{ materialCode: "G1", quantity: 1 }] }),
      }),
      /can't be used for a purchase order/,
    );
  });

  it("deliveries need an open PO of the same supplier with that material", async () => {
    const c = PEOPLE.carmela;
    await ok(record(c, ENTRIES.delivery));
    await refused(record(c, { ...ENTRIES.delivery, poNumber: "NOPE" }), /doesn't exist/);
    const { data } = await admin.from("ledger").select("po_id").eq("type", "delivery").single();
    expect(data?.po_id).toBe(PO_ID);
    await ok((await as(PEOPLE.erwin)).rpc("set_purchase_order_status", { p_id: PO_ID, p_status: "closed" }));
    await refused(record(c, ENTRIES.delivery), /is closed/);
    await refused(
      (await as(PEOPLE.erwin)).rpc("set_purchase_order_status", { p_id: PO_ID, p_status: "cancelled" }),
      /needs Admin approval/,
    );
  });

  it("a PO can't drop a material that was already delivered against it", async () => {
    await ok(record(PEOPLE.carmela, ENTRIES.delivery));
    await admin.from("materials").insert({
      ...(await admin.from("materials").select("*").eq("code", "BOULDERS").single()).data,
      code: "RCA",
      name: "RCA",
    });
    await refused(
      (await as(PEOPLE.erwin)).rpc("save_purchase_order", {
        p: {
          id: PO_ID,
          poNumber: "PO-1",
          supplierCode: "SUP",
          date: TODAY,
          lines: [{ materialCode: "RCA", quantity: 5 }],
        },
      }),
      /need Admin approval/,
    );
    await refused(
      (await as(PEOPLE.carmela)).rpc("save_purchase_order", {
        p: {
          id: PO_ID,
          poNumber: "PO-1",
          supplierCode: "SUP",
          date: TODAY,
          lines: [{ materialCode: "BOULDERS", quantity: 5 }],
        },
      }),
      /need Admin approval/,
    );
  });
});

describe("production", () => {
  it("hauling to the crusher (feed) needs no operator", async () => {
    await ok(record(PEOPLE.carmela, { ...ENTRIES.feed, operatorCode: "", equipment: "" }));
    await refused(record(PEOPLE.carmela, { ...ENTRIES.production, operatorCode: "" }), /Operator/);
  });

  it("Mobile Automation: tonnes converted with the unit weight", async () => {
    const tonnes = { ...ENTRIES.production, method: "tonnes", tons: 24, buckets: null, bucketCapacity: null };
    await ok(record(PEOPLE.carmela, { ...tonnes, quantity: 15 }));
    await refused(record(PEOPLE.carmela, { ...tonnes, quantity: 20 }), /doesn't match/);
    await refused(record(PEOPLE.carmela, { ...tonnes, method: "magic" }), /method/);
  });

  it("only an Admin changes conversion factors", async () => {
    const material = (await admin.from("materials").select("*").eq("code", "G1").single()).data;
    const changed = { ...material, bucket_capacity: 2 };
    delete changed.created_at;
    delete changed.updated_at;
    await admin
      .from("profiles")
      .update({ roles: ["manager"] })
      .eq("display_name", "erwin");
    await refused(
      (await as(PEOPLE.erwin)).rpc("save_master", { p_kind: "materials", p_record: changed }),
      /Only an Admin/,
    );
    await ok(
      (await as(PEOPLE.erwin)).rpc("save_master", {
        p_kind: "materials",
        p_record: { ...material, critical_level: 20, created_at: undefined, updated_at: undefined },
      }),
    );
    await ok((await as(PEOPLE.aries)).rpc("save_master", { p_kind: "materials", p_record: changed }));
  });
});

describe("issuance", () => {
  const rs = (extra: Record<string, unknown> = {}) => ({
    docType: "RS",
    docNumber: "rs-100",
    unitCode: "BATCHING",
    date: TODAY,
    dateNeeded: TODAY,
    requestedBy: "Juan",
    approvedBy: "Pedro",
    lines: [
      { materialCode: "G1", description: "3/4 gravel", quantity: 20, unit: "cu.m" },
      { materialCode: "G1", description: "by weight", quantity: 16, unit: "ton" },
    ],
    notes: "",
    ...extra,
  });
  const issue = (requisitionId: string, extra: Record<string, unknown> = {}) => ({
    type: "issuance",
    requisitionId,
    docType: "RS",
    docNumber: "RS-100",
    unitCode: "BATCHING",
    lineIndex: 0,
    materialCode: "G1",
    unit: "cu.m",
    issuedQty: 12,
    quantity: 12,
    slipNumber: "",
    plateNumber: "",
    receivedBy: "",
    ...extra,
  });

  it("partial withdrawals until the RS is fully issued; never more", async () => {
    const c = PEOPLE.carmela;
    const id = (await ok((await as(c)).rpc("save_requisition", { p: rs() }))).data as string;
    await ok(record(c, issue(id)));
    await refused(record(c, issue(id, { issuedQty: 9, quantity: 9 })), /Only 8 cu.m/);
    await ok(record(c, issue(id, { issuedQty: 8, quantity: 8 })));
    // tonnes: 16 t / 1.6 = 10 cu.m out of stock
    await ok(record(c, issue(id, { lineIndex: 1, unit: "ton", issuedQty: 16, quantity: 10, unitWeight: 1.6 })));
    await refused(record(c, issue(id, { lineIndex: 1, unit: "cu.m" })), /has changed/);
    const { data } = await admin.from("ledger").select("material_code, requisition_id").eq("type", "issuance");
    expect(data).toHaveLength(3);
  });

  it("RS/PO rules: unique per type, Staff create, only leads edit or close", async () => {
    const id = (await ok((await as(PEOPLE.carmela)).rpc("save_requisition", { p: rs() }))).data as string;
    await refused((await as(PEOPLE.carmela)).rpc("save_requisition", { p: rs() }), /already exists/);
    await ok((await as(PEOPLE.carmela)).rpc("save_requisition", { p: rs({ docType: "PO", unitCode: "SITE1" }) }));
    await refused(
      (await as(PEOPLE.carmela)).rpc("save_requisition", { p: rs({ docType: "PO", docNumber: "P-9" }) }),
      /PO is for a project site/,
    );
    await refused(
      (await as(PEOPLE.carmela)).rpc("save_requisition", { p: rs({ docNumber: "R-9", unitCode: "SITE1" }) }),
      /RS is for a plant/,
    );
    await refused((await as(PEOPLE.carmela)).rpc("save_requisition", { p: rs({ id }) }), /need Admin approval/);
    await ok(record(PEOPLE.carmela, issue(id)));
    await refused(
      (await as(PEOPLE.erwin)).rpc("save_requisition", {
        p: rs({ id, lines: [{ materialCode: "G1", description: "", quantity: 5, unit: "cu.m" }] }),
      }),
      /need Admin approval/,
    );
    await refused(
      (await as(PEOPLE.erwin)).rpc("set_requisition_status", { p_id: id, p_status: "cancelled" }),
      /needs Admin approval/,
    );
    await ok((await as(PEOPLE.erwin)).rpc("set_requisition_status", { p_id: id, p_status: "closed" }));
    await refused(record(PEOPLE.carmela, issue(id)), /is closed/);
    // Boulders are on the withdrawal slip, so they can be requested too.
    await ok(
      (await as(PEOPLE.carmela)).rpc("save_requisition", {
        p: rs({ docNumber: "X", lines: [{ materialCode: "BOULDERS", description: "", quantity: 1, unit: "cu.m" }] }),
      }),
    );
  });

  it("F-IM-2.1b withdrawal slip: tonnes → cu.m by the unit weight; a WS No. is used once", async () => {
    const c = PEOPLE.carmela;
    const id = (await ok((await as(c)).rpc("save_requisition", { p: rs() }))).data as string;
    const slip = (extra: Record<string, unknown> = {}) =>
      issue(id, {
        slipNumber: "rmp-05701",
        tons: 8,
        unitWeight: 1.6,
        issuedQty: 5,
        quantity: 5,
        driver: "Driver",
        helper: "",
        addressProject: "Batching Plant",
        length: 4,
        width: 2.2,
        height: 0.6,
        checkedBy: "MIC",
        approvedBy: "Prod'n Supv",
        receivedBy: "Driver",
        ...extra,
      });
    await refused(record(c, slip({ quantity: 6, issuedQty: 6 })), /doesn't match/);
    await refused(record(c, slip({ unitWeight: 1.5 })), /unit weight/);
    await refused(record(c, slip({ length: -1 })), /Length/);
    await ok(record(c, slip()));
    const { data } = await admin.from("ledger").select("entry").eq("type", "issuance").single();
    expect(data?.entry.slipNumber).toBe("RMP-05701");
    await refused(record(c, slip({ slipNumber: "RMP-05701 " })), /WS No. RMP-05701 is already encoded/);
    // A line in tonnes keeps its balance in tonnes.
    await ok(record(c, slip({ slipNumber: "RMP-05702", lineIndex: 1, unit: "ton", issuedQty: 8 })));
    await refused(
      record(c, slip({ slipNumber: "RMP-05703", lineIndex: 1, unit: "ton", tons: 9, issuedQty: 9, quantity: 5.625 })),
      /Only 8 ton/,
    );
  });
});

describe("coded loader bucket forms", () => {
  const hours = [
    { slot: "07", buckets: 6, note: "" },
    { slot: "08", buckets: 4, note: "Crusher jammed 15 mins" },
  ];

  it("F-PR-3.3 LBB#: the total must match the hourly counts; a form is encoded once", async () => {
    const c = PEOPLE.carmela;
    const lbb = (extra: Record<string, unknown> = {}) => ({ ...ENTRIES.feed, formNumber: "lbb-001", hours, ...extra });
    await refused(record(c, lbb({ buckets: 11, quantity: 16.5 })), /doesn't match the hourly counts/);
    await refused(record(c, lbb({ hours: [...hours, { slot: "07", buckets: 0, note: "" }] })), /only once/);
    await refused(record(c, lbb({ hours: [{ slot: "24", buckets: 10, note: "" }] })), /Unknown hour/);
    await ok(record(c, lbb()));
    const { data } = await admin.from("ledger").select("entry").eq("type", "feed").single();
    expect(data?.entry.formNumber).toBe("LBB-001");
    await refused(record(c, lbb({ formNumber: "LBB-001" })), /LBB# LBB-001 is already encoded/);
  });

  it("F-PR-3.4 LBA#: one entry per material under the same form number", async () => {
    const c = PEOPLE.carmela;
    const lba = (extra: Record<string, unknown> = {}) => ({
      ...ENTRIES.production,
      formNumber: "LBA-001",
      hours,
      ...extra,
    });
    await ok(record(c, lba()));
    await refused(record(c, lba()), /G1 on LBA# LBA-001 is already encoded/);
    await ok(record(c, lba({ materialCode: "WASTE" })));
    await refused(
      record(c, lba({ formNumber: "LBA-002", method: "tonnes", tons: 24, buckets: null, bucketCapacity: null })),
      /same measure/,
    );
  });
});

describe("optional conversion factors; the encoder chooses buckets or tonnes", () => {
  const hours = [
    { slot: "07", tons: 9, note: "" },
    { slot: "08", tons: 7, note: "" },
  ];
  const tonnesForm = (extra: Record<string, unknown> = {}) => ({
    ...ENTRIES.feed,
    formNumber: "LBB-T1",
    method: "tonnes",
    buckets: null,
    bucketCapacity: null,
    tons: 16,
    quantity: 10,
    hours,
    ...extra,
  });

  it("LBB# in tonnes: tonnes ÷ unit weight; hours in tonnes must add up", async () => {
    const c = PEOPLE.carmela;
    await refused(record(c, tonnesForm({ tons: 17, quantity: 10.625 })), /tonnes don't match/);
    await refused(
      record(c, tonnesForm({ hours: [{ slot: "07", buckets: 16, note: "" }] })),
      /same measure|don't match/,
    );
    await ok(record(c, tonnesForm()));
  });

  it("a material without a factor can be encoded only in the other measure", async () => {
    const c = PEOPLE.carmela;
    // Only an Admin clears a factor.
    const { data: g1 } = await admin.from("materials").select("*").eq("code", "BOULDERS").single();
    await refused(
      (await as(PEOPLE.billingOnly)).rpc("save_master", {
        p_kind: "materials",
        p_record: { ...g1, unit_weight: null },
      }),
      /permission|selling price/,
    );
    await ok(
      (await as(PEOPLE.aries)).rpc("save_master", { p_kind: "materials", p_record: { ...g1, unit_weight: null } }),
    );
    await refused(record(c, tonnesForm({ unitWeight: null })), /has no unit weight/);
    // Buckets still work; the entry carries no unit weight.
    await refused(record(c, { ...ENTRIES.feed, formNumber: "LBB-B1" }), /unit weight .* has changed/);
    await ok(record(c, { ...ENTRIES.feed, formNumber: "LBB-B1", unitWeight: null }));
    await ok(
      (await as(PEOPLE.aries)).rpc("save_master", {
        p_kind: "materials",
        p_record: { ...g1, unit_weight: 1.6, bucket_capacity: null },
      }),
    );
    await refused(record(c, { ...ENTRIES.feed, formNumber: "LBB-B2" }), /has no bucket capacity/);
    await ok(record(c, tonnesForm({ formNumber: "LBB-T2" })));
  });

  it("withdrawal slip in loader buckets: buckets × bucket capacity", async () => {
    const c = PEOPLE.carmela;
    const id = (
      await ok(
        (await as(c)).rpc("save_requisition", {
          p: {
            docType: "RS",
            docNumber: "RS-B",
            unitCode: "BATCHING",
            date: TODAY,
            lines: [
              { materialCode: "G1", description: "", quantity: 20, unit: "cu.m" },
              { materialCode: "G1", description: "", quantity: 30, unit: "ton" },
            ],
          },
        }),
      )
    ).data as string;
    const slip = (extra: Record<string, unknown>) => ({
      type: "issuance",
      requisitionId: id,
      docType: "RS",
      docNumber: "RS-B",
      unitCode: "BATCHING",
      lineIndex: 0,
      materialCode: "G1",
      unit: "cu.m",
      method: "buckets",
      buckets: 4,
      bucketCapacity: 1.5,
      issuedQty: 6,
      quantity: 6,
      slipNumber: "WS-B1",
      plateNumber: "",
      receivedBy: "",
      ...extra,
    });
    await refused(record(c, slip({ bucketCapacity: 2, issuedQty: 8, quantity: 8 })), /bucket capacity/);
    await refused(record(c, slip({ quantity: 7, issuedQty: 7 })), /doesn't match/);
    await ok(record(c, slip({})));
    // A ton line: 6 cu.m × 1.6 = 9.6 t off the RS.
    await ok(record(c, slip({ slipNumber: "WS-B2", lineIndex: 1, unit: "ton", issuedQty: 9.6, unitWeight: 1.6 })));
    await refused(record(c, slip({ slipNumber: "WS-B3", method: "litres" })), /Unknown measuring method/);
  });
});
