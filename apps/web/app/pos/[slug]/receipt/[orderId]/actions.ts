"use server";

import { db, Prisma } from "@dearpos/db";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { readSession } from "@/lib/session";
import { getProcessor } from "@/lib/payments";
import { settleCardIntent } from "@/lib/payments/settle-card";
import { requirePermission } from "@/lib/auth";

const dec = (cents: number) => new Prisma.Decimal(cents).div(100);

const cents = (d: { toString(): string } | number | null | undefined) =>
  d == null ? 0 : Math.round(Number(d.toString()) * 100);

async function loadOrder(slug: string, orderId: string) {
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
  return { order, business };
}

export async function voidOrder(input: { slug: string; orderId: string }) {
  const { order } = await loadOrder(input.slug, input.orderId);

  if (order.status === "voided") return;
  if (order.status === "paid" || order.status === "refunded") {
    throw new Error("Paid orders must be refunded, not voided");
  }

  const processor = getProcessor();
  for (const p of order.payments) {
    if (p.method !== "card" || !p.stripePaymentIntentId) continue;
    await processor.cancel({
      ref: { processor: processor.id, intentId: p.stripePaymentIntentId },
    });
  }

  // Cancel is best-effort and quiet when the card already went through.
  // Check once more so a charged customer's sale isn't voided.
  if (processor.isConfigured()) {
    for (const p of order.payments) {
      if (p.method !== "card" || !p.stripePaymentIntentId) continue;
      const ref = { processor: processor.id, intentId: p.stripePaymentIntentId };
      const status = await processor.lookup({ ref }).then((f) => f.status, () => null);
      if (status === "succeeded") {
        await settleCardIntent(p.stripePaymentIntentId, { source: "register" });
        // Show the receipt, now paid, instead of voiding. A manager can
        // refund it there if the customer shouldn't pay.
        redirect(`/pos/${input.slug}/receipt/${order.id}` as never);
      }
    }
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
  revalidatePath(`/pos/${input.slug}/receipt/${order.id}` as never);
}

type RefundInput = {
  slug: string;
  orderId: string;
  amountCents: number;
  reason?: string;
};

// A refusal the person at the register should read, as opposed to a crash.
class RefundRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RefundRefused";
  }
}

export type RefundResult = { ok: true } | { ok: false; error: string };

// Refusals come back as a result: in production Next.js hides thrown
// messages, so a cashier at a restaurant would see "something went wrong"
// instead of "Ask a manager".
export async function refundOrder(input: RefundInput): Promise<RefundResult> {
  try {
    await performRefund(input);
    return { ok: true };
  } catch (err) {
    const name = (err as Error)?.name;
    if (name === "RefundRefused" || name === "NotAllowedError") {
      return { ok: false, error: (err as Error).message };
    }
    throw err;
  }
}

async function performRefund(input: RefundInput) {
  if (!Number.isFinite(input.amountCents) || input.amountCents <= 0) {
    throw new RefundRefused("Enter a refund amount above zero");
  }
  // Restaurants need a manager for refunds by default; see the profile.
  await requirePermission(input.slug, "refund");

  const { order } = await loadOrder(input.slug, input.orderId);
  if (order.status !== "paid" && order.status !== "refunded") {
    throw new RefundRefused("Only paid orders can be refunded");
  }

  const totalCents = cents(order.total);
  const alreadyRefunded = order.payments.reduce(
    (s, p) => s + cents(p.refundedAmount),
    0,
  );
  const remaining = totalCents - alreadyRefunded;
  if (input.amountCents > remaining) {
    throw new RefundRefused(
      `That's more than is left to refund (${(remaining / 100).toFixed(2)} available)`,
    );
  }

  // Allocate the refund across payments oldest first. In v0.1 there is one
  // payment per order, but the loop is here so split-tender works later.
  let toRefund = input.amountCents;
  const updates: Promise<unknown>[] = [];
  const processor = getProcessor();

  const payments = [...order.payments].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
  );

  for (const p of payments) {
    if (toRefund <= 0) break;
    if (p.status !== "succeeded") continue;
    const refundable = cents(p.amount) - cents(p.refundedAmount);
    if (refundable <= 0) continue;

    const slice = Math.min(toRefund, refundable);

    if (p.method === "card") {
      if (!processor.isConfigured()) {
        throw new RefundRefused(
          "Card refunds need the card processor set up first.",
        );
      }
      if (!p.stripePaymentIntentId) {
        throw new Error("Card payment is missing a processor reference");
      }
      await processor.refund({
        ref: { processor: processor.id, intentId: p.stripePaymentIntentId },
        amountCents: slice,
        ...(input.reason ? { reason: input.reason } : {}),
      });
    }

    updates.push(
      db.payment.update({
        where: { id: p.id },
        data: {
          refundedAmount: dec(cents(p.refundedAmount) + slice),
          status: cents(p.amount) === cents(p.refundedAmount) + slice
            ? "refunded"
            : p.status,
        },
      }),
    );

    toRefund -= slice;
  }

  if (toRefund > 0) {
    throw new Error("Could not allocate the full refund");
  }

  const fullyRefunded = alreadyRefunded + input.amountCents >= totalCents;
  updates.push(
    db.order.update({
      where: { id: order.id },
      data: {
        status: fullyRefunded ? "refunded" : "paid",
        notes: input.reason
          ? [order.notes, `refund: ${input.reason}`].filter(Boolean).join(" · ")
          : order.notes,
      },
    }),
  );

  await db.$transaction(updates as Prisma.PrismaPromise<unknown>[]);

  revalidatePath(`/admin/${input.slug}` as never);
  revalidatePath(`/pos/${input.slug}/receipt/${order.id}` as never);
}

export async function voidAndReturnToPOS(input: {
  slug: string;
  orderId: string;
}) {
  await voidOrder(input);
  redirect(`/pos/${input.slug}` as never);
}
