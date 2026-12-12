// Multi-location helpers. A business can have several counters or stores;
// each may sit in a different sales-tax district, so a location can carry
// its own rate and falls back to the business's rate when it has none.

export const MAX_TAX_RATE = 0.2; // no US combined sales tax is near 20%

export interface LocationLike {
  id: string;
  active: boolean;
  taxRate?: number | null;
}

export function effectiveTaxRate(
  location: Pick<LocationLike, "taxRate"> | null | undefined,
  businessTaxRate: number,
): number {
  const r = location?.taxRate;
  return r != null && Number.isFinite(r) ? r : businessTaxRate;
}

// Parses a rate typed as a percent ("9.1", "9.1%") into a decimal (0.091).
// Returns null for an empty field (meaning "use the business rate").
export function parseTaxPercent(input: string): number | null {
  const t = input.trim().replace(/%$/, "").trim();
  if (t === "") return null;
  if (!/^\d{1,2}(\.\d{1,4})?$/.test(t)) {
    throw new Error("Enter the tax rate as a percent, like 9.1");
  }
  const rate = Math.round(Number(t) * 10000) / 1000000;
  if (rate > MAX_TAX_RATE) {
    throw new Error(`Tax rate can't be over ${MAX_TAX_RATE * 100}%`);
  }
  return rate;
}

// Which location a register works for: the one the staff member picked at
// sign-in if it's still active, otherwise the business's only active
// location. With several active locations and no valid pick, returns null
// so the caller asks.
export function pickLocation<T extends LocationLike>(
  locations: T[],
  chosenId: string | null | undefined,
): T | null {
  const active = locations.filter((l) => l.active);
  if (chosenId) {
    const chosen = active.find((l) => l.id === chosenId);
    if (chosen) return chosen;
  }
  return active.length === 1 ? active[0]! : null;
}

// Order numbers restart each business day. Two registers ringing at the same
// moment can both read "12 orders so far", so the database has a unique
// index on (business, day, number) and the caller retries with the next
// number. This wraps that loop so it's tested without a database.
export async function withNextOrderNumber<T>(
  firstGuess: number,
  attempt: (n: number) => Promise<T>,
  isConflict: (err: unknown) => boolean,
  maxTries = 8,
): Promise<T> {
  let n = firstGuess;
  for (let i = 0; i < maxTries; i++) {
    try {
      return await attempt(n);
    } catch (err) {
      if (!isConflict(err)) throw err;
      n += 1;
    }
  }
  throw new Error("Couldn't assign an order number; please try again");
}
