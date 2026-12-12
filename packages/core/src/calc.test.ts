import { describe, expect, test } from "bun:test";
import { computeTotals, fromDollars, lineTotalCents, toDollars } from "./calc";

const line = (unitPriceCents: number, taxable = true, quantity = 1) => ({
  unitPriceCents,
  modifierDeltaCents: 0,
  quantity,
  taxable,
});

describe("computeTotals", () => {
  test("taxes taxable lines only", () => {
    const t = computeTotals({ lines: [line(1000), line(500, false)], taxRate: 0.1 });
    expect(t).toEqual({
      subtotalCents: 1500,
      taxCents: 100,
      tipCents: 0,
      discountCents: 0,
      totalCents: 1600,
    });
  });

  test("spreads an order discount across taxed and untaxed lines", () => {
    // $10 taxed drink + $10 untaxed beans, $10 off the order.
    // Half the discount lands on the taxed drink, so $5 stays taxable.
    const t = computeTotals({
      lines: [line(1000), line(1000, false)],
      taxRate: 0.1,
      discountCents: 1000,
    });
    expect(t.taxCents).toBe(50);
    expect(t.totalCents).toBe(1050);
  });

  test("a discount on an all-taxed order lowers tax by the full amount", () => {
    const t = computeTotals({ lines: [line(2000)], taxRate: 0.091, discountCents: 500 });
    expect(t.taxCents).toBe(Math.round(1500 * 0.091));
    expect(t.totalCents).toBe(1500 + 137);
  });

  test("caps the discount at the subtotal and never goes negative", () => {
    const t = computeTotals({ lines: [line(300)], taxRate: 0.1, discountCents: 900 });
    expect(t.discountCents).toBe(300);
    expect(t.taxCents).toBe(0);
    expect(t.totalCents).toBe(0);
  });

  test("adds the tip after tax", () => {
    const t = computeTotals({ lines: [line(1000, true, 2)], taxRate: 0.09, tipCents: 360 });
    expect(t.subtotalCents).toBe(2000);
    expect(t.taxCents).toBe(180);
    expect(t.totalCents).toBe(2540);
  });

  test("an empty cart totals zero", () => {
    expect(computeTotals({ lines: [], taxRate: 0.1, discountCents: 100 }).totalCents).toBe(0);
  });
});

describe("helpers", () => {
  test("lineTotalCents multiplies price plus modifiers by quantity", () => {
    expect(
      lineTotalCents({ unitPriceCents: 450, modifierDeltaCents: 75, quantity: 3, taxable: true }),
    ).toBe(1575);
  });

  test("dollar conversions round to the cent", () => {
    expect(fromDollars("12.50")).toBe(1250);
    expect(fromDollars(0.1 + 0.2)).toBe(30);
    expect(toDollars(1305)).toBe("13.05");
  });
});
