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
  billing: { label: "Billing / Accounting", description: "Customers, sales orders, invoices, payments, AR" },
  staff: { label: "Staff", description: "Records deliveries, hauling and loader bucket forms" },
  auditor: {
    label: "Auditor",
    description: "Views quantities and the audit log, records survey counts, requests adjustments",
  },
};

export const CAPABILITIES = {
  manageUsers: ["admin"],
  viewAuditLog: ["admin", "manager", "auditor"],
  manageMaterials: ["admin", "manager"],
  managePrices: ["admin", "manager", "billing"],
  manageSuppliersHaulersTrucks: ["admin", "manager", "inventoryController"],
  manageCustomers: ["admin", "manager", "billing"],
  recordDeliveriesAndHauling: ["admin", "manager", "inventoryController", "staff"],
  recordLoaderForms: ["admin", "manager", "inventoryController", "staff"],
  recordSurveyCounts: ["admin", "manager", "inventoryController", "auditor"],
  requestAdjustments: ["admin", "manager", "inventoryController", "auditor"],
  approveAdjustments: ["admin", "manager"],
  closePeriods: ["admin", "manager", "inventoryController"],
  manageSalesOrders: ["admin", "manager", "billing"],
  manageBilling: ["admin", "manager", "billing"],
  viewCosts: ["admin", "manager", "inventoryController"],
  viewInventory: ["admin", "manager", "inventoryController", "billing", "staff", "auditor"],
  viewSuppliersHaulersTrucks: ["admin", "manager", "inventoryController", "billing", "staff"],
  viewCustomers: ["admin", "manager", "inventoryController", "billing", "staff"],
  importMasterData: ["admin", "manager"],
  setOpeningBalances: ["admin"],
  manageSettings: ["admin"],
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
