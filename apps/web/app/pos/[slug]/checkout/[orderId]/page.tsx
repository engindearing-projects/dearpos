import { db } from "@dearpos/db";
import { notFound, redirect } from "next/navigation";
import { fmtMoney } from "@/lib/format";
import { allowSimulatedTap, getStripe } from "@/lib/stripe";
import { getProcessor } from "@/lib/payments";
import { readSession } from "@/lib/session";
import { CheckoutClient } from "./checkout-client";

export default async function CheckoutPage({
  params,
}: {
  params: Promise<{ slug: string; orderId: string }>;
}) {
  const { slug, orderId } = await params;

  const session = await readSession(slug);
  const business = await db.business.findUnique({ where: { slug } });
  if (!business) notFound();
  if (!session || session.businessId !== business.id) {
    redirect(`/pos/${slug}/login` as never);
  }

  const order = await db.order.findFirst({
    where: { id: orderId, businessId: business.id },
    include: { payments: true },
  });
  if (!order) notFound();
  if (order.status === "paid") {
    redirect(`/pos/${slug}/receipt/${order.id}` as never);
  }

  const cardPayment = order.payments.find((p) => p.method === "card");
  const intentId = cardPayment?.stripePaymentIntentId ?? null;

  // Readers at this order's location come first; others at the business
  // follow, so a register can borrow a reader from the next counter.
  const processor = getProcessor();
  const terminals =
    processor.isConfigured() && processor.reader
      ? await db.terminal.findMany({
          where: {
            stripeTerminalId: { not: null },
            location: { businessId: business.id, active: true },
          },
          include: { location: { select: { name: true } } },
          orderBy: { createdAt: "asc" },
        })
      : [];
  const readers = terminals
    .sort(
      (a, b) =>
        Number(b.locationId === order.locationId) -
        Number(a.locationId === order.locationId),
    )
    .map((t) => ({
      id: t.id,
      label:
        t.locationId === order.locationId || !t.location
          ? t.name
          : `${t.name} (${t.location.name})`,
    }));

  return (
    <CheckoutClient
      slug={slug}
      orderId={order.id}
      orderNumber={order.number}
      totalLabel={fmtMoney(order.total)}
      paymentIntentId={intentId}
      stripeConfigured={Boolean(getStripe())}
      allowSimulate={allowSimulatedTap()}
      readers={readers}
    />
  );
}
