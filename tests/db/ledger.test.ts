import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PEOPLE, admin, as, ensureUsers, ok, refused, resetData, seed, seedMasters, seedProfiles } from "./helpers";

beforeAll(async () => {
  await ensureUsers();
});
beforeEach(async () => {
  resetData();
  await seedProfiles();
  await seedMasters();
});

const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date());

export const ENTRIES: Record<string, Record<string, unknown>> = {
  delivery: {
    type: "delivery",
    poNumber: "PO-1",
    supplierCode: "SUP",
    qdrNumber: "12345",
    plateNumber: "XYZ 999",
    materialCode: "BOULDERS",
    volumeMethod: "measure",
    length: 6,
    width: 2.5,
    height: 1.2,
    quantity: 18,
  },
  hauling: {
    type: "hauling",
    customerCode: "C1",
    customerPo: "PO-1",
    qdrNumber: "12346",
    haulerCode: "H1",
    truckId: "ABC1234",
    plateNumber: "ABC 1234",
    materialCode: "G1",
    truckVolume: 12,
    unitWeight: 1.6,
    weighbridgeTons: null,
    basis: "truck-volume",
    variance: 0,
    quantity: 12,
    salesOrderId: "",
  },
  feed: {
    type: "feed",
    operatorCode: "OP1",
    equipment: "WL-1",
    materialCode: "BOULDERS",
    buckets: 10,
    bucketCapacity: 1.5,
    unitWeight: 1.6,
    quantity: 15,
  },
  production: {
    type: "production",
    operatorCode: "OP1",
    equipment: "",
    materialCode: "G1",
    buckets: 10,
    bucketCapacity: 1.5,
    unitWeight: 1.6,
    quantity: 15,
  },
  waste: { type: "waste", operatorCode: "", materialCode: "WASTE", quantity: 3, estimated: true },
  blending: {
    type: "blending",
    operatorCode: "OP1",
    equipment: "",
    mixCode: "BC",
    outputMaterial: "BASECOURSE",
    buckets: 10,
    bucketCapacity: 1.5,
    quantity: 15,
    components: [
      { materialCode: "G1", percent: 80, quantity: 12 },
      { materialCode: "WASTE", percent: 20, quantity: 3 },
    ],
  },
};

const record = async (
  person: (typeof PEOPLE)[keyof typeof PEOPLE],
  entry: Record<string, unknown>,
  id = randomUUID(),
) =>
  (await as(person)).rpc("record_entry", {
    p_id: id,
    p_entry: { date: TODAY, remarks: "", ...entry },
    p_client_created_at: new Date().toISOString(),
  });

describe("field entries", () => {
  it("Staff can record every kind of field entry", async () => {
    for (const entry of Object.values(ENTRIES)) await ok(record(PEOPLE.carmela, entry));
    const { data } = await admin.from("ledger").select("type, created_by_name").order("type");
    expect(data?.map((r) => r.type)).toEqual(["blending", "delivery", "feed", "hauling", "production", "waste"]);
    expect(data?.every((r) => r.created_by_name === "carmela")).toBe(true);
  });

  it("are idempotent: the same entry sent twice (e.g. after a dropped connection) is saved once", async () => {
    const id = randomUUID();
    expect((await ok(record(PEOPLE.carmela, ENTRIES.delivery, id))).data).toBe("created");
    expect((await ok(record(PEOPLE.carmela, ENTRIES.delivery, id))).data).toBe("exists");
    expect((await admin.from("ledger").select("id")).data).toHaveLength(1);
  });

  it("the Auditor and deactivated users can't record entries", async () => {
    await refused(record(PEOPLE.mike, ENTRIES.delivery), /permission/);
    await refused(record(PEOPLE.formerAdmin, ENTRIES.feed), /active account/);
  });

  it("entries can't be changed or deleted", async () => {
    const id = randomUUID();
    await ok(record(PEOPLE.carmela, ENTRIES.delivery, id));
    const aries = await as(PEOPLE.aries);
    await refused(aries.from("ledger").update({ date: "2026-01-01" }).eq("id", id).select());
    await refused(aries.from("ledger").delete().eq("id", id).select());
    expect((await admin.from("ledger").select("id")).data).toHaveLength(1);
  });

  it("checks material types", async () => {
    await refused(record(PEOPLE.carmela, { ...ENTRIES.delivery, materialCode: "G1" }), /can't be used for deliveries/);
    await refused(record(PEOPLE.carmela, { ...ENTRIES.feed, materialCode: "G1" }), /crusher feed/);
    await refused(record(PEOPLE.carmela, { ...ENTRIES.hauling, materialCode: "BOULDERS" }), /hauling/);
    await refused(record(PEOPLE.carmela, { ...ENTRIES.production, materialCode: "BASECOURSE" }), /production/);
    await refused(record(PEOPLE.carmela, { ...ENTRIES.waste, materialCode: "G1" }), /waste/);
  });

  it("checks references and values", async () => {
    await refused(record(PEOPLE.carmela, { ...ENTRIES.delivery, supplierCode: "NOPE" }), /supplier doesn.t match/);
    await refused(record(PEOPLE.carmela, { ...ENTRIES.hauling, haulerCode: "H2" }), /hauler doesn't match/);
    await refused(record(PEOPLE.carmela, { ...ENTRIES.feed, operatorCode: "NOPE" }), /Operator/);
    await refused(record(PEOPLE.carmela, { ...ENTRIES.feed, buckets: 0 }), /greater than 0/);
    await refused(record(PEOPLE.carmela, { ...ENTRIES.delivery, qdrNumber: " " }), /Q.DR# is required/);
    await refused(record(PEOPLE.carmela, { ...ENTRIES.delivery, date: "01/12/2026" }), /YYYY-MM-DD/);
    await refused(record(PEOPLE.carmela, { ...ENTRIES.delivery, date: "2026-02-30" }), /real date/);
    await refused(record(PEOPLE.carmela, { ...ENTRIES.waste, estimated: false }), /estimates/);
    await refused(record(PEOPLE.carmela, { ...ENTRIES.blending, outputMaterial: "G1" }), /output material/);
    await refused(record(PEOPLE.carmela, { ...ENTRIES.delivery, type: "opening" }), /Unknown entry type/);
  });

  it("works blend components out from the design mix, ignoring what the device sent", async () => {
    const id = randomUUID();
    await ok(
      record(
        PEOPLE.carmela,
        {
          ...ENTRIES.blending,
          components: [
            { materialCode: "BOULDERS", quantity: -1000000 },
            { materialCode: "NOT_A_MATERIAL", quantity: 1 },
          ],
        },
        id,
      ),
    );
    const { data } = await admin.from("ledger").select("entry").eq("id", id).single();
    expect(data?.entry.components).toEqual([
      { materialCode: "G1", percent: 80, quantity: 12 },
      { materialCode: "WASTE", percent: 20, quantity: 3 },
    ]);
  });

  it("checks quantities against their factors and master data", async () => {
    const c = PEOPLE.carmela;
    await refused(record(c, { ...ENTRIES.hauling, quantity: 0.0001 }), /doesn't match/);
    await refused(record(c, { ...ENTRIES.hauling, truckVolume: 99, quantity: 99 }), /body volume has changed/);
    await refused(record(c, { ...ENTRIES.hauling, unitWeight: 99 }), /unit weight/);
    await refused(record(c, { ...ENTRIES.hauling, weighbridgeTons: 16, basis: "weighbridge", quantity: 12 }), /match/);
    await ok(record(c, { ...ENTRIES.hauling, weighbridgeTons: 16, basis: "weighbridge", quantity: 10, variance: -2 }));
    await refused(record(c, { ...ENTRIES.feed, quantity: 1e300 }), /too large/);
    await refused(record(c, { ...ENTRIES.feed, quantity: 16 }), /doesn't match/);
    await refused(record(c, { ...ENTRIES.production, bucketCapacity: 3, quantity: 30 }), /bucket capacity/);
    await refused(record(c, { ...ENTRIES.blending, buckets: 20 }), /doesn't match/);
    await refused(record(c, { ...ENTRIES.delivery, length: 1e7 }), /too large/);
    await refused(record(c, { ...ENTRIES.delivery, quantity: 99 }), /doesn't match|must match/);
    const { volumeMethod: _m, length: _l, width: _w, height: _h, ...typedOnly } = ENTRIES.delivery;
    await refused(record(c, { ...typedOnly, quantity: 99999 }), /LxWxH or weighbridge/);
  });

  it("still accepts an entry whose truck was deactivated after it was typed offline", async () => {
    await admin.from("trucks").update({ active: false }).eq("id", "ABC1234");
    await ok(record(PEOPLE.carmela, ENTRIES.hauling));
  });

  it("refuses entries dated in a closed month", async () => {
    await seed("periods", { month: "2026-10", status: "closed" });
    await refused(record(PEOPLE.carmela, { ...ENTRIES.delivery, date: "2026-10-15" }), /closed/);
  });

  it("refuses entries backdated before the last closed month, even with no period row", async () => {
    await seed("periods", { month: "2026-10", status: "closed" });
    await refused(record(PEOPLE.carmela, { ...ENTRIES.delivery, date: "2025-06-15" }), /closed/);
    await refused(record(PEOPLE.carmela, { ...ENTRIES.delivery, date: "1900-01-01" }), /too far in the past/);
  });

  it("a haul links only to a sales order of the same customer", async () => {
    await seed("sales_orders", {
      id: "11111111-1111-4111-8111-111111111111",
      seq: 1,
      so_number: "SO-000001",
      customer_code: "C1",
      date: TODAY,
      lines: [{ materialCode: "G1", orderedQty: 50, unitPrice: 1100 }],
    });
    const orderId = "11111111-1111-4111-8111-111111111111";
    await ok(record(PEOPLE.carmela, { ...ENTRIES.hauling, salesOrderId: orderId }));
    await refused(
      record(PEOPLE.carmela, { ...ENTRIES.hauling, customerCode: "C2", qdrNumber: "X2", salesOrderId: orderId }),
      /another customer/,
    );
  });
});
