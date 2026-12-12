// Pure helpers for taking a card payment on a countertop reader that the
// server drives (Stripe Terminal smart readers, and later others). The
// adapter fetches state from the processor; these decide what it means for
// the register, so the rules can be tested without a reader.

// What the checkout screen should show while a sale is on the reader.
export type ReaderOutcome =
  | { state: "idle" } // nothing sent yet, or the reader was cleared
  | { state: "waiting" } // the customer can tap, insert or swipe now
  | { state: "approved" } // card approved; settle the order
  | { state: "declined"; message: string } // try again or use another card
  | { state: "canceled" }; // the sale was canceled on the processor side

// The parts of processor state the decision needs.
export type ReaderSnapshot = {
  // Status of the sale's own payment intent on the processor.
  intentStatus: string;
  // The reader's current action, if any, and which sale it is for.
  action: {
    intentId: string | null;
    status: "in_progress" | "succeeded" | "failed";
    failureMessage: string | null;
  } | null;
};

const APPROVED = new Set(["succeeded", "requires_capture"]);

export function readerOutcome(ourIntentId: string, snap: ReaderSnapshot): ReaderOutcome {
  // The payment intent is the source of truth for money: if it went
  // through, the sale is paid whatever the reader screen says now.
  if (APPROVED.has(snap.intentStatus)) return { state: "approved" };
  if (snap.intentStatus === "canceled") return { state: "canceled" };

  // Only trust the reader's action when it is for this sale. A reader
  // shared by two registers may be showing someone else's total.
  const a = snap.action;
  if (!a || a.intentId !== ourIntentId) return { state: "idle" };

  if (a.status === "in_progress") return { state: "waiting" };
  if (a.status === "failed") {
    return {
      state: "declined",
      message: a.failureMessage?.trim() || "The card wasn't accepted. Try again or use another card.",
    };
  }
  // The action finished but the intent hasn't caught up yet.
  return { state: "waiting" };
}

// Stripe reader IDs look like tmr_ followed by letters and digits. Checking
// the shape before calling the processor gives the owner a clear message
// for a typo instead of a raw API error.
export function parseReaderId(raw: string): string {
  const id = raw.trim();
  if (!/^tmr_[A-Za-z0-9]{6,64}$/.test(id)) {
    throw new Error("A Stripe reader ID starts with tmr_. Copy it from Stripe's Terminal page.");
  }
  return id;
}
