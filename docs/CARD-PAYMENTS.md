# Card payments

DearPOS takes cards on Stripe Terminal smart readers (WisePOS E, S700). Card
numbers never reach DearPOS: the reader talks to Stripe, and DearPOS only
sees the PaymentIntent's status. That keeps a self-hosted install out of most
PCI scope.

## How a sale closes

A card sale can close three ways. All three use the same rules
(`packages/core/src/card-settlement.ts`) and the same code
(`apps/web/lib/payments/settle-card.ts`), and whichever sees the approval
first closes the order. The others find it already paid.

1. **The register.** The checkout screen checks the reader every two seconds
   and closes the order when the card is approved.
2. **The webhook.** Stripe calls `/api/stripe/card-webhook` when a payment
   succeeds, so the order closes even if the register's tab was closed right
   after the customer tapped.
3. **The reconcile sweep.** `/api/stripe/reconcile` looks again at card
   payments still pending after two minutes, and at card sales cancelled in
   the last 48 hours. It's the backstop when a webhook doesn't arrive.

Each path re-reads the payment from Stripe before changing anything, and
leaves the order alone (with a log line) when the amount, currency or order
doesn't match. A test-mode payment never closes an order on live keys, or
the other way round.

If a card goes through just as the cashier presses Cancel, the order is
kept as **paid** with a note, so the money shows on the Z-report and a
manager can refund it.

## Try it with test keys

You need a Stripe account in test mode and the [Stripe CLI](https://docs.stripe.com/stripe-cli).

1. Put your **test** secret key (`sk_test_...`) in `STRIPE_SECRET_KEY`.
2. Create a simulated reader in the Stripe dashboard (Terminal > Readers, test
   mode) or with `stripe terminal readers create --registration-code simulated-wpe`,
   and add its `tmr_...` ID under Admin > Locations and tax.
3. Forward webhooks to your dev server:

   ```sh
   stripe listen --forward-to localhost:3000/api/stripe/card-webhook \
     --events payment_intent.succeeded,payment_intent.amount_capturable_updated
   ```

   Put the `whsec_...` it prints in `STRIPE_CARD_WEBHOOK_SECRET` and restart
   `bun run dev`.
4. Ring up a sale, pick Card, send it to the simulated reader, and press the
   test-tap button. Then close the tab **before** the receipt shows: the
   webhook should still close the order (check Admin > Orders).
5. To try the sweep, set `CRON_SECRET`, stop `stripe listen`, repeat step 4,
   wait two minutes and run:

   ```sh
   curl -H "Authorization: Bearer $CRON_SECRET" localhost:3000/api/stripe/reconcile
   ```

## Going live

These steps are the business owner's to do; DearPOS can't do them for you.

1. Finish Stripe's account activation (business details, bank account) so
   live mode is on.
2. Order a real reader and register it to a Stripe Terminal location in live
   mode; add its reader ID in admin.
3. In live mode, add a webhook endpoint at
   `https://<your-host>/api/stripe/card-webhook` for
   `payment_intent.succeeded` and `payment_intent.amount_capturable_updated`,
   and put its signing secret in `STRIPE_CARD_WEBHOOK_SECRET`.
4. Swap `STRIPE_SECRET_KEY` for the live key, set `CRON_SECRET`, and schedule
   the sweep every five minutes (Vercel Cron, or a system cron running the
   `curl` above).
5. Run one small real sale and refund it before opening.

Keep keys and secrets in your host's environment settings, never in the
repository.
