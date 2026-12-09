import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  PEOPLE,
  admin,
  anon,
  as,
  ensureUsers,
  hidden,
  idOf,
  ok,
  refused,
  resetData,
  seedProfiles,
  sql,
} from "./helpers";

beforeAll(async () => {
  await ensureUsers();
});
beforeEach(() => {
  resetData();
});

describe("first-run setup", () => {
  it("lets the first user become Admin, once", async () => {
    expect((await anon().rpc("setup_needed")).data).toBe(true);
    const aries = await as(PEOPLE.aries);
    await ok(
      aries.rpc("bootstrap_first_admin", { p_display_name: "Aries Roxas", p_position: "Head", p_roles: ["manager"] }),
    );
    const { data } = await admin
      .from("profiles")
      .select("roles, must_change_password")
      .eq("id", idOf(PEOPLE.aries))
      .single();
    expect(data).toEqual({ roles: expect.arrayContaining(["admin", "manager"]), must_change_password: false });
    expect((await anon().rpc("setup_needed")).data).toBe(false);

    const intruder = await as(PEOPLE.carmela);
    await refused(
      intruder.rpc("bootstrap_first_admin", { p_display_name: "X", p_position: "", p_roles: [] }),
      /already complete/,
    );
  });

  it("only an email listed for setup can become the first Admin", async () => {
    sql("delete from app_private.setup_emails;");
    try {
      const aries = await as(PEOPLE.aries);
      const args = { p_display_name: "Aries", p_position: "", p_roles: [] };
      await refused(aries.rpc("bootstrap_first_admin", args), /isn't allowed to run setup/);
      sql("insert into app_private.setup_emails values ('aries@test.local');");
      await refused((await as(PEOPLE.carmela)).rpc("bootstrap_first_admin", args), /isn't allowed/);
      await ok(aries.rpc("bootstrap_first_admin", args));
    } finally {
      sql("delete from app_private.setup_emails; insert into app_private.setup_emails values ('*');");
    }
  });

  it("writes an audit entry for the setup", async () => {
    const aries = await as(PEOPLE.aries);
    await ok(aries.rpc("bootstrap_first_admin", { p_display_name: "Aries", p_position: "", p_roles: [] }));
    const { data } = await admin.from("audit_logs").select("action, user_name");
    expect(data).toEqual([{ action: "user.bootstrap", user_name: "Aries" }]);
  });
});

describe("user records", () => {
  beforeEach(async () => {
    await seedProfiles([PEOPLE.aries, PEOPLE.carmela, PEOPLE.mike, PEOPLE.formerAdmin]);
  });

  it("only an active Admin creates and edits users", async () => {
    const args = {
      p_user_id: idOf(PEOPLE.erwin),
      p_display_name: "Erwin",
      p_position: "IC",
      p_roles: ["inventoryController"],
      p_active: true,
    };
    await refused((await as(PEOPLE.carmela)).rpc("admin_create_profile", args), /permission/);
    await refused((await as(PEOPLE.formerAdmin)).rpc("admin_create_profile", args), /active account/);
    await ok((await as(PEOPLE.aries)).rpc("admin_create_profile", args));
    const { data } = await admin.from("profiles").select("must_change_password").eq("id", idOf(PEOPLE.erwin)).single();
    expect(data?.must_change_password).toBe(true);
  });

  it("stops Admins locking themselves out", async () => {
    const aries = await as(PEOPLE.aries);
    const self = { p_user_id: idOf(PEOPLE.aries), p_display_name: "aries", p_position: "Head" };
    await refused(
      aries.rpc("admin_update_profile", { ...self, p_roles: ["manager"], p_active: true }),
      /own Admin role/,
    );
    await refused(
      aries.rpc("admin_update_profile", { ...self, p_roles: ["admin"], p_active: false }),
      /own Admin role/,
    );
    await ok(aries.rpc("admin_update_profile", { ...self, p_roles: ["admin", "manager"], p_active: true }));
  });

  it("two Admins demoting each other at the same moment still leaves an Admin", async () => {
    await seedProfiles([PEOPLE.erwin]);
    const demote = async (who: typeof PEOPLE.aries, target: typeof PEOPLE.aries) =>
      (await as(who)).rpc("admin_update_profile", {
        p_user_id: idOf(target),
        p_display_name: target.key,
        p_position: "",
        p_roles: ["manager"],
        p_active: true,
      });
    const results = await Promise.all([demote(PEOPLE.aries, PEOPLE.erwin), demote(PEOPLE.erwin, PEOPLE.aries)]);
    expect(results.filter((r) => !r.error)).toHaveLength(1);
    expect((await anon().rpc("setup_needed")).data).toBe(false);
  });

  it("rejects unknown roles", async () => {
    const aries = await as(PEOPLE.aries);
    await refused(
      aries.rpc("admin_update_profile", {
        p_user_id: idOf(PEOPLE.carmela),
        p_display_name: "c",
        p_position: "",
        p_roles: ["superuser"],
        p_active: true,
      }),
    );
  });

  it("records changes in the audit log with before and after", async () => {
    await ok(
      (await as(PEOPLE.aries)).rpc("admin_update_profile", {
        p_user_id: idOf(PEOPLE.carmela),
        p_display_name: "carmela",
        p_position: "",
        p_roles: ["staff"],
        p_active: false,
      }),
    );
    const { data } = await admin
      .from("audit_logs")
      .select("action, before, after")
      .eq("action", "user.update")
      .single();
    expect(data?.before).toMatchObject({ active: true });
    expect(data?.after).toMatchObject({ active: false, displayName: "carmela" });
  });

  it("deactivated users see only their own record; active users see everyone", async () => {
    const former = await as(PEOPLE.formerAdmin);
    const own = await former.from("profiles").select("id");
    expect(own.data?.map((r) => r.id)).toEqual([idOf(PEOPLE.formerAdmin)]);
    const carmela = await as(PEOPLE.carmela);
    expect((await carmela.from("profiles").select("id")).data).toHaveLength(4);
    await hidden(anon().from("profiles").select("id"));
  });

  it("users clear their own temporary-password flag", async () => {
    await admin.from("profiles").update({ must_change_password: true }).eq("id", idOf(PEOPLE.carmela));
    await ok((await as(PEOPLE.carmela)).rpc("mark_password_changed"));
    const { data } = await admin
      .from("profiles")
      .select("must_change_password")
      .eq("id", idOf(PEOPLE.carmela))
      .single();
    expect(data?.must_change_password).toBe(false);
  });
});

describe("no direct writes", () => {
  beforeEach(async () => {
    await seedProfiles([PEOPLE.aries, PEOPLE.carmela, PEOPLE.mike]);
  });

  it("tables can't be written directly, even by an Admin; helpers aren't exposed", async () => {
    const aries = await as(PEOPLE.aries);
    await refused(
      aries
        .from("profiles")
        .update({ roles: ["admin"] })
        .eq("id", idOf(PEOPLE.carmela))
        .select(),
    );
    await refused(aries.from("audit_logs").insert({ action: "x", entity_type: "x", entity_id: "x" }));
    await refused(
      aries
        .from("materials")
        .insert({ code: "X", name: "X", type: "raw", mur_report: "none", bucket_capacity: 1, unit_weight: 1 }),
    );
    await refused(aries.rpc("audit" as never, {} as never));
    await refused(aries.rpc("save_master_internal" as never, {} as never));
  });

  it("the audit log is readable by Admin, Manager and Auditor only", async () => {
    await (
      await as(PEOPLE.aries)
    ).rpc("admin_update_profile", {
      p_user_id: idOf(PEOPLE.carmela),
      p_display_name: "c",
      p_position: "",
      p_roles: ["staff"],
      p_active: true,
    });
    expect((await (await as(PEOPLE.mike)).from("audit_logs").select("id")).data?.length).toBe(1);
    await hidden((await as(PEOPLE.carmela)).from("audit_logs").select("id"));
  });
});

describe("login page quick select", () => {
  it("lists active users (names, positions, usernames) to anyone, and resolves one username to its email", async () => {
    await seedProfiles();
    const { data, error } = await anon().rpc("login_accounts");
    expect(error).toBeNull();
    const rows = data as { display_name: string; username: string }[];
    expect(rows.map((r) => r.username)).toEqual(["aries", "erwin", "iconly", "carmela", "mike", "billingonly"]);
    expect(rows.some((r) => r.username === "formeradmin")).toBe(false);
    expect(Object.keys(rows[0]).sort()).toEqual(["display_name", "position", "roles", "username"]);

    expect((await anon().rpc("login_email", { p_username: " Carmela " })).data).toBe("carmela@test.local");
    expect((await anon().rpc("login_email", { p_username: "formeradmin" })).data).toBeNull();
    expect((await anon().rpc("login_email", { p_username: "nobody" })).data).toBeNull();
  });
});
