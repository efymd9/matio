import * as Sentry from "@sentry/nextjs";
import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { subscriptions } from "@/db/schema";
import { getOrSyncCurrentUser } from "@/lib/admin";
import { checkoutOrigin } from "@/lib/checkout-origin";
import { paymentsEnabled } from "@/lib/free-mode";
import { describeError } from "@/lib/observability";
import { getStripe } from "@/lib/stripe";

export const runtime = "nodejs";

// Every branch below answers with a redirect, and every one of them is a fact
// about ONE person (signed in? has a Stripe customer?) — so none may be stored
// by the browser or anything between it and us (#266; before that only the
// Stripe branch carried the header).
function redirectNoStore(url: string | URL) {
  const res = NextResponse.redirect(url);
  res.headers.set("Cache-Control", "no-store");
  return res;
}

// Is there anything in the portal for this customer? A customer id alone does
// not say so: the signed-in checkout creates the Stripe Customer when
// /checkout mounts, BEFORE any payment, so most ids belong to people who
// opened checkout and left — and the portal cannot sell them a subscription.
// Any subscription row counts, canceled included: a former subscriber still
// needs their invoices. No row is not the last word, because the mirror can
// lag the webhook or refuse a subscription (an unrecognised price, the
// duplicate guard) — and the portal is that person's only self-service way
// to cancel — so Stripe is asked before giving up.
async function hasPortalContent(userId: string, customerId: string) {
  const [row] = await db
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(eq(subscriptions.userId, userId))
    .limit(1);
  if (row) return true;
  const atStripe = await getStripe().subscriptions.list({
    customer: customerId,
    status: "all",
    limit: 1,
  });
  return atStripe.data.length > 0;
}

// Direct entry into the Stripe Customer Portal. Lets the "Manage
// subscription" menu item in <UserMenu/> link straight to Stripe without
// bouncing through /account. Server-only: auth + DB lookup + Stripe session
// + 302 happen in one round-trip, and the target URL is Stripe-issued
// (not user-controlled) so this isn't an open-redirect surface.
export async function GET() {
  // The checkout return URLs' origin rule (#202): the explicit variable, then
  // Vercel's own hosts, localhost only off-platform. Resolved before the try:
  // every exit, the failure one included, needs it — and it throws only on a
  // deployment with no host at all, where Vercel always sets one.
  const origin = checkoutOrigin();
  let userId: string | undefined;

  try {
    const user = await getOrSyncCurrentUser();

    // Not signed in → bounce home. The menu item is only rendered when the
    // <Show when="signed-in"> guard passes, so this is just defense-in-depth
    // for anyone hitting the URL directly.
    if (!user) {
      return redirectNoStore(new URL("/", origin));
    }
    userId = user.id;

    // Nothing to manage → where a subscription can be bought. With payments
    // off, /subscribe itself bounces home; skip the double hop. (The portal
    // itself stays functional in free mode — legacy subscribers cancel
    // through here.)
    const nothingToManage = new URL(
      paymentsEnabled() ? "/subscribe" : "/",
      origin,
    );
    if (
      !user.stripeCustomerId ||
      !(await hasPortalContent(user.id, user.stripeCustomerId))
    ) {
      return redirectNoStore(nothingToManage);
    }

    const session = await getStripe().billingPortal.sessions.create({
      customer: user.stripeCustomerId,
      return_url: `${origin}/`,
    });

    return redirectNoStore(session.url);
  } catch (err) {
    // A Stripe outage, a customer deleted in the Dashboard, a missing portal
    // configuration, the database: the viewer lands on /support, which
    // explains cancelling and has a contact, instead of a bare 500. The log
    // line carries the id and the error's class / code / status — never its
    // message: Stripe quotes request parameters there (lib/log-audit.test.ts).
    const failure = describeError(err);
    console.error("billing-portal: failed", { userId, ...failure });
    Sentry.captureException(err, {
      level: "error",
      tags: {
        userId: userId ?? "none",
        name: failure.name,
        code: failure.code ?? "none",
      },
    });
    return redirectNoStore(new URL("/support", origin));
  }
}
