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

const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date());
const haulId = (n: number) => `44444444-4444-4444-8444-${String(n).padStart(12, "0")}`;

beforeEach(async () => {
  resetData();
  await seedProfiles();
  await seedMasters();
  // Five hauls for C1 and one for C2.
  await seed(
    "ledger",
    [1, 2, 3, 4, 5, 6].map((n) => ({
      id: haulId(n),
      type: "hauling",
      date: TODAY,
      material_code: "G1",
      qdr_number: `H${n}`,
      customer_code: n === 6 ? "C2" : "C1",
      entry: {
        type: "hauling",
        date: TODAY,
        qdrNumber: `H${n}`,
        customerCode: n === 6 ? "C2" : "C1",
        materialCode: "G1",
        quantity: 12,
      },
    })),
  );
});

const invoice = (hauls: number[], extra: Record<string, unknown> = {}) => {
  const lines = hauls.map((n) => ({
    haulId: haulId(n),
    qdrNumber: `H${n}`,
    date: TODAY,
    materialCode: "G1",
    quantity: 12,
    unitPrice: 1000,
    amount: 12000,
  }));
  const subtotal = lines.length * 12000;
  return {
    customerCode: "C1",
    date: TODAY,
    termsDays: 30,
    lines,
    subtotal,
    vatRate: 0,
    total: subtotal,
    notes: "",
    ...extra,
  };
};
const issue = async (person: (typeof PEOPLE)[keyof typeof PEOPLE], p: Record<string, unknown>) =>
  (await as(person)).rpc("create_invoice", { p });

describe("invoices", () => {
  it("are numbered 1, 2, 3 without gaps, even when an invoice fails", async () => {
    expect((await ok(issue(PEOPLE.billingOnly, invoice([1])))).data).toMatchObject({ number: "INV-000001" });
    await refused(issue(PEOPLE.billingOnly, invoice([1])), /already on another invoice/); // rolled back: no number used
    expect((await ok(issue(PEOPLE.billingOnly, invoice([2])))).data).toMatchObject({ number: "INV-000002" });
    const { data } = await admin.from("invoices").select("invoice_number").order("seq");
    expect(data?.map((r) => r.invoice_number)).toEqual(["INV-000001", "INV-000002"]);
  });

  it("only billing roles invoice; Staff and the Auditor can't even see invoices", async () => {
    await refused(issue(PEOPLE.carmela, invoice([1])), /permission/);
    await refused(issue(PEOPLE.mike, invoice([1])), /permission/);
    await ok(issue(PEOPLE.billingOnly, invoice([1])));
    await hidden((await as(PEOPLE.carmela)).from("invoices").select("id"));
    await hidden((await as(PEOPLE.mike)).from("invoices").select("id"));
    expect((await (await as(PEOPLE.erwin)).from("invoices").select("id")).data).toHaveLength(1);
  });

  it("checks every line is this customer's haul and the totals add up", async () => {
    await refused(issue(PEOPLE.billingOnly, invoice([6])), /isn't a haul of this customer/);
    await refused(issue(PEOPLE.billingOnly, invoice([1], { total: 1 })), /totals don't add up/);
    const bad = invoice([1]);
    (bad.lines[0] as { amount: number }).amount = 5;
    await refused(issue(PEOPLE.billingOnly, { ...bad, subtotal: 5, total: 5 }), /quantity × price/);
  });

  it("bills each haul's own quantity, a non-negative price and the VAT from Company settings", async () => {
    const tiny = invoice([1]);
    Object.assign(tiny.lines[0], { quantity: 0.01, unitPrice: 1, amount: 0.01 });
    await refused(issue(PEOPLE.billingOnly, { ...tiny, subtotal: 0.01, total: 0.01 }), /doesn't match the haul/);
    const negative = invoice([1]);
    Object.assign(negative.lines[0], { unitPrice: -1, amount: -12 });
    await refused(issue(PEOPLE.billingOnly, { ...negative, subtotal: -12, total: -12 }), /Check the price/);
    await refused(issue(PEOPLE.billingOnly, invoice([1], { vatRate: 12, total: 13440 })), /VAT setting/);
  });

  it("Staff can't read invoice balances through the balance function", async () => {
    const { id } = (await ok(issue(PEOPLE.billingOnly, invoice([1])))).data as { id: string };
    expect((await (await as(PEOPLE.carmela)).rpc("invoice_balance", { p_invoice_id: id })).data).toBeNull();
    expect(Number((await (await as(PEOPLE.billingOnly)).rpc("invoice_balance", { p_invoice_id: id })).data)).toBe(
      12000,
    );
  });

  it("voiding (Manager/Admin) frees the hauls; it's blocked while payments are applied", async () => {
    const { id } = (await ok(issue(PEOPLE.billingOnly, invoice([1, 2])))).data as { id: string };
    await refused(
      (await as(PEOPLE.billingOnly)).rpc("void_invoice", { p_id: id, p_reason: "wrong price" }),
      /permission/,
    );
    await ok(
      (await as(PEOPLE.billingOnly)).rpc("record_payment", {
        p: {
          customerCode: "C1",
          date: TODAY,
          method: "cash",
          amount: 1000,
          allocations: [{ invoiceId: id, invoiceNumber: "INV-000001", amount: 1000 }],
        },
      }),
    );
    await refused(
      (await as(PEOPLE.aries)).rpc("void_invoice", { p_id: id, p_reason: "wrong price" }),
      /Void the payments/,
    );
    const { data: pay } = await admin.from("payments").select("id").single();
    await ok((await as(PEOPLE.aries)).rpc("void_payment", { p_id: pay!.id, p_reason: "test" }));
    await ok((await as(PEOPLE.aries)).rpc("void_invoice", { p_id: id, p_reason: "wrong price" }));
    expect((await ok(issue(PEOPLE.billingOnly, invoice([1, 2])))).data).toMatchObject({ number: "INV-000002" });
  });

  it("handles a large invoice in one go", async () => {
    await seed(
      "ledger",
      Array.from({ length: 120 }, (_, i) => ({
        id: haulId(100 + i),
        type: "hauling",
        date: TODAY,
        material_code: "G1",
        qdr_number: `B${i}`,
        customer_code: "C1",
        entry: {
          type: "hauling",
          date: TODAY,
          qdrNumber: `B${i}`,
          customerCode: "C1",
          materialCode: "G1",
          quantity: 12,
        },
      })),
    );
    await ok(issue(PEOPLE.billingOnly, invoice(Array.from({ length: 120 }, (_, i) => 100 + i))));
    expect((await admin.from("invoiced_hauls").select("haul_id")).data).toHaveLength(120);
  });
});

describe("payments", () => {
  let invoiceId = "";
  beforeEach(async () => {
    invoiceId = ((await ok(issue(PEOPLE.billingOnly, invoice([1])))).data as { id: string }).id;
  });
  const pay = async (person: (typeof PEOPLE)[keyof typeof PEOPLE], p: Record<string, unknown>) =>
    (await as(person)).rpc("record_payment", {
      p: { customerCode: "C1", date: TODAY, method: "check", reference: "BDO 1", ...p },
    });

  it("can't apply more than an invoice's balance; the excess stays unapplied", async () => {
    await refused(
      pay(PEOPLE.billingOnly, {
        amount: 20000,
        allocations: [{ invoiceId, invoiceNumber: "INV-000001", amount: 15000 }],
      }),
      /more than the balance/,
    );
    await ok(
      pay(PEOPLE.billingOnly, {
        amount: 15000,
        allocations: [{ invoiceId, invoiceNumber: "INV-000001", amount: 12000 }],
      }),
    );
    const { data } = await admin.from("payments").select("unapplied").single();
    expect(Number(data?.unapplied)).toBe(3000);
    await refused(pay(PEOPLE.carmela, { amount: 1, allocations: [] }), /permission/);
    await refused(pay(PEOPLE.billingOnly, { amount: 0, allocations: [] }), /greater than 0/);
    await refused(pay(PEOPLE.billingOnly, { amount: 5, method: "gcash", allocations: [] }), /method/);
  });

  it("payments sent at the same moment can't overpay an invoice", async () => {
    const results = await Promise.all(
      [PEOPLE.billingOnly, PEOPLE.aries, PEOPLE.erwin, PEOPLE.billingOnly].map((who) =>
        pay(who, { amount: 12000, allocations: [{ invoiceId, invoiceNumber: "INV-000001", amount: 12000 }] }),
      ),
    );
    expect(results.filter((r) => !r.error)).toHaveLength(1);
    expect(Number((await admin.rpc("invoice_balance", { p_invoice_id: invoiceId })).data ?? 0)).toBeGreaterThanOrEqual(
      0,
    );
  });

  it("an advance is applied later without changing earlier allocations", async () => {
    await ok(pay(PEOPLE.billingOnly, { amount: 20000, allocations: [] }));
    const { data: payment } = await admin.from("payments").select("id").single();
    const added = [{ invoiceId, invoiceNumber: "INV-000001", amount: 12000 }];
    await ok((await as(PEOPLE.billingOnly)).rpc("apply_advance", { p_payment_id: payment!.id, p_added: added }));
    await refused(
      (await as(PEOPLE.billingOnly)).rpc("apply_advance", { p_payment_id: payment!.id, p_added: added }),
      /already applied/,
    );
    const { data } = await admin.from("payments").select("allocations, unapplied").single();
    expect(Number(data?.unapplied)).toBe(8000);
    expect(data?.allocations).toHaveLength(1);
  });
});

describe("sales orders", () => {
  it("are numbered and created by billing; Staff can read them", async () => {
    const order = {
      customerCode: "C1",
      customerPo: "PO-1",
      date: TODAY,
      lines: [{ materialCode: "G1", orderedQty: 30, unitPrice: 1150 }],
      notes: "",
    };
    expect((await ok((await as(PEOPLE.billingOnly)).rpc("create_sales_order", { p: order }))).data).toMatchObject({
      number: "SO-000001",
    });
    await refused((await as(PEOPLE.carmela)).rpc("create_sales_order", { p: order }), /permission/);
    await refused(
      (await as(PEOPLE.billingOnly)).rpc("create_sales_order", {
        p: { ...order, lines: [{ materialCode: "BOULDERS", orderedQty: 1, unitPrice: 1 }] },
      }),
      /sales order/,
    );
    expect((await (await as(PEOPLE.carmela)).from("sales_orders").select("so_number")).data).toEqual([
      { so_number: "SO-000001" },
    ]);
  });
});

describe("alerts", () => {
  it("one digest per day: the second computer gets false", async () => {
    const args = {
      p_id: `digest-${TODAY}`,
      p_kind: "digest",
      p_date: TODAY,
      p_subject: "s",
      p_message: "m",
      p_recipients: "a@b.c",
    };
    expect((await ok((await as(PEOPLE.erwin)).rpc("create_alert", args))).data).toBe(true);
    expect((await ok((await as(PEOPLE.aries)).rpc("create_alert", args))).data).toBe(false);
    await refused(
      (await as(PEOPLE.aries)).rpc("finish_alert", { p_id: args.p_id, p_status: "sent", p_error: "" }),
      /permission/,
    );
    await ok((await as(PEOPLE.erwin)).rpc("finish_alert", { p_id: args.p_id, p_status: "sent", p_error: "" }));
    await refused((await as(PEOPLE.carmela)).rpc("create_alert", { ...args, p_id: `digest-2026-01-01` }), /permission/);
  });

  it("alert settings: Admin only; hidden from Staff", async () => {
    await ok(
      (await as(PEOPLE.aries)).rpc("save_alert_settings", {
        p: {
          enabled: true,
          service_id: "s",
          template_id: "t",
          public_key: "k",
          recipients: "a@b.c",
          send_after_hour: 7,
        },
      }),
    );
    await refused((await as(PEOPLE.billingOnly)).rpc("save_alert_settings", { p: {} }), /permission/);
    await refused((await as(PEOPLE.aries)).rpc("save_alert_settings", { p: { send_after_hour: 25 } }));
    await hidden((await as(PEOPLE.carmela)).from("alert_settings").select("*"));
    expect((await (await as(PEOPLE.erwin)).from("alert_settings").select("enabled")).data).toEqual([{ enabled: true }]);
  });
});
