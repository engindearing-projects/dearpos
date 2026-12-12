"use server";

import { db, Prisma } from "@dearpos/db";
import {
  assertDiscount,
  assertModifierSelection,
  assertQuantity,
  assertTip,
  computeTotals,
  effectiveTaxRate,
  OrderRuleError,
  pickLocation,
  withNextOrderNumber,
} from "@dearpos/core";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { businessDayYMD, startOfBusinessDay } from "@/lib/business-day";
import { readSession } from "@/lib/session";
import { getStripe } from "@/lib/stripe";

export type CartLineInput = {
  itemId: string;
  variantId: string | null;
  modifierIds: string[];
  quantity: number;
};

export type PaymentMethod = "cash" | "card";

export type CreateOrderInput = {
  businessSlug: string;
  lines: CartLineInput[];
  tipCents: number;
  discountCents: number;
  discountReason: string | null;
  paymentMethod: PaymentMethod;
};

const dec = (cents: number) => new Prisma.Decimal(cents).div(100);

export type CreateOrderResult = { ok: false; error: string };

// A refused sale comes back as a result, not a thrown error: in production
// Next.js hides thrown messages, so the cashier would only see "something
// went wrong" instead of "Latte: pick a Milk option". Success still
// redirects to the receipt or the card checkout.
export async function createOrder(
  input: CreateOrderInput,
): Promise<CreateOrderResult | undefined> {
  try {
    await placeOrder(input);
  } catch (err) {
    if (err instanceof OrderRuleError || (err as Error)?.name === "OrderRuleError") {
      return { ok: false, error: (err as Error).message };
    }
    throw err;
  }
}

async function placeOrder(input: CreateOrderInput) {
  if (input.lines.length === 0) throw new OrderRuleError("The cart is empty");

  const business = await db.business.findUnique({
    where: { slug: input.businessSlug },
    include: { locations: true },
  });
  if (!business) throw new Error("Business not found");

  const session = await readSession(input.businessSlug);
  if (!session || session.businessId !== business.id) {
    throw new OrderRuleError("You're signed out. Sign in again to finish the sale.");
  }

  const location = pickLocation(
    business.locations.map((l) => ({
      ...l,
      taxRate: l.taxRate != null ? Number(l.taxRate) : null,
    })),
    session.locationId,
  );
  if (!location && business.locations.some((l) => l.active)) {
    throw new OrderRuleError("This register has no location. Sign in again and pick one.");
  }

  // Re-fetch every item the cart references so prices come from the DB,
  // not the client. The client value is hint-only.
  const items = await db.item.findMany({
    where: {
      id: { in: Array.from(new Set(input.lines.map((l) => l.itemId))) },
      businessId: business.id,
      // An item turned off in admin mid-shift can't be rung up from a
      // stale screen.
      active: true,
    },
    include: {
      variants: true,
      modifierGroups: {
        include: {
          modifierGroup: { include: { modifiers: true } },
        },
      },
    },
  });
  const itemById = new Map(items.map((i) => [i.id, i]));

  type Row = {
    itemId: string;
    variantId: string | null;
    quantity: number;
    unitPriceCents: number;
    lineTotalCents: number;
    selectedModifiers: { id: string; priceDeltaCents: number }[];
    taxable: boolean;
  };

  const rows: Row[] = input.lines.map((line) => {
    const item = itemById.get(line.itemId);
    if (!item) {
      throw new OrderRuleError(
        "An item in the cart is no longer on the menu. Remove it and try again.",
      );
    }
    assertQuantity(item.name, line.quantity);

    const variant = line.variantId
      ? (item.variants.find((v) => v.id === line.variantId) ?? null)
      : null;
    if (line.variantId && !variant) {
      throw new OrderRuleError("That size or option no longer matches the item");
    }

    const variantDeltaCents = variant
      ? Math.round(Number(variant.priceDelta) * 100)
      : 0;

    const allModifiers = new Map(
      item.modifierGroups.flatMap((mg) =>
        mg.modifierGroup.modifiers.map((m) => [m.id, m] as const),
      ),
    );

    // Single-choice, required, min and max rules per modifier group.
    assertModifierSelection(
      item.name,
      item.modifierGroups.map((mg) => ({
        name: mg.modifierGroup.name,
        selectionType: mg.modifierGroup.selectionType,
        required: mg.modifierGroup.required,
        minSelections: mg.modifierGroup.minSelections,
        maxSelections: mg.modifierGroup.maxSelections,
        modifierIds: mg.modifierGroup.modifiers.map((m) => m.id),
      })),
      line.modifierIds,
    );

    const selectedModifiers = line.modifierIds.map((id) => {
      const mod = allModifiers.get(id)!;
      return { id, priceDeltaCents: Math.round(Number(mod.priceDelta) * 100) };
    });

    const baseCents = Math.round(Number(item.basePrice) * 100);
    const modDeltaCents = selectedModifiers.reduce(
      (s, m) => s + m.priceDeltaCents,
      0,
    );
    const unitPriceCents = baseCents + variantDeltaCents + modDeltaCents;

    return {
      itemId: line.itemId,
      variantId: variant?.id ?? null,
      quantity: line.quantity,
      unitPriceCents,
      lineTotalCents: unitPriceCents * line.quantity,
      selectedModifiers,
      taxable: item.taxable,
    };
  });

  const taxRate = effectiveTaxRate(location, Number(business.taxRate));
  const subtotalCents = rows.reduce((s, r) => s + r.lineTotalCents, 0);
  const discountCents = assertDiscount(input.discountCents, subtotalCents);

  const totalLines = rows.map((r) => ({
    unitPriceCents: r.unitPriceCents,
    modifierDeltaCents: 0, // already folded into unitPriceCents
    quantity: r.quantity,
    taxable: r.taxable,
  }));
  const preTip = computeTotals({ lines: totalLines, taxRate, discountCents });
  const tipCents = assertTip(input.tipCents, preTip.totalCents);

  const totals = computeTotals({
    lines: totalLines,
    taxRate,
    tipCents,
    discountCents,
  });

  const now = new Date();
  const businessDay = businessDayYMD(now, business.timezone);
  const dayStart = startOfBusinessDay(now, business.timezone);
  const todaysCount = await db.order.count({
    where: { businessId: business.id, createdAt: { gte: dayStart } },
  });
  // Two registers can read the same count; the unique index on
  // (business, businessDay, number) turns that into a retry, not a duplicate.
  const isNumberTaken = (err: unknown) =>
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

  const isCard = input.paymentMethod === "card";

  // Card path needs Stripe configured. Fail fast before we write anything.
  let stripe: ReturnType<typeof getStripe> = null;
  if (isCard) {
    stripe = getStripe();
    if (!stripe) {
      throw new OrderRuleError(
        "Card payments aren't set up yet. Take cash, or add STRIPE_SECRET_KEY.",
      );
    }
  }

  const orderLineCreates = rows.map((r) => ({
    itemId: r.itemId,
    variantId: r.variantId,
    quantity: r.quantity,
    unitPrice: dec(r.unitPriceCents),
    lineTotal: dec(r.lineTotalCents),
    modifiers: {
      create: r.selectedModifiers.map((m) => ({
        modifierId: m.id,
        priceDelta: dec(m.priceDeltaCents),
      })),
    },
  }));

  if (!isCard) {
    const order = await withNextOrderNumber(
      todaysCount + 1,
      (number) =>
        db.order.create({
          data: {
            businessId: business.id,
            locationId: location?.id ?? null,
            staffId: session.staffId,
            number,
            businessDay,
            status: "paid",
            subtotal: dec(totals.subtotalCents),
            tax: dec(totals.taxCents),
            tip: dec(totals.tipCents),
            discount: dec(totals.discountCents),
            notes: input.discountReason
              ? `discount: ${input.discountReason}`
              : null,
            total: dec(totals.totalCents),
            closedAt: new Date(),
            lines: { create: orderLineCreates },
            payments: {
              create: {
                method: "cash",
                amount: dec(totals.totalCents),
                status: "succeeded",
              },
            },
          },
        }),
      isNumberTaken,
    );
    revalidatePath(`/admin/${input.businessSlug}` as never);
    redirect(`/pos/${input.businessSlug}/receipt/${order.id}` as never);
  }

  // Card path: open the order, mint a PaymentIntent, hand off to checkout.
  const order = await withNextOrderNumber(
    todaysCount + 1,
    (number) =>
      db.order.create({
        data: {
          businessId: business.id,
          locationId: location?.id ?? null,
          staffId: session.staffId,
          number,
          businessDay,
          status: "open",
          subtotal: dec(totals.subtotalCents),
          tax: dec(totals.taxCents),
          tip: dec(totals.tipCents),
          discount: dec(totals.discountCents),
          total: dec(totals.totalCents),
          lines: { create: orderLineCreates },
        },
      }),
    isNumberTaken,
  );

  const intent = await stripe!.paymentIntents.create({
    amount: totals.totalCents,
    currency: business.currency.toLowerCase(),
    payment_method_types: ["card_present"],
    capture_method: "automatic",
    metadata: {
      dearpos_order_id: order.id,
      dearpos_business_id: business.id,
      dearpos_business_slug: business.slug,
    },
  });

  await db.payment.create({
    data: {
      orderId: order.id,
      method: "card",
      amount: dec(totals.totalCents),
      status: "pending",
      stripePaymentIntentId: intent.id,
    },
  });

  redirect(`/pos/${input.businessSlug}/checkout/${order.id}` as never);
}
