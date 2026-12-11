import { describe, expect, it } from "vitest";
import { can, roleLabels } from "./roles";

const user = (roles: string[], active = true) => ({ roles, active });

// The confirmed people and roles from docs/SCOPE.md §5.
const aries = user(["admin", "manager", "billing"]);
const erwin = user(["admin", "inventoryController", "billing"]);
const carmela = user(["staff"]);
const mike = user(["auditor"]);

describe("can", () => {
  it("lets only admins manage users", () => {
    expect(can(aries, "manageUsers")).toBe(true);
    expect(can(erwin, "manageUsers")).toBe(true);
    expect(can(carmela, "manageUsers")).toBe(false);
    expect(can(mike, "manageUsers")).toBe(false);
  });

  it("matches the scope for staff", () => {
    expect(can(carmela, "recordReceiving")).toBe(true);
    expect(can(carmela, "recordProduction")).toBe(true);
    expect(can(carmela, "recordIssuance")).toBe(true);
    expect(can(carmela, "changeConversionFactors")).toBe(false);
    expect(can(carmela, "viewCosts")).toBe(false);
    expect(can(carmela, "managePurchaseOrders")).toBe(false);
    expect(can(carmela, "requestCorrections")).toBe(true);
    expect(can(carmela, "approveCorrections")).toBe(false);
  });

  it("matches the scope for the auditor", () => {
    expect(can(mike, "viewAuditLog")).toBe(true);
    expect(can(mike, "recordSurveyCounts")).toBe(true);
    expect(can(mike, "requestAdjustments")).toBe(true);
    expect(can(mike, "approveAdjustments")).toBe(false);
    expect(can(mike, "recordReceiving")).toBe(false);
    expect(can(mike, "manageMaterials")).toBe(false);
  });

  it("combines roles", () => {
    expect(can(erwin, "closePeriods")).toBe(true);
    expect(can(erwin, "managePrices")).toBe(true);
    expect(can(aries, "approveAdjustments")).toBe(true);
    expect(can(aries, "approveCorrections")).toBe(true);
  });

  it("denies everything to inactive or missing users", () => {
    expect(can(user(["admin"], false), "manageUsers")).toBe(false);
    expect(can(null, "viewInventory")).toBe(false);
    expect(can(undefined, "viewInventory")).toBe(false);
  });

  it("ignores unknown roles", () => {
    expect(can(user(["superuser"]), "manageUsers")).toBe(false);
  });
});

describe("roleLabels", () => {
  it("returns labels in canonical order", () => {
    expect(roleLabels(["billing", "admin"])).toEqual(["Admin", "Billing / Accounting"]);
  });
});
