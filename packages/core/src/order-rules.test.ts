import { describe, expect, test } from "bun:test";
import {
  assertDiscount,
  assertModifierSelection,
  assertQuantity,
  assertTip,
  MAX_LINE_QUANTITY,
  type ModifierGroupRule,
} from "./order-rules";

const milk: ModifierGroupRule = {
  name: "Milk",
  selectionType: "single",
  required: true,
  minSelections: 0,
  maxSelections: null,
  modifierIds: ["whole", "oat", "almond"],
};
const toppings: ModifierGroupRule = {
  name: "Toppings",
  selectionType: "multiple",
  required: false,
  minSelections: 0,
  maxSelections: 3,
  modifierIds: ["boba", "jelly", "pudding", "foam"],
};
const sauces: ModifierGroupRule = {
  name: "Sauces",
  selectionType: "multiple",
  required: false,
  minSelections: 2,
  maxSelections: null,
  modifierIds: ["ranch", "bbq", "buffalo"],
};

describe("assertModifierSelection", () => {
  const ok = (ids: string[]) => () => assertModifierSelection("Latte", [milk, toppings, sauces], ids);

  test("accepts a valid pick", () => {
    expect(ok(["oat", "boba", "foam"])).not.toThrow();
  });

  test("requires a pick in a required group", () => {
    expect(ok(["boba"])).toThrow('Latte: pick a "Milk" option');
  });

  test("allows only one pick in a single-choice group", () => {
    expect(ok(["oat", "almond"])).toThrow('pick only one "Milk" option');
  });

  test("enforces a group's maximum", () => {
    expect(ok(["oat", "boba", "jelly", "pudding", "foam"])).toThrow(
      'pick at most 3 "Toppings" options',
    );
  });

  test("an optional group may be skipped, but its minimum holds once touched", () => {
    expect(ok(["oat"])).not.toThrow();
    expect(ok(["oat", "ranch"])).toThrow('pick at least 2 "Sauces" options');
    expect(ok(["oat", "ranch", "bbq"])).not.toThrow();
  });

  test("rejects options from another item", () => {
    expect(ok(["oat", "extra-shot"])).toThrow("isn't offered on this item");
  });

  test("rejects the same option twice", () => {
    expect(ok(["oat", "boba", "boba"])).toThrow("picked twice");
  });

  test("a required group's minimum above one is enforced", () => {
    const fillings = { ...sauces, name: "Fillings", required: true, minSelections: 2 };
    expect(() => assertModifierSelection("Dog", [fillings], ["ranch"])).toThrow(
      'pick at least 2 "Fillings" options',
    );
  });
});

describe("assertQuantity", () => {
  test("accepts whole numbers in range", () => {
    expect(assertQuantity("Tea", 1)).toBe(1);
    expect(assertQuantity("Tea", MAX_LINE_QUANTITY)).toBe(MAX_LINE_QUANTITY);
  });

  test.each([0, -1, 1.5, MAX_LINE_QUANTITY + 1, Number.NaN, "2" as unknown as number])(
    "rejects %p",
    (q) => {
      expect(() => assertQuantity("Tea", q)).toThrow("quantity must be a whole number");
    },
  );
});

describe("assertTip", () => {
  test("accepts zero and normal tips", () => {
    expect(assertTip(0, 1000)).toBe(0);
    expect(assertTip(200, 1000)).toBe(200);
    expect(assertTip(1000, 1000)).toBe(1000);
  });

  test("rejects a negative tip, which would lower the total", () => {
    expect(() => assertTip(-500, 1000)).toThrow("Tip must be zero or a positive amount");
  });

  test("rejects fractions of a cent and non-numbers", () => {
    expect(() => assertTip(1.5, 1000)).toThrow();
    expect(() => assertTip(Number.NaN, 1000)).toThrow();
  });

  test("refuses a tip larger than the order (likely an extra zero)", () => {
    expect(() => assertTip(10001, 10000)).toThrow("more than 100% of the order");
    expect(assertTip(15000, 10000, 2)).toBe(15000);
  });
});

describe("assertDiscount", () => {
  test("accepts zero up to the subtotal", () => {
    expect(assertDiscount(0, 500)).toBe(0);
    expect(assertDiscount(500, 500)).toBe(500);
  });

  test("rejects a negative discount and one past the subtotal", () => {
    expect(() => assertDiscount(-1, 500)).toThrow();
    expect(() => assertDiscount(501, 500)).toThrow("more than the order subtotal");
  });
});
