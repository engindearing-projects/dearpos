import { describe, expect, test } from "bun:test";
import {
  decideCardSettlement,
  isDueForReconcile,
  type CardIntentFacts,
  type LocalCardPayment,
} from "./card-settlement";

const intent = (over: Partial<CardIntentFacts> = {}): CardIntentFacts => ({
  intentId: "pi_1",
  status: "succeeded",
  amountCents: 1250,
  currency: "usd",
  livemode: false,
  orderId: "ord_1",
  ...over,
});

const local = (over: Partial<LocalCardPayment> = {}): LocalCardPayment => ({
  orderId: "ord_1",
  orderStatus: "open",
  paymentStatus: "pending",
  amountCents: 1250,
  currency: "USD",
  ...over,
});

const test_ = { liveKeys: false };

describe("decideCardSettlement", () => {
  test("an approved card closes an open order", () => {
    expect(decideCardSettlement(intent(), local(), test_)).toEqual({ action: "settle" });
    expect(decideCardSettlement(intent({ status: "requires_capture" }), local(), test_)).toEqual({
      action: "settle",
    });
  });

  test("an order already sent to the kitchen still closes", () => {
    expect(decideCardSettlement(intent(), local({ orderStatus: "sent" }), test_)).toEqual({
      action: "settle",
    });
  });

  test("a paid or refunded order is left alone, so repeats are safe", () => {
    expect(decideCardSettlement(intent(), local({ orderStatus: "paid" }), test_).action).toBe("none");
    expect(decideCardSettlement(intent(), local({ orderStatus: "refunded" }), test_).action).toBe("none");
  });

  test("a card that isn't approved yet changes nothing", () => {
    for (const status of ["requires_payment_method", "processing", "canceled", "requires_action"]) {
      expect(decideCardSettlement(intent({ status }), local(), test_).action).toBe("none");
    }
  });

  test("test and live never mix", () => {
    expect(decideCardSettlement(intent({ livemode: true }), local(), test_).action).toBe("none");
    expect(decideCardSettlement(intent({ livemode: false }), local(), { liveKeys: true }).action).toBe("none");
    expect(decideCardSettlement(intent({ livemode: true }), local(), { liveKeys: true }).action).toBe("settle");
  });

  test("a payment made for another order is flagged, not settled", () => {
    expect(decideCardSettlement(intent({ orderId: "ord_2" }), local(), test_).action).toBe("flag");
  });

  test("a different amount or currency is flagged", () => {
    expect(decideCardSettlement(intent({ amountCents: 1200 }), local(), test_).action).toBe("flag");
    expect(decideCardSettlement(intent({ currency: "cad" }), local(), test_).action).toBe("flag");
  });

  test("a card charged after the sale was cancelled keeps the money on the books", () => {
    expect(decideCardSettlement(intent(), local({ orderStatus: "voided", paymentStatus: "failed" }), test_)).toEqual({
      action: "settle-after-void",
    });
  });

  test("a missing order id in metadata still settles by the saved payment", () => {
    expect(decideCardSettlement(intent({ orderId: null }), local(), test_).action).toBe("settle");
  });
});

describe("isDueForReconcile", () => {
  const now = new Date("2026-12-19T12:00:00Z");
  const opts = { minAgeMinutes: 2, maxAgeHours: 48 };
  const ago = (ms: number) => new Date(now.getTime() - ms);

  test("skips payments a register is probably still checking", () => {
    expect(isDueForReconcile(ago(60_000), now, opts)).toBe(false);
  });
  test("picks up payments a few minutes old", () => {
    expect(isDueForReconcile(ago(5 * 60_000), now, opts)).toBe(true);
  });
  test("stops after the window", () => {
    expect(isDueForReconcile(ago(49 * 3_600_000), now, opts)).toBe(false);
  });
});
