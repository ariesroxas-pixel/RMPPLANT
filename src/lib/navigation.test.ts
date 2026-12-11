import { describe, expect, it } from "vitest";
import { navigationFor } from "./navigation";
import { can } from "./roles";

const labelsFor = (roles: string[]) =>
  navigationFor((capability) => can({ roles, active: true }, capability)).flatMap((group) =>
    group.items.map((item) => item.label),
  );

describe("navigationFor", () => {
  it("shows staff only field entry and inventory views", () => {
    const labels = labelsFor(["staff"]);
    expect(labels).toContain("Receive delivery");
    expect(labels).toContain("Purchase order entry");
    expect(labels).toContain("Loader bucket form - Aggregates");
    expect(labels).toContain("Withdrawal slip");
    expect(labels).toContain("Approvals & adjustments");
    expect(labels).not.toContain("Users");
    expect(labels).not.toContain("Audit log");
    expect(labels).not.toContain("Company settings");
  });

  it("shows the auditor the audit log but not user management", () => {
    const labels = labelsFor(["auditor"]);
    expect(labels).toContain("Audit log");
    expect(labels).toContain("Approvals & adjustments");
    expect(labels).not.toContain("Users");
    expect(labels).not.toContain("Receive delivery");
    expect(labels).toContain("Purchase order monitoring");
  });

  it("shows admins user management", () => {
    expect(labelsFor(["admin"])).toContain("Users");
  });
});
