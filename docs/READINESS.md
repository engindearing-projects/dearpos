# Is DearPOS ready for a real shop?

A ranked list of what a small café, food counter or shop needs from its register, what DearPOS does today, and what's left. Ranked by what would stop a real business from using it on day one. Last reviewed December 12, 2026 against `main` (2b5b411).

Status: **Done** (merged), **In review** (open pull request), **Open** (not started).

## Must have before the first shop goes live

| # | Gap | Why it blocks a shop | Status |
|---|-----|----------------------|--------|
| 1 | **Card payments aren't connected to a reader.** Checkout shows placeholder text and a dev-only "simulate tap" button. | The shop can't take a card. | In review: #6 (Stripe smart readers such as the WisePOS E and S700, server-driven, built on #1). Needs a test with Stripe test keys and a simulated reader before a real counter. Tap to Pay on iPhone needs the Expo terminal app, which is still a stub. |
| 2 | **Admin had no sign-in.** Anyone who reached the server could change prices, add staff, reset PINs and read sales; `/admin` listed every business; the kitchen screen was open. | Anyone could take over the shop's setup. | In review: #3 |
| 3 | **Sessions could be forged and PINs guessed.** Without `DEARPOS_SECRET` the cookie key was a public string; a 4-digit PIN had no attempt limit. | Anyone could sign in as the owner. | In review: #3 |
| 4 | **Roles weren't enforced.** Any cashier could refund a card; a manager could re-PIN the owner. | Money can leave the till with no manager. | In review: #3 |
| 5 | **The server trusted the cart.** Negative tips lowered the total, option limits were ignored, turned-off items could be sold, mixed orders under-collected tax, and the screen's total could differ from the charge. | Wrong totals and wrong tax. | In review: #2 |
| 6 | **No Stripe webhook.** If the tablet closes after the customer taps, the order stays open though the card was charged. | Charged customers with no receipt; the Z-report is short. | Partly: with #6 the server closes the order as soon as any register checks the reader again, and Cancel keeps an approved sale. A webhook is still needed for a tab that never comes back. |
| 7 | **One location only.** Every sale landed on the first location, one tax rate for all, no way to add a location, duplicate order numbers under load. | Two-counter shops (Soulful Soups) can't report per counter or charge the right tax. | In review: #4 |

## Needed in the first weeks

| # | Gap | Status |
|---|-----|--------|
| 8 | **Refunds aren't safe to retry.** No idempotency key on the Stripe refund, the Stripe call and the database update aren't tied together, and refunds have no row of their own, so they count on the original sale's day. | Open |
| 9 | **Split payments and cash change.** One payment per order; no "cash tendered / change due". | Open |
| 10 | **Tax rate defaults.** Schema and profiles default to 8.9%. WA rates are set per location (Spokane Valley 9.0% from Jan 1, 2026, per WA DOR). #4 adds a screen to set them; the default should probably become 0 with a setup prompt. | Partly: #4 |
| 11 | **Receipts.** Browser print only. No email or text receipt, no thermal printer, no cash drawer kick. | Open |
| 12 | **Export and backup.** No CSV export of orders or Z-reports, no backup guide for self-hosters. Shops need this for their accountant. | Open |
| 13 | **Audit trail.** Voids, discounts and refunds record no who/why beyond a note. | Open |
| 14 | **Deactivated staff stay signed in at the register** until their cookie expires (admin now re-checks each request; the register's own actions still only read the cookie). | Open |

## Later (v0.2 list in the README)

| # | Gap | Status |
|---|-----|--------|
| 15 | **Offline mode.** The README says orders queue offline; nothing does yet, and the terminal app is a placeholder screen. Either build it or soften the README. | Open |
| 16 | **Inventory.** `InventoryComponent` exists but nothing deducts stock. | Open |
| 17 | **Stripe Connect for the hosted tier.** `Business.stripeAccountId` is unused, so on a shared deployment every shop's card money would go to one Stripe account. | Open; matters before `feat/hosted-saas-tier` takes a real shop. |
| 18 | Online ordering, gift cards, loyalty, table floor plan. | Open |

## How the fixes are tested

- `bun run test` runs the unit tests in `packages/core` (money, tax, cart rules, roles, PIN lock, locations). They need no database or install beyond Bun.
- `bun run test:e2e` runs the Playwright flows against a seeded dev database.
