import { describe, expect, test } from "bun:test";
import { can } from "./permissions";
import { cafeRetail, restaurant } from "./profiles";

describe("can", () => {
  test("owners and managers manage the business and see reports", () => {
    for (const role of ["owner", "manager"]) {
      expect(can(role, "manageBusiness")).toBe(true);
      expect(can(role, "viewReports")).toBe(true);
    }
  });

  test("cashiers and servers can't reach admin or reports", () => {
    for (const role of ["cashier", "server"]) {
      expect(can(role, "manageBusiness")).toBe(false);
      expect(can(role, "viewReports")).toBe(false);
      expect(can(role, "useRegister")).toBe(true);
      expect(can(role, "useKitchen")).toBe(true);
    }
  });

  test("refunds follow the profile's manager rule", () => {
    expect(can("server", "refund", restaurant)).toBe(false);
    expect(can("manager", "refund", restaurant)).toBe(true);
    expect(can("cashier", "refund", cafeRetail)).toBe(true);
  });

  test("refunds fail closed without a profile, and unknown roles get nothing", () => {
    expect(can("cashier", "refund")).toBe(false);
    expect(can("owner", "refund")).toBe(true);
    expect(can("admin", "useRegister")).toBe(false);
    expect(can("", "manageBusiness")).toBe(false);
  });
});
