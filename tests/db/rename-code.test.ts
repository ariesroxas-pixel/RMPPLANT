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

describe("change a material code (Admin only)", () => {
  it("renames the code in the ledger, RS/POs, mixes and costs; stock stays", async () => {
    const id = randomUUID();
    await ok(
      (await as(PEOPLE.carmela)).rpc("record_entry", {
        p_id: id,
        p_entry: { date: TODAY, remarks: "", ...ENTRIES.production },
        p_client_created_at: new Date().toISOString(),
      }),
    );
    const rs = (
      await ok(
        (await as(PEOPLE.carmela)).rpc("save_requisition", {
          p: {
            docType: "RS",
            docNumber: "RS-9",
            unitCode: "BATCHING",
            date: TODAY,
            lines: [{ materialCode: "G1", description: "", quantity: 5, unit: "cu.m" }],
          },
        }),
      )
    ).data as string;

    const rename = async (who: (typeof PEOPLE)[keyof typeof PEOPLE], from: string, to: string) =>
      (await as(who)).rpc("rename_material_code", { p_old: from, p_new: to });
    await refused(rename(PEOPLE.carmela, "G1", "G-1"), /permission|not allowed|denied/i);
    await refused(rename(PEOPLE.icOnly, "G1", "G-1"), /permission|not allowed|denied/i);
    await refused(rename(PEOPLE.aries, "G1", "WASTE"), /already used/);
    await refused(rename(PEOPLE.aries, "G1", "g 1"), /New code/);
    await refused(rename(PEOPLE.aries, "NOPE", "X"), /doesn't exist/);

    await ok(rename(PEOPLE.aries, "g1", " g-1 "));
    const codes = (await admin.from("materials").select("code")).data!.map((m) => m.code);
    expect(codes).toContain("G-1");
    expect(codes).not.toContain("G1");
    const { data: row } = await admin.from("ledger").select("material_code, entry").eq("id", id).single();
    expect(row?.material_code).toBe("G-1");
    expect(row?.entry.materialCode).toBe("G-1");
    const { data: req } = await admin.from("requisitions").select("lines").eq("id", rs).single();
    expect(req?.lines[0].materialCode).toBe("G-1");
    const { data: cost } = await admin.from("material_costs").select("code").eq("code", "G-1");
    expect(cost).toHaveLength(1);
    const { data: mixes } = await admin.from("design_mixes").select("components");
    expect(JSON.stringify(mixes)).not.toContain('"G1"');
    const { data: audit } = await admin.from("audit_logs").select("summary").eq("action", "material.renameCode");
    expect(audit?.[0].summary).toMatch(/G1 → G-1/);

    // An entry typed offline before the change still saves, under the new code.
    const late = randomUUID();
    await ok(
      (await as(PEOPLE.carmela)).rpc("record_entry", {
        p_id: late,
        p_entry: { date: TODAY, remarks: "", ...ENTRIES.production },
        p_client_created_at: new Date().toISOString(),
      }),
    );
    const { data: lateRow } = await admin.from("ledger").select("material_code, entry").eq("id", late).single();
    expect(lateRow?.material_code).toBe("G-1");
    expect(lateRow?.entry.materialCode).toBe("G-1");
  });
});
