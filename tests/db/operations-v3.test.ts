import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ENTRIES } from "./ledger.test";
import { PEOPLE, admin, as, ensureUsers, ok, refused, resetData, seedMasters, seedProfiles } from "./helpers";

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
const entryOf = async (id: string) =>
  (await admin.from("ledger").select("entry").eq("id", id).single()).data?.entry as Record<string, unknown>;
const hours = [{ slot: "07", buckets: 10, note: "" }];

describe("automatic series", () => {
  it("LBB# and LBA# are numbered by the system; one LBA# per form", async () => {
    const c = PEOPLE.carmela;
    const a = randomUUID();
    await ok(record(c, { ...ENTRIES.feed, formNumber: "", hours }, a));
    expect((await entryOf(a)).formNumber).toMatch(/^LBB-\d{6}$/);
    const group = randomUUID();
    const g1 = randomUUID();
    const w = randomUUID();
    await ok(record(c, { ...ENTRIES.production, formNumber: "", formGroup: group, hours }, g1));
    await ok(record(c, { ...ENTRIES.production, materialCode: "WASTE", formNumber: "", formGroup: group, hours }, w));
    const n = (await entryOf(g1)).formNumber;
    expect(n).toMatch(/^LBA-\d{6}$/);
    expect((await entryOf(w)).formNumber).toBe(n);
  });

  it("an LBA# form of day's totals (no hourly counts) still gets one LBA# per form", async () => {
    const c = PEOPLE.carmela;
    const group = randomUUID();
    const g1 = randomUUID();
    const s1 = randomUUID();
    await ok(record(c, { ...ENTRIES.production, formNumber: "", formGroup: group }, g1));
    await ok(record(c, { ...ENTRIES.production, materialCode: "WASTE", formNumber: "", formGroup: group }, s1));
    const n = (await entryOf(g1)).formNumber;
    expect(n).toMatch(/^LBA-\d{6}$/);
    expect((await entryOf(s1)).formNumber).toBe(n);
    expect((await entryOf(g1)).hours).toBeUndefined();
  });

  it("adjustments get an ADJ number that reaches the ledger", async () => {
    const id = (
      await ok(
        (await as(PEOPLE.icOnly)).rpc("submit_adjustment_request", {
          p: { kind: "adjustment", mode: "change", materialCode: "G1", quantity: 5, reason: "survey", notes: "" },
        }),
      )
    ).data as string;
    const { data: req } = await admin.from("adjustment_requests").select("number").eq("id", id).single();
    expect(req?.number).toMatch(/^ADJ-\d{6}$/);
    await ok(
      (await as(PEOPLE.aries)).rpc("decide_adjustment_request", { p_id: id, p_decision: "approved", p_note: "" }),
    );
    const { data } = await admin.from("ledger").select("entry").eq("type", "adjustment").single();
    expect(data?.entry.adjustmentNumber).toBe(req?.number);
  });
});

describe("LxWxH and weighbridge", () => {
  it("a delivery by LxWxH or by weighbridge must match its cu.m", async () => {
    const c = PEOPLE.carmela;
    const d = { ...ENTRIES.delivery, volumeMethod: "measure", length: 6, width: 2.5, height: 1.2, quantity: 18 };
    await refused(record(c, { ...d, quantity: 20 }), /doesn't match/);
    await ok(record(c, d));
    const wb = {
      ...ENTRIES.delivery,
      qdrNumber: "777",
      volumeMethod: "weighbridge",
      emptyWeight: 10,
      loadedWeight: 38.8,
      netWeight: 28.8,
      unitWeight: 1.6,
      quantity: 18,
    };
    await refused(record(c, { ...wb, netWeight: 30 }), /minus the empty truck/);
    await refused(record(c, { ...wb, loadedWeight: 9, netWeight: -1 }), /more than the empty truck/);
    await ok(record(c, wb));
    await refused(record(c, { ...wb, volumeMethod: "guess" }), /LxWxH or weighbridge/);
  });

  it("a withdrawal slip by weighbridge takes tonnes off a ton line; WS No. is automatic", async () => {
    const c = PEOPLE.carmela;
    const rs = (
      await ok(
        (await as(c)).rpc("save_requisition", {
          p: {
            docType: "RS",
            docNumber: "RS-5",
            unitCode: "BATCHING",
            date: TODAY,
            project: "  Batching plant, Bigben compound ",
            lines: [{ materialCode: "G1", description: "", quantity: 40, unit: "ton" }],
          },
        }),
      )
    ).data as string;
    const { data: saved } = await admin.from("requisitions").select("project").eq("id", rs).single();
    expect(saved?.project).toBe("Batching plant, Bigben compound");
    const ws = {
      type: "issuance",
      requisitionId: rs,
      docType: "RS",
      docNumber: "RS-5",
      unitCode: "BATCHING",
      lineIndex: 0,
      materialCode: "G1",
      unit: "ton",
      issuedQty: 16,
      unitWeight: 1.6,
      quantity: 10,
      slipNumber: "",
      plateNumber: "",
      receivedBy: "",
      volumeMethod: "weighbridge",
      emptyWeight: 12,
      loadedWeight: 28,
      netWeight: 16,
    };
    const id = randomUUID();
    await ok(record(c, ws, id));
    const e = await entryOf(id);
    expect(e.slipNumber).toMatch(/^WS-\d{6}$/);
    expect(e).toMatchObject({ method: "tonnes", tons: 16 });
    // LxWxH: 2 × 2 × 2.5 = 10 cu.m = 16 t
    await ok(
      record(c, {
        ...ws,
        volumeMethod: "measure",
        length: 2,
        width: 2,
        height: 2.5,
        emptyWeight: undefined,
        loadedWeight: undefined,
        netWeight: undefined,
      }),
    );
    await refused(record(c, ws), /Only 8 ton/);
  });

  it("a refused entry doesn't use up a number; a delivery must say how it was measured", async () => {
    const c = PEOPLE.carmela;
    const lbb = { ...ENTRIES.feed, formNumber: "", hours };
    const first = randomUUID();
    await ok(record(c, lbb, first));
    await refused(record(c, { ...lbb, operatorCode: "NOPE" }), /operator/i);
    await refused(record(c, { ...lbb, operatorCode: "NOPE" }), /operator/i);
    const second = randomUUID();
    await ok(record(c, lbb, second));
    const n = async (id: string) => Number(String((await entryOf(id)).formNumber).slice(4));
    expect(await n(second)).toBe((await n(first)) + 1);

    const { volumeMethod: _m, length: _l, width: _w, height: _h, ...typed } = ENTRIES.delivery;
    await refused(record(c, { ...typed, quantity: 500 }), /LxWxH or weighbridge/);
  });
});

describe("purchase orders and announcements", () => {
  it("PO lines keep a price per item and the PO its RS# reference", async () => {
    await ok(
      (await as(PEOPLE.carmela)).rpc("save_purchase_order", {
        p: {
          poNumber: "PO-9",
          supplierCode: "SUP",
          date: TODAY,
          rsReference: "rs 41917",
          lines: [{ materialCode: "BOULDERS", quantity: 100, unitPrice: 450.555 }],
        },
      }),
    );
    const { data } = await admin.from("purchase_orders").select("lines, rs_reference").eq("po_number", "PO-9").single();
    expect(data).toEqual({
      lines: [{ materialCode: "BOULDERS", quantity: 100, unitPrice: 450.56 }],
      rs_reference: "RS 41917",
    });
    await refused(
      (await as(PEOPLE.carmela)).rpc("save_purchase_order", {
        p: {
          poNumber: "PO-10",
          supplierCode: "SUP",
          date: TODAY,
          lines: [{ materialCode: "BOULDERS", quantity: 1, unitPrice: -1 }],
        },
      }),
      /Price per item/,
    );
  });

  it("only the Head (Manager) or Admin posts announcements; everyone reads them", async () => {
    await refused((await as(PEOPLE.carmela)).rpc("save_announcement", { p: { title: "Hi" } }), /permission/);
    const id = (
      await ok((await as(PEOPLE.aries)).rpc("save_announcement", { p: { title: "Shutdown Sat", body: "Maintenance" } }))
    ).data as string;
    const { data } = await (await as(PEOPLE.carmela)).from("announcements").select("title");
    expect(data).toEqual([{ title: "Shutdown Sat" }]);
    await refused((await as(PEOPLE.carmela)).rpc("delete_announcement", { p_id: id }), /permission/);
    await ok((await as(PEOPLE.aries)).rpc("delete_announcement", { p_id: id }));
  });
});
