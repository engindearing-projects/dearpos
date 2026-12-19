// Pure rules for closing an order whose card payment went through somewhere
// other than the register screen: a Stripe webhook, or the reconcile sweep
// that checks pending card payments. The register's own check uses the same
// rules, so all three paths agree on what "paid" means.
//
// The processor's record of the payment is the source of truth for money.
// These rules only decide what the local order should become.

// What the processor says about one card payment, in processor-neutral terms.
export type CardIntentFacts = {
  intentId: string;
  // "succeeded" and "requires_capture" mean the customer's card was approved.
  status: string;
  // Cents the processor collected (or holds, for requires_capture).
  amountCents: number;
  currency: string;
  // True when the payment happened on a live (real money) account.
  livemode: boolean;
  // The DearPOS order id the payment was created for, from its metadata.
  orderId: string | null;
};

// What DearPOS has saved for the same payment.
export type LocalCardPayment = {
  orderId: string;
  orderStatus: string; // "open" | "sent" | "paid" | "voided" | "refunded"
  paymentStatus: string; // "pending" | "succeeded" | "refunded" | "failed"
  amountCents: number;
  currency: string;
};

export type SettlementDecision =
  // Close the order as paid.
  | { action: "settle" }
  // The card was charged after the sale was cancelled at the register. Keep
  // the money on the books as a paid order so a manager can refund it.
  | { action: "settle-after-void" }
  // Nothing to do (not approved yet, already closed, wrong account mode).
  | { action: "none"; reason: string }
  // Something doesn't add up. Leave the order alone and tell a person.
  | { action: "flag"; reason: string };

const APPROVED = new Set(["succeeded", "requires_capture"]);

export function decideCardSettlement(
  intent: CardIntentFacts,
  local: LocalCardPayment,
  opts: { liveKeys: boolean },
): SettlementDecision {
  // A test event must never close an order on a live install, or the
  // other way round. This also keeps a shared test webhook from touching
  // real books.
  if (intent.livemode !== opts.liveKeys) {
    return { action: "none", reason: "event is from the other Stripe mode" };
  }

  if (!APPROVED.has(intent.status)) {
    return { action: "none", reason: `payment is ${intent.status}` };
  }

  if (intent.orderId && intent.orderId !== local.orderId) {
    return { action: "flag", reason: "payment belongs to a different order" };
  }

  if (local.orderStatus === "paid" || local.orderStatus === "refunded") {
    return { action: "none", reason: "order is already closed" };
  }

  if (intent.currency.toLowerCase() !== local.currency.toLowerCase()) {
    return { action: "flag", reason: "currency doesn't match the order" };
  }
  if (intent.amountCents !== local.amountCents) {
    return {
      action: "flag",
      reason: `card collected ${intent.amountCents} cents but the order expects ${local.amountCents}`,
    };
  }

  if (local.orderStatus === "voided") return { action: "settle-after-void" };
  if (local.orderStatus === "open" || local.orderStatus === "sent") {
    return { action: "settle" };
  }
  return { action: "flag", reason: `order is in an unknown state: ${local.orderStatus}` };
}

// The note left on an order that was charged after it was cancelled.
export const CHARGED_AFTER_VOID_NOTE =
  "Card was charged after this sale was cancelled. Refund it if the customer didn't get their order.";

// Which pending card payments the reconcile sweep should look at. Young
// payments are skipped because a register is probably still checking them.
export function isDueForReconcile(
  createdAt: Date,
  now: Date,
  opts: { minAgeMinutes: number; maxAgeHours: number },
): boolean {
  const age = now.getTime() - createdAt.getTime();
  return age >= opts.minAgeMinutes * 60_000 && age <= opts.maxAgeHours * 3_600_000;
}
