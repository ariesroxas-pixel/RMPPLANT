/**
 * Roles and permissions (docs/SCOPE.md §5).
 *
 * The UI uses this to show or hide features. The same rules are enforced
 * in the database (supabase/migrations); keep both in sync when changing either.
 */

export const ROLES = ["admin", "manager", "inventoryController", "billing", "staff", "auditor"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_INFO: Record<Role, { label: string; description: string }> = {
  admin: { label: "Admin", description: "Users and settings; full access" },
  manager: { label: "Manager", description: "Approves adjustments, reopens closed periods, sets costs and prices" },
  inventoryController: {
    label: "Inventory Controller",
    description: "Balances, adjustment requests, period closing, MUR reports",
  },
  billing: { label: "Billing / Accounting", description: "Views stock and reports (billing is no longer used)" },
  staff: {
    label: "Staff",
    description: "Encodes POs and RS, receives deliveries, records hauling, loader bucket forms and withdrawals",
  },
  auditor: {
    label: "Auditor",
    description: "Views quantities and the audit log, records survey counts, requests adjustments",
  },
};

export const CAPABILITIES = {
  manageUsers: ["admin"],
  viewAuditLog: ["admin", "manager", "auditor"],
  manageMaterials: ["admin", "manager"],
  /** Bucket capacity and unit weight (tonnes ↔ cu.m) of existing materials. */
  changeConversionFactors: ["admin"],
  changeMaterialCodes: ["admin"],
  recordReceiving: ["admin", "manager", "inventoryController", "staff"],
  managePurchaseOrders: ["admin", "manager", "inventoryController"],
  recordProduction: ["admin", "manager", "inventoryController", "staff"],
  recordIssuance: ["admin", "manager", "inventoryController", "staff"],
  manageRequisitions: ["admin", "manager", "inventoryController"],
  manageRequestingUnits: ["admin", "manager", "inventoryController"],
  viewOperations: ["admin", "manager", "inventoryController", "billing", "staff", "auditor"],
  managePrices: ["admin", "manager", "billing"],
  manageSuppliersHaulersTrucks: ["admin", "manager", "inventoryController"],
  recordSurveyCounts: ["admin", "manager", "inventoryController", "auditor"],
  requestAdjustments: ["admin", "manager", "inventoryController", "auditor"],
  approveAdjustments: ["admin", "manager"],
  /** Ask to void or edit a saved entry, PO or RS/PO (all encoders; the Auditor may ask for a void). */
  requestCorrections: ["admin", "manager", "inventoryController", "staff", "auditor"],
  /** Approve or reject a void or edit (never one's own). */
  approveCorrections: ["admin"],
  closePeriods: ["admin", "manager", "inventoryController"],
  viewCosts: ["admin", "manager", "inventoryController"],
  viewInventory: ["admin", "manager", "inventoryController", "billing", "staff", "auditor"],
  viewSuppliersHaulersTrucks: ["admin", "manager", "inventoryController", "billing", "staff"],
  importMasterData: ["admin", "manager"],
  setOpeningBalances: ["admin"],
  manageSettings: ["admin"],
  /** The Head (Manager) or Admin posts announcements. */
  postAnnouncements: ["admin", "manager"],
} as const satisfies Record<string, readonly Role[]>;

export type Capability = keyof typeof CAPABILITIES;

export interface RoleHolder {
  roles: readonly string[];
  active: boolean;
}

export function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}

/** True when the user is active and holds at least one role that grants the capability. */
export function can(user: RoleHolder | null | undefined, capability: Capability): boolean {
  if (!user || !user.active) return false;
  const allowed: readonly Role[] = CAPABILITIES[capability];
  return user.roles.some((role) => isRole(role) && allowed.includes(role));
}

export function roleLabels(roles: readonly string[]): string[] {
  return ROLES.filter((role) => roles.includes(role)).map((role) => ROLE_INFO[role].label);
}
