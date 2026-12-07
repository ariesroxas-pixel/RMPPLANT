import type { Capability } from "./roles";

export interface NavItem {
  label: string;
  href: string;
  /** Hidden from users without this capability. */
  capability?: Capability;
  /** Phase that delivers the page; shown greyed out until then. */
  comingInPhase?: number;
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

export const NAVIGATION: NavGroup[] = [
  {
    label: "Overview",
    items: [
      { label: "Dashboard", href: "/" },
      { label: "Help", href: "/help/" },
    ],
  },
  {
    label: "Field entry",
    items: [
      { label: "Deliveries", href: "/deliveries/", capability: "recordDeliveriesAndHauling" },
      { label: "Hauling", href: "/hauling/", capability: "recordDeliveriesAndHauling" },
      { label: "Loader bucket forms", href: "/loader-forms/", capability: "recordLoaderForms" },
    ],
  },
  {
    label: "Inventory",
    items: [
      { label: "Stock balances", href: "/stock/", capability: "viewInventory" },
      { label: "Adjustments", href: "/adjustments/", capability: "requestAdjustments" },
      { label: "Period closing & MUR", href: "/periods/", capability: "closePeriods" },
    ],
  },
  {
    label: "Sales & billing",
    items: [
      { label: "Sales orders", href: "/sales-orders/", capability: "manageSalesOrders" },
      { label: "Invoices", href: "/invoices/", capability: "manageBilling" },
      { label: "Payments", href: "/payments/", capability: "manageBilling" },
      { label: "Receivables & SOA", href: "/receivables/", capability: "manageBilling" },
    ],
  },
  {
    label: "Master data",
    items: [
      { label: "Materials & design mixes", href: "/materials/", capability: "viewInventory" },
      { label: "Suppliers, trucks & operators", href: "/suppliers/", capability: "viewSuppliersHaulersTrucks" },
      { label: "Customers", href: "/customers/", capability: "viewCustomers" },
      { label: "Excel import & export", href: "/import/", capability: "importMasterData" },
    ],
  },
  { label: "Reports", items: [{ label: "Reports", href: "/reports/", capability: "viewInventory" }] },
  {
    label: "Administration",
    items: [
      { label: "Users", href: "/users/", capability: "manageUsers" },
      { label: "Audit log", href: "/audit/", capability: "viewAuditLog" },
      { label: "Company settings", href: "/settings/", capability: "manageSettings" },
    ],
  },
];

/** The navigation as seen by one user: items they may not use are removed, empty groups dropped. */
export function navigationFor(can: (capability: Capability) => boolean): NavGroup[] {
  return NAVIGATION.map((group) => ({
    ...group,
    items: group.items.filter((item) => !item.capability || can(item.capability)),
  })).filter((group) => group.items.length > 0);
}
