"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  cancelCardOrder,
  checkReader,
  sendToReader,
  simulateCardSuccess,
  simulateReaderTap,
  type ReaderActionResult,
} from "./actions";

type Reader = { id: string; label: string };

// What the register shows while a reader works on the sale.
type Phase =
  | { at: "ready" }
  | { at: "sending" }
  | { at: "waiting" }
  | { at: "approved" }
  | { at: "problem"; message: string };

const READER_KEY = "dearpos.reader";
const POLL_MS = 2000;

export function CheckoutClient({
  slug,
  orderId,
  orderNumber,
  totalLabel,
  paymentIntentId,
  stripeConfigured,
  allowSimulate,
  readers,
}: {
  slug: string;
  orderId: string;
  orderNumber: number;
  totalLabel: string;
  paymentIntentId: string | null;
  stripeConfigured: boolean;
  allowSimulate: boolean;
  readers: Reader[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [readerId, setReaderId] = useState<string | null>(readers[0]?.id ?? null);
  const [phase, setPhase] = useState<Phase>({ at: "ready" });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Each register remembers the reader it used last.
  useEffect(() => {
    const saved = window.localStorage.getItem(READER_KEY);
    if (saved && readers.some((r) => r.id === saved)) setReaderId(saved);
  }, [readers]);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  function pickReader(id: string) {
    setReaderId(id);
    window.localStorage.setItem(READER_KEY, id);
  }

  function apply(result: ReaderActionResult) {
    if (!result.ok) {
      setPhase({ at: "problem", message: result.error });
      return;
    }
    const o = result.outcome;
    if (o.state === "approved") {
      setPhase({ at: "approved" });
      router.replace((result.receiptUrl ?? `/pos/${slug}/receipt/${orderId}`) as never);
    } else if (o.state === "waiting") {
      setPhase({ at: "waiting" });
      timer.current = setTimeout(poll, POLL_MS);
    } else if (o.state === "declined") {
      setPhase({ at: "problem", message: o.message });
    } else if (o.state === "canceled") {
      setPhase({
        at: "problem",
        message: "The sale was cancelled on the reader. Send it again or cancel the order.",
      });
    } else {
      setPhase({
        at: "problem",
        message: "The reader isn't showing this sale. Send it again.",
      });
    }
  }

  async function poll() {
    if (!readerId) return;
    try {
      apply(await checkReader({ slug, orderId, terminalId: readerId }));
    } catch {
      // A dropped connection shouldn't lose the sale: keep checking.
      timer.current = setTimeout(poll, POLL_MS * 2);
    }
  }

  function send() {
    if (!readerId) return;
    if (timer.current) clearTimeout(timer.current);
    setPhase({ at: "sending" });
    start(async () => {
      apply(await sendToReader({ slug, orderId, terminalId: readerId }));
    });
  }

  function testTap() {
    if (!readerId) return;
    start(async () => {
      const r = await simulateReaderTap({ slug, orderId, terminalId: readerId });
      if (!r.ok) setPhase({ at: "problem", message: r.error });
    });
  }

  function call(fn: () => Promise<unknown>) {
    start(async () => {
      try {
        await fn();
      } catch (err) {
        if (err instanceof Error && err.message.startsWith("NEXT_REDIRECT")) {
          throw err;
        }
        // eslint-disable-next-line no-alert
        alert(err instanceof Error ? err.message : String(err));
      }
    });
  }

  const busy = pending || phase.at === "sending";
  const hasReaders = stripeConfigured && readers.length > 0;

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center px-6 py-12">
      <div className="w-full rounded-2xl border border-[color:var(--color-foreground)]/10 bg-white/70 p-6 text-center shadow-sm">
        <div className="text-xs uppercase tracking-wider text-[color:var(--color-muted)]">
          Order #{orderNumber}
        </div>
        <div className="mt-2 font-[family-name:var(--font-display)] text-4xl font-semibold tabular-nums">
          {totalLabel}
        </div>

        {!stripeConfigured ? (
          <div className="mt-6 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-left text-sm text-amber-900">
            <div className="font-semibold">Stripe is not configured</div>
            <p className="mt-1">
              Set <code className="font-mono">STRIPE_SECRET_KEY</code> in{" "}
              <code className="font-mono">apps/web/.env.local</code> to take card
              payments. Until then, this order is sitting in <em>open</em> state
              and can be cancelled.
            </p>
          </div>
        ) : !hasReaders ? (
          <div className="mt-6 rounded-md border border-[color:var(--color-foreground)]/10 bg-white/60 px-4 py-3 text-left text-sm text-[color:var(--color-muted)]">
            No card reader is set up yet. A manager can add one under Admin,
            Locations and tax, Card readers.
            {paymentIntentId && (
              <span className="mt-1 block font-mono text-xs">{paymentIntentId}</span>
            )}
          </div>
        ) : (
          <div className="mt-6 space-y-3 text-left">
            {readers.length > 1 && (
              <label className="block text-sm">
                Card reader
                <select
                  value={readerId ?? ""}
                  onChange={(e) => pickReader(e.target.value)}
                  disabled={phase.at === "waiting" || busy}
                  className="mt-1 block w-full rounded-md border border-[color:var(--color-foreground)]/15 bg-white/60 px-3 py-2"
                >
                  {readers.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <div
              role="status"
              aria-live="polite"
              className={
                phase.at === "problem"
                  ? "rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
                  : "rounded-md border border-[color:var(--color-foreground)]/10 bg-white/60 px-4 py-3 text-sm"
              }
            >
              {phase.at === "ready" && "Send the total to the reader when the customer is ready."}
              {phase.at === "sending" && "Sending to the reader…"}
              {phase.at === "waiting" && "Waiting for the customer to tap, insert or swipe."}
              {phase.at === "approved" && "Approved. Opening the receipt…"}
              {phase.at === "problem" && phase.message}
            </div>

            {phase.at !== "waiting" && phase.at !== "approved" && (
              <button
                disabled={busy || !readerId}
                onClick={send}
                className="w-full rounded-lg bg-[color:var(--color-accent)] py-3 text-base font-semibold text-white shadow-sm hover:opacity-90 disabled:opacity-60"
              >
                {phase.at === "problem" ? "Send to reader again" : "Send to reader"}
              </button>
            )}

            {allowSimulate && phase.at === "waiting" && (
              <button
                disabled={pending}
                onClick={testTap}
                className="w-full rounded-lg border border-[color:var(--color-foreground)]/15 py-2.5 text-sm font-medium hover:bg-[color:var(--color-foreground)]/5 disabled:opacity-60"
              >
                Test tap on simulated reader
              </button>
            )}
          </div>
        )}

        {allowSimulate && !hasReaders && (
          <button
            disabled={pending}
            onClick={() => call(() => simulateCardSuccess({ slug, orderId }))}
            className="mt-6 w-full rounded-lg bg-[color:var(--color-accent)] py-3 text-base font-semibold text-white shadow-sm hover:opacity-90 disabled:opacity-60"
          >
            {pending ? "Working…" : "Simulate successful tap (dev)"}
          </button>
        )}

        <button
          disabled={pending || phase.at === "approved"}
          onClick={() => {
            if (confirm("Cancel this order and void the card payment?")) {
              if (timer.current) clearTimeout(timer.current);
              call(() => cancelCardOrder({ slug, orderId, terminalId: readerId }));
            }
          }}
          className="mt-3 w-full rounded-lg border border-[color:var(--color-foreground)]/15 py-2.5 text-sm font-medium hover:bg-[color:var(--color-foreground)]/5 disabled:opacity-60"
        >
          Cancel order
        </button>
      </div>
    </main>
  );
}
