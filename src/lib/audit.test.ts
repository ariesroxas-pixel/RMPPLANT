import { describe, expect, it } from "vitest";
import { diffFields, stripBookkeeping } from "./audit";

describe("stripBookkeeping", () => {
  it("removes write metadata", () => {
    expect(
      stripBookkeeping({ displayName: "Carmela", auditId: "a1", updatedAt: 1, updatedBy: "u", createdAt: 1 }),
    ).toEqual({ displayName: "Carmela" });
  });

  it("keeps null as null", () => {
    expect(stripBookkeeping(null)).toBeNull();
  });
});

describe("diffFields", () => {
  it("lists changed fields only", () => {
    expect(
      diffFields(
        { displayName: "Carmela", roles: ["staff"], active: true },
        { displayName: "Carmela", roles: ["staff", "auditor"], active: false },
      ),
    ).toEqual([
      { field: "active", before: true, after: false },
      { field: "roles", before: ["staff"], after: ["staff", "auditor"] },
    ]);
  });

  it("treats a new record as all fields added", () => {
    expect(diffFields(null, { a: 1 })).toEqual([{ field: "a", before: null, after: 1 }]);
  });
});
