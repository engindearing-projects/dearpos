import { describe, expect, test } from "bun:test";
import { parseReaderId, readerOutcome } from "./card-reader";

const PI = "pi_ours";

describe("readerOutcome", () => {
  test("an approved intent is paid, whatever the reader shows", () => {
    expect(readerOutcome(PI, { intentStatus: "succeeded", action: null })).toEqual({ state: "approved" });
    expect(
      readerOutcome(PI, {
        intentStatus: "requires_capture",
        action: { intentId: "pi_other", status: "in_progress", failureMessage: null },
      }),
    ).toEqual({ state: "approved" });
  });

  test("a canceled intent is canceled", () => {
    expect(readerOutcome(PI, { intentStatus: "canceled", action: null })).toEqual({ state: "canceled" });
  });

  test("nothing on the reader means idle", () => {
    expect(readerOutcome(PI, { intentStatus: "requires_payment_method", action: null })).toEqual({ state: "idle" });
  });

  test("the reader working on another sale is not ours", () => {
    expect(
      readerOutcome(PI, {
        intentStatus: "requires_payment_method",
        action: { intentId: "pi_other", status: "failed", failureMessage: "Declined" },
      }),
    ).toEqual({ state: "idle" });
  });

  test("in progress on our sale means waiting for the card", () => {
    expect(
      readerOutcome(PI, {
        intentStatus: "requires_payment_method",
        action: { intentId: PI, status: "in_progress", failureMessage: null },
      }),
    ).toEqual({ state: "waiting" });
  });

  test("a failed action passes on the reader's message", () => {
    expect(
      readerOutcome(PI, {
        intentStatus: "requires_payment_method",
        action: { intentId: PI, status: "failed", failureMessage: "Your card was declined." },
      }),
    ).toEqual({ state: "declined", message: "Your card was declined." });
  });

  test("a failed action with no message gets a plain one", () => {
    const out = readerOutcome(PI, {
      intentStatus: "requires_payment_method",
      action: { intentId: PI, status: "failed", failureMessage: "  " },
    });
    expect(out.state).toBe("declined");
    if (out.state === "declined") expect(out.message).toMatch(/another card/);
  });

  test("a finished action before the intent updates keeps waiting", () => {
    expect(
      readerOutcome(PI, {
        intentStatus: "processing",
        action: { intentId: PI, status: "succeeded", failureMessage: null },
      }),
    ).toEqual({ state: "waiting" });
  });
});

describe("parseReaderId", () => {
  test("accepts a Stripe reader ID and trims it", () => {
    expect(parseReaderId("  tmr_FDOt2wlRZEdpd7  ")).toBe("tmr_FDOt2wlRZEdpd7");
  });
  test.each(["", "tmr_", "pi_123456789", "tmr_abc def", "TMR_123456789", "tmr_" + "a".repeat(65)])(
    "rejects %p",
    (raw) => {
      expect(() => parseReaderId(raw)).toThrow(/tmr_/);
    },
  );
});
