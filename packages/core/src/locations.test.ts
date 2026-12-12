import { describe, expect, test } from "bun:test";
import { effectiveTaxRate, parseTaxPercent, pickLocation, withNextOrderNumber } from "./locations";

describe("effectiveTaxRate", () => {
  test("a location's own rate wins; otherwise the business rate", () => {
    expect(effectiveTaxRate({ taxRate: 0.09 }, 0.091)).toBe(0.09);
    expect(effectiveTaxRate({ taxRate: 0 }, 0.091)).toBe(0); // tax-free counter
    expect(effectiveTaxRate({ taxRate: null }, 0.091)).toBe(0.091);
    expect(effectiveTaxRate(null, 0.091)).toBe(0.091);
  });
});

describe("parseTaxPercent", () => {
  test("reads percents into decimals", () => {
    expect(parseTaxPercent("9.1")).toBe(0.091);
    expect(parseTaxPercent(" 9.0% ")).toBe(0.09);
    expect(parseTaxPercent("8.875")).toBe(0.08875);
    expect(parseTaxPercent("0")).toBe(0);
  });

  test("blank means use the business rate", () => {
    expect(parseTaxPercent("  ")).toBeNull();
  });

  test.each(["abc", "-1", "9.1.1", "0.091x", "25"])("rejects %p", (v) => {
    expect(() => parseTaxPercent(v)).toThrow();
  });
});

describe("pickLocation", () => {
  const a = { id: "a", active: true };
  const b = { id: "b", active: true };
  const closed = { id: "c", active: false };

  test("uses the picked location while it's active", () => {
    expect(pickLocation([a, b], "b")).toBe(b);
  });

  test("ignores a closed or unknown pick", () => {
    expect(pickLocation([a, closed], "c")).toBe(a);
    expect(pickLocation([a, b], "zzz")).toBeNull();
  });

  test("a single active location needs no pick; several do", () => {
    expect(pickLocation([a, closed], null)).toBe(a);
    expect(pickLocation([a, b], null)).toBeNull();
    expect(pickLocation([closed], null)).toBeNull();
  });
});

describe("withNextOrderNumber", () => {
  const conflict = new Error("unique");
  const isConflict = (e: unknown) => e === conflict;

  test("takes the first free number", async () => {
    const taken = new Set([12, 13]);
    const got = await withNextOrderNumber(
      12,
      async (n) => {
        if (taken.has(n)) throw conflict;
        return n;
      },
      isConflict,
    );
    expect(got).toBe(14);
  });

  test("other errors pass straight through", async () => {
    await expect(
      withNextOrderNumber(1, async () => { throw new Error("db down"); }, isConflict),
    ).rejects.toThrow("db down");
  });

  test("gives up after a few tries", async () => {
    await expect(
      withNextOrderNumber(1, async () => { throw conflict; }, isConflict, 3),
    ).rejects.toThrow("order number");
  });
});
