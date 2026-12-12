"use server";

import { db } from "@dearpos/db";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { allowSimulatedTap } from "@/lib/stripe";
import { getProcessor, type CardReaderOps } from "@/lib/payments";
import type { ReaderOutcome } from "@dearpos/core";
import { readSession } from "@/lib/session";

// Captures the PaymentIntent server-side, marks the Payment succeeded, and
// closes the Order. Used both by real Terminal flows (after the SDK returns
// a captured intent) and by the dev-only simulate-tap button.
async function finalizeCardPayment(slug: string, orderId: string) {
  const session = await readSession(slug);
  const business = await db.business.findUnique({ where: { slug } });
  if (!business) throw new Error("Business not found");
  if (!session || session.businessId !== business.id) {
    throw new Error("Not signed in");
  }

  const order = await db.order.findFirst({
    where: { id: orderId, businessId: business.id },
    include: { payments: true },
  });
  if (!order) throw new Error("Order not found");
  if (order.status === "paid") return order.id;

  const cardPayment = order.payments.find((p) => p.method === "card");
  if (!cardPayment) throw new Error("No card payment on this order");

  await db.$transaction([
    db.payment.update({
      where: { id: cardPayment.id },
      data: { status: "succeeded" },
    }),
    db.order.update({
      where: { id: order.id },
      data: { status: "paid", closedAt: new Date() },
    }),
  ]);

  revalidatePath(`/admin/${slug}` as never);
  return order.id;
}

export async function simulateCardSuccess(input: {
  slug: string;
  orderId: string;
}) {
  if (!allowSimulatedTap()) {
    throw new Error("Simulated tap is disabled in production");
  }
  const id = await finalizeCardPayment(input.slug, input.orderId);
  redirect(`/pos/${input.slug}/receipt/${id}` as never);
}

// Captures (when needed) the card payment, marks it succeeded and closes the
// order. Safe to call twice: a paid order is left alone.
async function settleCard(input: {
  slug: string;
  orderId: string;
  paymentIntentId: string;
}) {
  const processor = getProcessor();
  if (!processor.isConfigured()) {
    throw new Error(`Processor '${processor.id}' is not configured`);
  }

  const session = await readSession(input.slug);
  const business = await db.business.findUnique({ where: { slug: input.slug } });
  if (!business) throw new Error("Business not found");
  if (!session || session.businessId !== business.id) {
    throw new Error("Not signed in");
  }

  const payment = await db.payment.findFirst({
    where: {
      stripePaymentIntentId: input.paymentIntentId,
      orderId: input.orderId,
      order: { businessId: business.id },
    },
    include: { order: true },
  });
  if (!payment) throw new Error("Payment not found for this intent");
  if (payment.order.status === "paid") return;

  const captured = await processor.capture({
    ref: { processor: processor.id, intentId: input.paymentIntentId },
  });

  await db.$transaction([
    db.payment.update({
      where: { id: payment.id },
      data: {
        status: "succeeded",
        stripeChargeId: captured.ref.chargeId ?? null,
      },
    }),
    db.order.update({
      where: { id: input.orderId },
      data: { status: "paid", closedAt: new Date() },
    }),
  ]);

  // v0.2 plug: emit OrderClosed here so InventoryComponent deductions run
  // on the closed order regardless of which processor handled the card.

  revalidatePath(`/admin/${input.slug}` as never);
}

// Capture an actual PaymentIntent the Terminal SDK has confirmed.
// The Terminal flow on the client should have status === "requires_capture"
// or "succeeded" by the time we get here.
export async function captureCardPayment(input: {
  slug: string;
  orderId: string;
  paymentIntentId: string;
}) {
  await settleCard(input);
  redirect(`/pos/${input.slug}/receipt/${input.orderId}` as never);
}

// ---- Countertop card readers --------------------------------------------
//
// The register never talks to the reader. It asks the server to send the
// sale to a reader, then checks back every couple of seconds. When the
// reader approves the card, the server settles the order itself, so a closed
// browser tab can't leave a charged card on an open order: the next check
// (from any register) finishes it.

export type ReaderActionResult =
  | { ok: true; outcome: ReaderOutcome; receiptUrl?: string }
  | { ok: false; error: string };

class ReaderRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReaderRefused";
  }
}

async function readerContext(input: {
  slug: string;
  orderId: string;
  terminalId: string;
}) {
  const processor = getProcessor();
  const ops: CardReaderOps | undefined = processor.reader;
  if (!processor.isConfigured() || !ops) {
    throw new ReaderRefused("Card readers aren't set up yet. Add the processor's keys first.");
  }

  const session = await readSession(input.slug);
  const business = await db.business.findUnique({ where: { slug: input.slug } });
  if (!business) throw new ReaderRefused("Business not found");
  if (!session || session.businessId !== business.id) {
    throw new ReaderRefused("You're signed out. Sign in again to finish the sale.");
  }

  const order = await db.order.findFirst({
    where: { id: input.orderId, businessId: business.id },
    include: { payments: true },
  });
  if (!order) throw new ReaderRefused("That order isn't here anymore.");
  const payment = order.payments.find(
    (p) => p.method === "card" && p.stripePaymentIntentId,
  );
  if (!payment?.stripePaymentIntentId) {
    throw new ReaderRefused("This order has no card payment to collect.");
  }

  const terminal = await db.terminal.findFirst({
    where: { id: input.terminalId, location: { businessId: business.id } },
  });
  if (!terminal?.stripeTerminalId) {
    throw new ReaderRefused("Pick a card reader first.");
  }

  return {
    ops,
    order,
    terminal,
    sale: {
      ref: { processor: processor.id, intentId: payment.stripePaymentIntentId },
      readerId: terminal.stripeTerminalId,
    },
  };
}

function refusal(err: unknown): { ok: false; error: string } {
  const name = (err as Error)?.name;
  if (err instanceof ReaderRefused || name === "ReaderRefused" || name === "ReaderError") {
    return { ok: false, error: (err as Error).message };
  }
  throw err;
}

// Sends this order's total to the reader so the customer can tap or insert.
export async function sendToReader(input: {
  slug: string;
  orderId: string;
  terminalId: string;
}): Promise<ReaderActionResult> {
  try {
    const { ops, order, terminal, sale } = await readerContext(input);
    if (order.status === "paid") {
      return { ok: true, outcome: { state: "approved" }, receiptUrl: `/pos/${input.slug}/receipt/${order.id}` };
    }
    if (order.status !== "open") {
      throw new ReaderRefused("This order was cancelled. Ring it up again.");
    }
    await ops.present(sale);
    await db.terminal.update({
      where: { id: terminal.id },
      data: { lastSeenAt: new Date() },
    });
    return { ok: true, outcome: { state: "waiting" } };
  } catch (err) {
    return refusal(err);
  }
}

// Asks the processor how the reader is getting on. Settles the order the
// moment the card is approved.
export async function checkReader(input: {
  slug: string;
  orderId: string;
  terminalId: string;
}): Promise<ReaderActionResult> {
  try {
    const { ops, order, sale } = await readerContext(input);
    const receiptUrl = `/pos/${input.slug}/receipt/${order.id}`;
    if (order.status === "paid") {
      return { ok: true, outcome: { state: "approved" }, receiptUrl };
    }
    const outcome = await ops.check(sale);
    if (outcome.state === "approved") {
      await settleCard({
        slug: input.slug,
        orderId: order.id,
        paymentIntentId: sale.ref.intentId,
      });
      return { ok: true, outcome, receiptUrl };
    }
    return { ok: true, outcome };
  } catch (err) {
    return refusal(err);
  }
}

// Test keys only: makes a simulated reader act as if a card was tapped.
export async function simulateReaderTap(input: {
  slug: string;
  orderId: string;
  terminalId: string;
}): Promise<ReaderActionResult> {
  try {
    if (!allowSimulatedTap()) {
      throw new ReaderRefused("Test taps are turned off on this register.");
    }
    const { ops, sale } = await readerContext(input);
    if (!ops.simulateTap) {
      throw new ReaderRefused("This card processor has no test reader.");
    }
    await ops.simulateTap(sale.readerId);
    return { ok: true, outcome: { state: "waiting" } };
  } catch (err) {
    return refusal(err);
  }
}

export async function cancelCardOrder(input: {
  slug: string;
  orderId: string;
  terminalId?: string | null;
}) {
  const session = await readSession(input.slug);
  const business = await db.business.findUnique({ where: { slug: input.slug } });
  if (!business) throw new Error("Business not found");
  if (!session || session.businessId !== business.id) {
    throw new Error("Not signed in");
  }

  const order = await db.order.findFirst({
    where: { id: input.orderId, businessId: business.id },
    include: { payments: true },
  });
  if (!order) throw new Error("Order not found");
  if (order.status === "paid") {
    throw new Error("Order is already paid; refund instead");
  }

  // Best-effort cancel via the processor. If it's gone or the intent is
  // already terminal, we still void the local order.
  const processor = getProcessor();
  // Clear the reader only if it's still showing this order's sale, so a
  // cancel here never stops another register's customer mid-tap.
  if (input.terminalId && processor.isConfigured() && processor.reader) {
    const terminal = await db.terminal.findFirst({
      where: { id: input.terminalId, location: { businessId: business.id } },
    });
    const card = order.payments.find((p) => p.method === "card" && p.stripePaymentIntentId);
    if (terminal?.stripeTerminalId && card?.stripePaymentIntentId) {
      const sale = {
        ref: { processor: processor.id, intentId: card.stripePaymentIntentId },
        readerId: terminal.stripeTerminalId,
      };
      let now: ReaderOutcome | null = null;
      try {
        now = await processor.reader.check(sale);
        if (now.state === "waiting") await processor.reader.clear(sale.readerId);
      } catch {
        // Reader unreachable: cancelling the payment below still stops it.
      }
      // The card went through just before Cancel was pressed: keep the sale
      // rather than void an order whose customer was charged.
      if (now?.state === "approved") {
        await settleCard({
          slug: input.slug,
          orderId: order.id,
          paymentIntentId: card.stripePaymentIntentId,
        });
        redirect(`/pos/${input.slug}/receipt/${order.id}` as never);
      }
    }
  }
  for (const p of order.payments) {
    if (p.method !== "card" || !p.stripePaymentIntentId) continue;
    await processor.cancel({
      ref: { processor: processor.id, intentId: p.stripePaymentIntentId },
    });
  }

  await db.$transaction([
    db.payment.updateMany({
      where: { orderId: order.id, status: "pending" },
      data: { status: "failed" },
    }),
    db.order.update({
      where: { id: order.id },
      data: { status: "voided", closedAt: new Date() },
    }),
  ]);

  revalidatePath(`/admin/${input.slug}` as never);
  redirect(`/pos/${input.slug}` as never);
}
