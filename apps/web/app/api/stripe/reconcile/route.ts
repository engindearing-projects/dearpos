import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { reconcileCardPayments } from "@/lib/payments/settle-card";

// Backstop for card sales the register and the webhook both missed. Run it
// every few minutes from a scheduler (Vercel Cron, a system cron with curl,
// or GitHub Actions):
//   curl -H "Authorization: Bearer $CRON_SECRET" https://<your-host>/api/stripe/reconcile
// Vercel Cron sends the same header when CRON_SECRET is set on the project.

function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = req.headers.get("authorization") ?? "";
  const want = `Bearer ${secret}`;
  const a = Buffer.from(given);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(req: Request) {
  if (!process.env.CRON_SECRET) {
    return NextResponse.json({ error: "cron_not_configured" }, { status: 503 });
  }
  if (!authorized(req)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const summary = await reconcileCardPayments();
  return NextResponse.json(summary);
}
