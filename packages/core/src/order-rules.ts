// Server-side rules for what a cart line, tip and discount may contain.
//
// The POS screen already guides staff through these rules, but the server
// action is the real gate: anything posted to it can be hand-crafted. Every
// function here is pure so the rules are unit-tested without a database.

import type { Cents } from "./calc";

export const MAX_LINE_QUANTITY = 999;

export interface ModifierGroupRule {
  name: string;
  selectionType: "single" | "multiple" | string;
  required: boolean;
  minSelections: number;
  maxSelections: number | null;
  modifierIds: string[];
}

export class OrderRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OrderRuleError";
  }
}

export function assertQuantity(itemName: string, quantity: unknown): number {
  if (
    typeof quantity !== "number" ||
    !Number.isInteger(quantity) ||
    quantity < 1 ||
    quantity > MAX_LINE_QUANTITY
  ) {
    throw new OrderRuleError(
      `${itemName}: quantity must be a whole number from 1 to ${MAX_LINE_QUANTITY}`,
    );
  }
  return quantity;
}

// Checks one line's modifier picks against the item's groups:
// - every pick belongs to one of the item's groups, and none repeats
// - a "single" group takes at most one pick
// - a required group takes at least max(1, minSelections)
// - an optional group that was touched takes at least minSelections
// - no group takes more than maxSelections
export function assertModifierSelection(
  itemName: string,
  groups: ModifierGroupRule[],
  selectedIds: string[],
): void {
  const seen = new Set<string>();
  for (const id of selectedIds) {
    if (seen.has(id)) {
      throw new OrderRuleError(`${itemName}: the same option was picked twice`);
    }
    seen.add(id);
  }

  const owner = new Map<string, ModifierGroupRule>();
  for (const g of groups) for (const id of g.modifierIds) owner.set(id, g);
  for (const id of selectedIds) {
    if (!owner.has(id)) {
      throw new OrderRuleError(`${itemName}: that option isn't offered on this item`);
    }
  }

  for (const g of groups) {
    const count = g.modifierIds.filter((id) => seen.has(id)).length;
    const max =
      g.selectionType === "single"
        ? 1
        : g.maxSelections != null
          ? g.maxSelections
          : Infinity;
    const min = g.required ? Math.max(1, g.minSelections) : count > 0 ? g.minSelections : 0;

    if (count < min) {
      throw new OrderRuleError(
        min === 1
          ? `${itemName}: pick a "${g.name}" option`
          : `${itemName}: pick at least ${min} "${g.name}" options`,
      );
    }
    if (count > max) {
      throw new OrderRuleError(
        max === 1
          ? `${itemName}: pick only one "${g.name}" option`
          : `${itemName}: pick at most ${max} "${g.name}" options`,
      );
    }
  }
}

function assertWholeCents(label: string, value: unknown): Cents {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new OrderRuleError(`${label} must be zero or a positive amount in cents`);
  }
  return value;
}

// Discounts can't go below zero or past the subtotal.
export function assertDiscount(discountCents: unknown, subtotalCents: Cents): Cents {
  const d = assertWholeCents("Discount", discountCents);
  if (d > subtotalCents) {
    throw new OrderRuleError("Discount can't be more than the order subtotal");
  }
  return d;
}

// Tips can't be negative (that would quietly lower the total), and a tip
// larger than `maxTipRatio` × the pre-tip amount is almost always a typo
// (an extra zero), so it's refused rather than charged.
export function assertTip(
  tipCents: unknown,
  preTipTotalCents: Cents,
  maxTipRatio = 1,
): Cents {
  const t = assertWholeCents("Tip", tipCents);
  const cap = Math.round(preTipTotalCents * maxTipRatio);
  if (t > cap) {
    throw new OrderRuleError(
      `Tip can't be more than ${Math.round(maxTipRatio * 100)}% of the order`,
    );
  }
  return t;
}
