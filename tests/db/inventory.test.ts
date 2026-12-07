import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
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

const DELIVERY_ID = "22222222-2222-4222-8222-222222222222";
const OPENING_ID = "33333333-3333-4333-8333-333333333333";

beforeEach(async () => {
  resetData();
  await seedProfiles();
  await seedMasters();
  await seed("ledger", [
    {
      id: DELIVERY_ID,
      type: "delivery",
      date: "2026-11-05",
      material_code: "BOULDERS",
      qdr_number: "1",
      entry: {
        type: "delivery",
        date: "2026-11-05",
        supplierCode: "SUP",
        qdrNumber: "1",
        plateNumber: "X",
        materialCode: "BOULDERS",
        quantity: 18,
        remarks: "",
      },
    },
    {
      id: OPENING_ID,
      type: "opening",
      date: "2026-10-31",
      material_code: "G1",
      entry: { type: "opening", date: "2026-10-31", materialCode: "G1", quantity: 100, note: "" },
    },
  ]);
});

const adjustment = (extra: Record<string, unknown> = {}) => ({
  kind: "adjustment",
  mode: "count",
  materialCode: "G1",
  quantity: -6.5,
  countedQuantity: 93.5,
  bookQuantity: 100,
  reason: "survey",
  notes: "Nov survey",
  ...extra,
});
const reversal = (entryId = DELIVERY_ID) => ({
  kind: "reversal",
  reason: "entry-error",
  notes: "wrong slip",
  entryId,
  entrySummary: "Delivery Q.DR# 1",
});

const submit = async (person: (typeof PEOPLE)[keyof typeof PEOPLE], p: Record<string, unknown>) =>
  (await as(person)).rpc("submit_adjustment_request", { p });
const decide = async (person: (typeof PEOPLE)[keyof typeof PEOPLE], id: string, decision: string, note = "") =>
  (await as(person)).rpc("decide_adjustment_request", { p_id: id, p_decision: decision, p_note: note });

describe("adjustment requests", () => {
  it("are raised by the Inventory Controller and Auditor, not by Staff; Staff can't see them", async () => {
    await ok(submit(PEOPLE.icOnly, adjustment()));
    await ok(submit(PEOPLE.mike, adjustment()));
    await refused(submit(PEOPLE.carmela, adjustment()), /permission/);
    await hidden((await as(PEOPLE.carmela)).from("adjustment_requests").select("id"));
    expect((await (await as(PEOPLE.mike)).from("adjustment_requests").select("id")).data).toHaveLength(2);
  });

  it("need a material, a non-zero quantity and a known reason", async () => {
    await refused(submit(PEOPLE.icOnly, adjustment({ quantity: 0 })), /can't be 0/);
    await refused(submit(PEOPLE.icOnly, adjustment({ materialCode: "NOPE" })), /doesn't exist/);
    await refused(submit(PEOPLE.icOnly, adjustment({ reason: "because" })), /reason/);
  });
});

describe("approving", () => {
  it("a Manager approves, writing exactly the requested adjustment, dated today", async () => {
    const id = (await ok(submit(PEOPLE.erwin, adjustment()))).data as string;
    await ok(decide(PEOPLE.aries, id, "approved", "ok"));
    const { data } = await admin
      .from("ledger")
      .select("type, material_code, request_id, entry")
      .eq("type", "adjustment")
      .single();
    expect(data).toMatchObject({ material_code: "G1", request_id: id, entry: { quantity: -6.5, reason: "survey" } });
    const { data: req } = await admin
      .from("adjustment_requests")
      .select("status, decided_by_name")
      .eq("id", id)
      .single();
    expect(req).toEqual({ status: "approved", decided_by_name: "aries" });
  });

  it("nobody approves their own request; the IC and Auditor can't approve at all", async () => {
    const own = (await ok(submit(PEOPLE.erwin, adjustment()))).data as string;
    await refused(decide(PEOPLE.erwin, own, "approved"), /your own request/);
    const mikes = (await ok(submit(PEOPLE.mike, adjustment()))).data as string;
    await refused(decide(PEOPLE.icOnly, mikes, "approved"), /permission/);
  });

  it("a decided request can't be decided again", async () => {
    const id = (await ok(submit(PEOPLE.erwin, adjustment()))).data as string;
    await ok(decide(PEOPLE.aries, id, "rejected", "recount"));
    await refused(decide(PEOPLE.aries, id, "approved"), /already been decided/);
    expect((await admin.from("ledger").select("id").eq("type", "adjustment")).data).toHaveLength(0);
  });

  it("the requester can withdraw a pending request", async () => {
    const id = (await ok(submit(PEOPLE.icOnly, adjustment()))).data as string;
    await refused((await as(PEOPLE.mike)).rpc("withdraw_adjustment_request", { p_id: id }), /permission/);
    await ok((await as(PEOPLE.icOnly)).rpc("withdraw_adjustment_request", { p_id: id }));
  });
});

describe("reversals", () => {
  it("reverse an entry once; the stock effect is worked out by the database", async () => {
    const id = (await ok(submit(PEOPLE.icOnly, reversal()))).data as string;
    await refused(submit(PEOPLE.icOnly, reversal()), /already waiting/);
    await ok(decide(PEOPLE.aries, id, "approved"));
    const { data } = await admin.from("ledger").select("reversed_entry_id, entry").eq("type", "reversal").single();
    expect(data).toMatchObject({
      reversed_entry_id: DELIVERY_ID,
      entry: { lines: [{ materialCode: "BOULDERS", quantity: -18 }] },
    });
    await refused(submit(PEOPLE.icOnly, reversal()), /already been reversed/);
  });

  it("can't reverse opening balances or unknown entries", async () => {
    await refused(submit(PEOPLE.icOnly, reversal(OPENING_ID)), /Opening balances/);
    await refused(submit(PEOPLE.icOnly, reversal(randomUUID())), /not found/);
  });

  it("can't reverse a haul that's on an invoice, nor approve one invoiced meanwhile", async () => {
    const haul = "55555555-5555-4555-8555-555555555555";
    const entry = { type: "hauling", date: "2026-11-06", customerCode: "C1", materialCode: "G1", quantity: 12 };
    await seed("ledger", {
      id: haul,
      type: "hauling",
      date: "2026-11-06",
      material_code: "G1",
      qdr_number: "H1",
      customer_code: "C1",
      entry,
    });
    const pending = (await ok(submit(PEOPLE.icOnly, reversal(haul)))).data as string;
    await seed("invoices", {
      id: "66666666-6666-4666-8666-666666666666",
      seq: 1,
      invoice_number: "INV-000001",
      customer_code: "C1",
      customer_name: "C1",
      date: "2026-11-07",
      due_date: "2026-12-07",
      terms_days: 30,
      lines: [{ haulId: "55555555-5555-4555-8555-555555555555" }],
      subtotal: 1,
      total: 1,
    });
    await seed("invoiced_hauls", {
      haul_id: haul,
      invoice_id: "66666666-6666-4666-8666-666666666666",
      customer_code: "C1",
    });
    await refused(decide(PEOPLE.aries, pending, "approved"), /on an invoice/);
    await ok(decide(PEOPLE.aries, pending, "rejected"));
    await refused(submit(PEOPLE.icOnly, reversal(haul)), /on an invoice/);
  });
});

describe("period closing", () => {
  const close = async (person: (typeof PEOPLE)[keyof typeof PEOPLE], month: string) =>
    (await as(person)).rpc("close_period", { p_month: month, p_balances: { BOULDERS: 18, G1: 100 }, p_entry_count: 1 });

  it("closes months in order, only after they end", async () => {
    await refused(close(PEOPLE.icOnly, "2026-11"), /earlier months first/);
    await ok(close(PEOPLE.icOnly, "2026-10"));
    await ok(close(PEOPLE.icOnly, "2026-11"));
    const current = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date()).slice(0, 7);
    await refused(close(PEOPLE.icOnly, current), /only after it ends/);
  });

  it("Staff and the Auditor can't close; only a Manager/Admin reopens, latest month only", async () => {
    await refused(close(PEOPLE.carmela, "2026-10"), /permission/);
    await refused(close(PEOPLE.mike, "2026-10"), /permission/);
    await ok(close(PEOPLE.icOnly, "2026-10"));
    await ok(close(PEOPLE.icOnly, "2026-11"));
    await refused((await as(PEOPLE.icOnly)).rpc("reopen_period", { p_month: "2026-11" }), /permission/);
    await refused((await as(PEOPLE.aries)).rpc("reopen_period", { p_month: "2026-10" }), /most recently closed/);
    await ok((await as(PEOPLE.aries)).rpc("reopen_period", { p_month: "2026-11" }));
    const { data } = await admin.from("audit_logs").select("action").like("action", "period.%").order("at");
    expect(data?.map((r) => r.action)).toEqual(["period.close", "period.close", "period.reopen"]);
  });
});
