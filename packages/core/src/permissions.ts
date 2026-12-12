// Who may do what. Roles are stored on Staff.role as plain strings.
//
// Owners and managers run the business: catalog, staff, branding, reports
// and refunds. Cashiers and servers ring up sales and work the kitchen
// screen; they may refund only when the business profile says refunds
// don't need a manager.

import type { BusinessProfile } from "./profile-types";

export const ROLES = ["owner", "manager", "cashier", "server"] as const;
export type Role = (typeof ROLES)[number];

export type Permission =
  | "useRegister"     // ring up, take payment, void an unpaid order
  | "useKitchen"      // see and bump kitchen tickets
  | "refund"          // refund a paid order
  | "viewReports"     // orders list, Z-report, dashboard
  | "manageBusiness"; // items, modifiers, staff, PINs, branding

const MANAGERS: readonly string[] = ["owner", "manager"];

export function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}

export function can(
  role: string,
  permission: Permission,
  profile?: Pick<BusinessProfile, "defaults">,
): boolean {
  if (!isRole(role)) return false;
  switch (permission) {
    case "useRegister":
    case "useKitchen":
      return true;
    case "viewReports":
    case "manageBusiness":
      return MANAGERS.includes(role);
    case "refund":
      if (MANAGERS.includes(role)) return true;
      // Unknown profile: fail closed.
      return profile ? !profile.defaults.requireManagerForRefund : false;
  }
}
