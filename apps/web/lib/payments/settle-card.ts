import { db } from "@dearpos/db";
import {
  CHARGED_AFTER_VOID_NOTE,
  decideCardSettlement,
  isDueForReconcile,
  type SettlementDecision,
} from "@dearpos/core";
import { revalidatePath } from "next/cache";
import { getProcessor } from "./processor";

// Closes the order behind one card payment if the processor says the card
// went through. Shared by the register's own check, the Stripe webhook and
// the reconcile sweep, so a sale settles the same way whichever gets there
// first. Safe to call any number of times, from several places at once.
//
// Takes no session: callers that act for a person check who they are first.
// The webhook is trusted because its signature was verified; the sweep runs
// only with the cron secret.
export async function settleCardIntent(
  intentId: string,
  opts: { source: "register" | "webhook" | "reconcile" },
): Promise<SettlementDecision> {
  const processor = getProcessor();
  if (!processor.isConfigured()) {
    return { action: "none", reason: "card processor isn't configured" };
  }

  const payment = await db.payment.findFirst({
    where: { stripePaymentIntentId: intentId, method: "card" },
    include: { order: { include: { business: true } } },
  });
  if (!payment) return { action: "none", reason: "no DearPOS payment for this intent" };

  const ref = { processor: processor.id, intentId };
  const facts = await processor.lookup({ ref });
  const decision = decideCardSettlement(
    facts,
    {
      orderId: payment.orderId,
      orderStatus: payment.order.status,
      paymentStatus: payment.status,
      amountCents: Math.round(Number(payment.amount.toString()) * 100),
      currency: payment.order.business.currency,
    },
    { liveKeys: processor.isLive() },
  );

  if (decision.action === "flag") {
    // Leave the books alone; a person has to look at this one.
    console.warn(
      `[card-settle] ${opts.source}: order ${payment.orderId}, intent ${intentId}: ${decision.reason}`,
    );
    return decision;
  }
  if (decision.action === "none") return decision;

  // Captures if the processor is holding the money; a no-op once captured.
  const captured = await processor.capture({ ref });

  const from = decision.action === "settle" ? ["open", "sent"] : ["voided"];
  const changed = await db.$transaction(async (tx) => {
    // Only the first caller to get here moves the order; the rest see 0 rows.
    const moved = await tx.order.updateMany({
      where: { id: payment.orderId, status: { in: from } },
      data: {
        status: "paid",
        closedAt: new Date(),
        ...(decision.action === "settle-after-void"
          ? {
              notes: payment.order.notes
                ? `${payment.order.notes}\n${CHARGED_AFTER_VOID_NOTE}`
                : CHARGED_AFTER_VOID_NOTE,
            }
          : {}),
      },
    });
    if (moved.count === 0) return false;
    await tx.payment.update({
      where: { id: payment.id },
      data: { status: "succeeded", stripeChargeId: captured.ref.chargeId ?? null },
    });
    return true;
  });

  if (changed) {
    if (decision.action === "settle-after-void") {
      console.warn(
        `[card-settle] ${opts.source}: order ${payment.orderId} was charged after it was cancelled; kept as paid for refund`,
      );
    }
    // v0.2 plug: emit OrderClosed here so InventoryComponent deductions run.
    revalidatePath(`/admin/${payment.order.business.slug}` as never);
  }
  return changed ? decision : { action: "none", reason: "another check settled it first" };
}

export type ReconcileSummary = {
  checked: number;
  settled: number;
  flagged: number;
  errors: number;
};

// Looks again at card payments that never finished on the register: a tab
// closed after the customer tapped, a reader that lost Wi-Fi, a webhook that
// didn't arrive. Also re-checks recently cancelled card sales, in case the
// card went through just as the cashier pressed Cancel.
export async function reconcileCardPayments(
  opts: { minAgeMinutes?: number; maxAgeHours?: number; limit?: number } = {},
): Promise<ReconcileSummary> {
  const minAgeMinutes = opts.minAgeMinutes ?? 2;
  const maxAgeHours = opts.maxAgeHours ?? 48;
  const now = new Date();
  const since = new Date(now.getTime() - maxAgeHours * 3_600_000);

  const candidates = await db.payment.findMany({
    where: {
      method: "card",
      stripePaymentIntentId: { not: null },
      createdAt: { gte: since },
      OR: [
        { status: "pending", order: { status: { in: ["open", "sent"] } } },
        { status: "failed", order: { status: "voided" } },
      ],
    },
    orderBy: { createdAt: "asc" },
    take: opts.limit ?? 50,
  });

  const summary: ReconcileSummary = { checked: 0, settled: 0, flagged: 0, errors: 0 };
  for (const p of candidates) {
    if (!p.stripePaymentIntentId) continue;
    if (!isDueForReconcile(p.createdAt, now, { minAgeMinutes, maxAgeHours })) continue;
    summary.checked++;
    try {
      const d = await settleCardIntent(p.stripePaymentIntentId, { source: "reconcile" });
      if (d.action === "settle" || d.action === "settle-after-void") summary.settled++;
      if (d.action === "flag") summary.flagged++;
    } catch (err) {
      summary.errors++;
      console.error(`[card-settle] reconcile failed for payment ${p.id}:`, err);
    }
  }
  return summary;
}
