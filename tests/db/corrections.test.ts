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

const record = async (person: Who, entry: Record<string, unknown>, id = randomUUID()) => {
  await ok(
    (await as(person)).rpc("record_entry", {
      p_id: id,
      p_entry: { date: TODAY, remarks: "", ...entry },
      p_client_created_at: new Date().toISOString(),
    }),
  );
  return id;
};
const submit = async (person: Who, p: Record<string, unknown>) =>
  (await as(person)).rpc("submit_adjustment_request", { p });
const decide = async (person: Who, id: string, decision: string, note = "") =>
  (await as(person)).rpc("decide_adjustment_request", { p_id: id, p_decision: decision, p_note: note });
const balance = async (code: string) => {
  const { data } = await admin.from("ledger").select("entry, type").neq("type", "opening");
  let total = 0;
  for (const row of data ?? []) {
    const e = row.entry as Record<string, unknown>;
    if (row.type === "reversal") {
      for (const l of e.lines as { materialCode: string; quantity: number }[])
        if (l.materialCode === code) total += Number(l.quantity);
    } else if (e.materialCode === code) {
      const sign = row.type === "feed" || row.type === "issuance" ? -1 : 1;
      total += sign * Number(e.quantity);
    }
  }
  return total;
};

describe("void with Admin approval", () => {
  it("Staff ask to void; only an Admin (not the requester, not a Manager-only) approves", async () => {
    const id = await record(PEOPLE.carmela, ENTRIES.delivery);
    const req = (await ok(submit(PEOPLE.carmela, { kind: "void", entryIds: [id], notes: "double entry" })))
      .data as string;
    await refused(submit(PEOPLE.icOnly, { kind: "void", entryIds: [id], notes: "x" }), /already waiting/);
    // Staff see their own request.
    const { data: mine } = await (await as(PEOPLE.carmela)).from("adjustment_requests").select("id, kind");
    expect(mine).toEqual([{ id: req, kind: "void" }]);
    await refused(decide(PEOPLE.carmela, req, "approved"), /permission/);
    await ok(decide(PEOPLE.erwin, req, "approved", "ok"));
    expect(await balance("BOULDERS")).toBe(0);
    const { data } = await admin.from("adjustment_requests").select("status, result_entry_ids").eq("id", req).single();
    expect(data?.status).toBe("approved");
    expect(data?.result_entry_ids).toHaveLength(1);
    await refused(submit(PEOPLE.carmela, { kind: "void", entryIds: [id], notes: "again" }), /already voided/);
  });

  it("an Admin can't approve their own request; another Admin decides", async () => {
    const id = await record(PEOPLE.carmela, ENTRIES.feed);
    const req = (await ok(submit(PEOPLE.aries, { kind: "void", entryIds: [id], notes: "wrong" }))).data as string;
    await refused(decide(PEOPLE.aries, req, "approved"), /own request/);
    await ok(decide(PEOPLE.erwin, req, "rejected", "keep it"));
    expect(await balance("BOULDERS")).toBe(-15);
  });

  it("the Auditor can ask for a void but not an edit", async () => {
    const id = await record(PEOPLE.carmela, ENTRIES.delivery);
    await refused(
      submit(PEOPLE.mike, {
        kind: "edit",
        entryIds: [id],
        entries: [{ ...ENTRIES.delivery, date: TODAY }],
        notes: "x",
      }),
      /permission/,
    );
    await ok(submit(PEOPLE.mike, { kind: "void", entryIds: [id], notes: "x" }));
  });
});

describe("edit with Admin approval", () => {
  it("the corrected entry is checked on submit and replaces the original on approval", async () => {
    const id = await record(PEOPLE.carmela, ENTRIES.delivery);
    const fixed = { ...ENTRIES.delivery, date: TODAY, remarks: "", length: 8, width: 2.5, height: 1, quantity: 20 };
    await refused(
      submit(PEOPLE.carmela, { kind: "edit", entryIds: [id], entries: [{ ...fixed, poNumber: "NOPE" }], notes: "qty" }),
      /doesn't exist/,
    );
    await refused(
      submit(PEOPLE.carmela, { kind: "edit", entryIds: [id], entries: [{ ...ENTRIES.feed, date: TODAY }], notes: "x" }),
      /same kind/,
    );
    await refused(submit(PEOPLE.carmela, { kind: "edit", entryIds: [id], entries: [fixed], notes: "" }), /notes/);
    // Nothing was written by the checks.
    expect((await admin.from("ledger").select("id")).data).toHaveLength(1);
    const req = (await ok(submit(PEOPLE.carmela, { kind: "edit", entryIds: [id], entries: [fixed], notes: "18 → 20" })))
      .data as string;
    await ok(decide(PEOPLE.aries, req, "approved"));
    expect(await balance("BOULDERS")).toBe(20);
    const { data } = await admin.from("ledger").select("created_by_name, entry").eq("type", "delivery");
    const corrected = data?.find((r) => (r.entry as { quantity: number }).quantity === 20);
    expect(corrected?.entry).toMatchObject({ replacesEntryIds: [id] });
    expect(corrected?.created_by_name).toBe(data?.find((r) => r !== corrected)?.created_by_name);
  });

  it("an edit takes the original out on its own date; a void on the day it is approved", async () => {
    const earlier = `${TODAY.slice(0, 8)}01`;
    const edited = await record(PEOPLE.carmela, { ...ENTRIES.delivery, date: earlier });
    const voided = await record(PEOPLE.carmela, { ...ENTRIES.delivery, qdrNumber: "777", date: earlier });
    const fixed = { ...ENTRIES.delivery, date: earlier, remarks: "", length: 8, width: 2.5, height: 1, quantity: 20 };
    const editReq = (
      await ok(submit(PEOPLE.carmela, { kind: "edit", entryIds: [edited], entries: [fixed], notes: "qty" }))
    ).data as string;
    await ok(decide(PEOPLE.aries, editReq, "approved"));
    const voidReq = (await ok(submit(PEOPLE.carmela, { kind: "void", entryIds: [voided], notes: "double" })))
      .data as string;
    await ok(decide(PEOPLE.aries, voidReq, "approved"));
    const { data } = await admin.from("ledger").select("reversed_entry_id, date").eq("type", "reversal");
    expect(data?.find((r) => r.reversed_entry_id === edited)?.date).toBe(earlier);
    expect(data?.find((r) => r.reversed_entry_id === voided)?.date).toBe(TODAY);
  });

  it("an edited withdrawal slip keeps its WS No. and RS/PO balance", async () => {
    const c = PEOPLE.carmela;
    const rsId = (
      await ok(
        (await as(c)).rpc("save_requisition", {
          p: {
            docType: "RS",
            docNumber: "RS-1",
            unitCode: "BATCHING",
            date: TODAY,
            lines: [{ materialCode: "G1", description: "", quantity: 20, unit: "cu.m" }],
          },
        }),
      )
    ).data as string;
    const ws = {
      type: "issuance",
      requisitionId: rsId,
      docType: "RS",
      docNumber: "RS-1",
      unitCode: "BATCHING",
      lineIndex: 0,
      materialCode: "G1",
      unit: "cu.m",
      issuedQty: 20,
      quantity: 20,
      slipNumber: "WS-1",
      plateNumber: "",
      receivedBy: "",
    };
    const id = await record(c, ws);
    // The same WS No. and the whole line balance are fine because the original is replaced.
    const req = (
      await ok(
        submit(c, {
          kind: "edit",
          entryIds: [id],
          entries: [{ ...ws, date: TODAY, issuedQty: 15, quantity: 15 }],
          notes: "15 only",
        }),
      )
    ).data as string;
    await ok(decide(PEOPLE.erwin, req, "approved"));
    const { data } = await admin.from("ledger").select("entry").eq("type", "issuance");
    expect(data).toHaveLength(2);
  });

  it("one request can replace every entry of an LBA# form", async () => {
    const lba = (code: string, buckets: number) => ({
      ...ENTRIES.production,
      materialCode: code,
      formNumber: "LBA-1",
      buckets,
      quantity: buckets * 1.5,
      hours: [{ slot: "08", buckets, note: "" }],
    });
    await admin.from("materials").insert({
      ...(await admin.from("materials").select("*").eq("code", "G1").single()).data,
      code: "S1",
      name: "S1",
    });
    const a = await record(PEOPLE.carmela, lba("G1", 4));
    const b = await record(PEOPLE.carmela, lba("S1", 2));
    const req = (
      await ok(
        submit(PEOPLE.carmela, {
          kind: "edit",
          entryIds: [a, b],
          entries: [{ ...lba("G1", 6), date: TODAY }],
          notes: "S1 was G1",
        }),
      )
    ).data as string;
    await ok(decide(PEOPLE.erwin, req, "approved"));
    expect(await balance("G1")).toBe(9);
    expect(await balance("S1")).toBe(0);
  });
});

describe("PO and RS/PO void and edit", () => {
  const po = {
    poNumber: "PO-1",
    supplierCode: "SUP",
    date: TODAY,
    lines: [{ materialCode: "BOULDERS", quantity: 50 }],
  };

  it("an edit of a PO is applied only when an Admin approves", async () => {
    const req = (
      await ok(
        submit(PEOPLE.carmela, {
          kind: "document-edit",
          docKind: "purchaseOrder",
          docId: PO_ID,
          payload: po,
          notes: "qty is 50",
        }),
      )
    ).data as string;
    let { data } = await admin.from("purchase_orders").select("lines").eq("id", PO_ID).single();
    expect(data?.lines).toEqual([{ materialCode: "BOULDERS", quantity: 1000 }]);
    await refused(
      submit(PEOPLE.icOnly, { kind: "document-void", docKind: "purchaseOrder", docId: PO_ID, notes: "x" }),
      /already waiting/,
    );
    await refused(decide(PEOPLE.icOnly, req, "approved"), /permission/);
    await ok(decide(PEOPLE.aries, req, "approved"));
    ({ data } = await admin.from("purchase_orders").select("lines").eq("id", PO_ID).single());
    expect(data?.lines).toEqual([{ materialCode: "BOULDERS", quantity: 50 }]);
  });

  it("a PO with deliveries can be voided only after its deliveries are voided", async () => {
    const id = await record(PEOPLE.carmela, ENTRIES.delivery);
    await refused(
      submit(PEOPLE.carmela, { kind: "document-void", docKind: "purchaseOrder", docId: PO_ID, notes: "wrong PO" }),
      /Void them first/,
    );
    const v = (await ok(submit(PEOPLE.carmela, { kind: "void", entryIds: [id], notes: "wrong PO" }))).data as string;
    await ok(decide(PEOPLE.erwin, v, "approved"));
    const req = (
      await ok(
        submit(PEOPLE.carmela, { kind: "document-void", docKind: "purchaseOrder", docId: PO_ID, notes: "wrong PO" }),
      )
    ).data as string;
    await ok(decide(PEOPLE.erwin, req, "approved"));
    const { data } = await admin.from("purchase_orders").select("status").eq("id", PO_ID).single();
    expect(data?.status).toBe("cancelled");
  });

  it("an RS/PO edit is checked against what was already issued", async () => {
    const rsId = (
      await ok(
        (await as(PEOPLE.carmela)).rpc("save_requisition", {
          p: {
            docType: "RS",
            docNumber: "RS-1",
            unitCode: "BATCHING",
            date: TODAY,
            lines: [{ materialCode: "G1", description: "", quantity: 20, unit: "cu.m" }],
          },
        }),
      )
    ).data as string;
    await record(PEOPLE.carmela, {
      type: "issuance",
      requisitionId: rsId,
      docType: "RS",
      docNumber: "RS-1",
      unitCode: "BATCHING",
      lineIndex: 0,
      materialCode: "G1",
      unit: "cu.m",
      issuedQty: 12,
      quantity: 12,
      slipNumber: "",
      plateNumber: "",
      receivedBy: "",
    });
    const payload = {
      docType: "RS",
      docNumber: "RS-1",
      unitCode: "BATCHING",
      date: TODAY,
      lines: [{ materialCode: "G1", description: "", quantity: 10, unit: "cu.m" }],
    };
    await refused(
      submit(PEOPLE.carmela, { kind: "document-edit", docKind: "requisition", docId: rsId, payload, notes: "x" }),
      /already issued/,
    );
    await ok(
      submit(PEOPLE.carmela, {
        kind: "document-edit",
        docKind: "requisition",
        docId: rsId,
        payload: { ...payload, lines: [{ materialCode: "G1", description: "", quantity: 15, unit: "cu.m" }] },
        notes: "15 only",
      }),
    );
  });
});
