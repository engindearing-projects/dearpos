import { NextResponse } from "next/server";
import type Stripe from "stripe";
import { getStripe } from "@/lib/stripe";
import { settleCardIntent } from "@/lib/payments/settle-card";

// Stripe calls this when a card payment changes, so an order closes even if
// no register is watching: the tab was closed right after the customer
// tapped, or the register lost its connection.
//
// Set it up in Stripe (Developers > Webhooks) pointing at
// https://<your-host>/api/stripe/card-webhook with the events below, and put
// the endpoint's signing secret in STRIPE_CARD_WEBHOOK_SECRET. For local
// testing with test keys:
//   stripe listen --forward-to localhost:3000/api/stripe/card-webhook \
//     --events payment_intent.succeeded,payment_intent.amount_capturable_updated
//
// This is separate from the hosted-tier subscription webhook so each can be
// turned on alone, each with its own signing secret.

const HANDLED = new Set<string>([
  "payment_intent.succeeded",
  "payment_intent.amount_capturable_updated",
]);

export async function POST(req: Request) {
  const stripe = getStripe();
  if (!stripe) {
    return NextResponse.json({ error: "stripe_not_configured" }, { status: 503 });
  }

  const secret = process.env.STRIPE_CARD_WEBHOOK_SECRET;
  const sig = req.headers.get("stripe-signature");
  if (!secret) {
    return NextResponse.json({ error: "webhook_not_configured" }, { status: 503 });
  }
  if (!sig) {
    return NextResponse.json({ error: "missing_signature" }, { status: 400 });
  }

  const body = await req.text();
  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(body, sig, secret);
  } catch {
    // Don't echo the reason: it only helps someone forging requests.
    return NextResponse.json({ error: "bad_signature" }, { status: 400 });
  }

  if (!HANDLED.has(event.type)) {
    return NextResponse.json({ received: true, ignored: event.type });
  }

  const intent = event.data.object as Stripe.PaymentIntent;
  try {
    // Re-reads the intent from Stripe instead of trusting the event body,
    // so a late or out-of-order event can't close an order on stale data.
    const decision = await settleCardIntent(intent.id, { source: "webhook" });
    return NextResponse.json({ received: true, action: decision.action });
  } catch (err) {
    console.error(`[card-webhook] ${event.type} for ${intent.id} failed:`, err);
    // A 500 makes Stripe retry later; the reconcile sweep is the backstop.
    return NextResponse.json({ error: "handler_failed" }, { status: 500 });
  }
}
