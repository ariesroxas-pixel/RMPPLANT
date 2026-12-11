import type { IconName } from "@/components/shell/icons";
import type { Capability } from "./roles";

export interface NavItem {
  label: string;
  href: string;
  icon: IconName;
  /** Hidden from users without this capability. */
  capability?: Capability;
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

export const NAVIGATION: NavGroup[] = [
  {
    label: "Overview",
    items: [
      { label: "Dashboard", href: "/", icon: "dashboard" },
      { label: "Announcements", href: "/announcements/", icon: "megaphone" },
      { label: "Help", href: "/help/", icon: "help" },
    ],
  },
  {
    label: "Receiving",
    items: [
      { label: "Purchase order entry", href: "/purchase-orders/", icon: "filePlus", capability: "recordReceiving" },
      { label: "Receive delivery", href: "/deliveries/", icon: "truck", capability: "recordReceiving" },
      { label: "Purchase order monitoring", href: "/po-monitoring/", icon: "clipboard", capability: "viewOperations" },
      { label: "Receiving log report", href: "/receiving-log/", icon: "fileText", capability: "viewOperations" },
    ],
  },
  {
    label: "Production",
    items: [
      { label: "Loader bucket form - Boulders", href: "/hauling/", icon: "mountain", capability: "recordProduction" },
      {
        label: "Loader bucket form - Aggregates",
        href: "/loader-forms/",
        icon: "bucket",
        capability: "recordProduction",
      },
      { label: "Production summary", href: "/production-summary/", icon: "chart", capability: "viewOperations" },
    ],
  },
  {
    label: "Issuance",
    items: [
      { label: "RS / PO entry", href: "/requisitions/", icon: "slip", capability: "recordIssuance" },
      { label: "Withdrawal slip", href: "/withdrawals/", icon: "packageOut", capability: "recordIssuance" },
      { label: "Issuance monitoring", href: "/issuance-report/", icon: "list", capability: "viewOperations" },
    ],
  },
  {
    label: "Inventory",
    items: [
      { label: "Stock balances", href: "/stock/", icon: "gauge", capability: "viewInventory" },
      { label: "Stock card (movement)", href: "/stock-card/", icon: "clipboard", capability: "viewInventory" },
      {
        label: "Approvals & adjustments",
        href: "/adjustments/",
        icon: "checkSquare",
        capability: "requestCorrections",
      },
      { label: "Period closing & MUR", href: "/periods/", icon: "calendar", capability: "closePeriods" },
    ],
  },
  {
    label: "Master data",
    items: [
      { label: "Materials & conversion factors", href: "/materials/", icon: "layers", capability: "viewInventory" },
      {
        label: "Suppliers, trucks & operators",
        href: "/suppliers/",
        icon: "users",
        capability: "viewSuppliersHaulersTrucks",
      },
      {
        label: "Requesting plants & sites",
        href: "/requesting-units/",
        icon: "building",
        capability: "viewOperations",
      },
      { label: "Excel import & export", href: "/import/", icon: "upload", capability: "importMasterData" },
    ],
  },
  { label: "Reports", items: [{ label: "Reports", href: "/reports/", icon: "chart", capability: "viewInventory" }] },
  {
    label: "Administration",
    items: [
      { label: "Users", href: "/users/", icon: "users", capability: "manageUsers" },
      { label: "Audit log", href: "/audit/", icon: "shield", capability: "viewAuditLog" },
      { label: "Company settings", href: "/settings/", icon: "settings", capability: "manageSettings" },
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
