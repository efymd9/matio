import "server-only";
import type Stripe from "stripe";
import {
  type OfferedTier,
  type SubscriptionTier,
  TIER_SPECS,
  offeredTiers,
  resolveCheckoutTier,
  tierPriceIds,
} from "@/lib/subscription-tiers";
import { type TierOffer, tierGreetingsEnabled } from "@/lib/tier-offer";

// Shared contract between the checkout server actions (app/subscribe/actions.ts
// signed-in, app/subscribe/guest-actions.ts guest) and the in-site /checkout
// page that drives them. Lives in its own non-"use server" module because a
// "use server" file may only export async functions — the type, the env probe
// and the sweep helper below can't live alongside the actions.

// The watch-flow params threaded through checkout (validated against the DB by
// resolveCheckoutTarget). Plain object, not FormData — the /checkout client
// calls the action programmatically rather than via a <form action>.
export type CheckoutTargetInput = {
  show?: string | null;
  ep?: string | null;
  resume?: string | null;
  // The membership tier the buyer asked for (#537), RAW from the query string:
  // a tier key, never a price id. Resolved server-side by resolveCheckoutPrice
  // — anything that is not an exact offered key buys today's plan.
  tier?: string | null;
};

// What a checkout action returns to the client. `embedded` carries the Stripe
// Checkout Session client secret to mount the in-page iframe — plus the
// session id, so the client can ask whether that session is still open when
// its tab comes back into view (every newer checkout expires the buyer's other
// open sessions, #217; the id is public-ish and grants nothing); `hosted` is
// the graceful fallback (no publishable key configured) that full-navigates to
// the Stripe-hosted page exactly as before; `redirect` is a guard bounce
// (already subscribed, rate-limited, flag off) the client performs with
// router.replace; `rate_limited` is the signed-in account over its hourly
// session budget (#227) — only the /checkout dispatcher produces it, from a
// CheckoutRateLimitedError (#233), and the client shows the "in an hour" card
// with no retry button.
export type CheckoutSessionResult =
  | { kind: "embedded"; clientSecret: string; sessionId: string }
  | { kind: "hosted"; url: string }
  | { kind: "redirect"; to: string }
  | { kind: "rate_limited" };

// What the paywall's wallet button gets back (issue #210). Distinct from
// `embedded` because the client does something different with it: it mounts a
// bare ExpressCheckoutElement rather than Stripe's whole form, and it needs the
// return URL up front — `{CHECKOUT_SESSION_ID}` is a server-side Checkout
// template token and has no substituting party in a client `confirm()`, so the
// server bakes the real session id in at creation. That is no weaker: the id is
// re-read at Stripe and bound to this user's customer by
// lib/checkout-return-verify.ts regardless of where it came from.
//
// `kind: 'unavailable'` is the honest answer when the wallet surface is off,
// the buyer is in a webview, or the flag is unset — the paywall then shows only
// its existing card CTA. It is NOT an error state.
export type WalletCheckoutResult =
  | {
      kind: "wallet";
      clientSecret: string;
      sessionId: string;
      returnUrl: string;
      // The tier the session sells, as the SERVER resolved it (#537) — the
      // client echoes this back at confirm, never its own guess.
      tier: SubscriptionTier;
    }
  | { kind: "unavailable" }
  | { kind: "redirect"; to: string };

// Thrown by createAuthCheckoutSession when the account is over its hourly
// session-creation budget (#227, lib/checkout-rate-limit.ts). The /checkout
// dispatcher (app/checkout/actions.ts) catches exactly this class and answers
// `{ kind: "rate_limited" }` (#233) — a code, because Next masks a thrown
// message behind a digest in production, so the client could never tell this
// apart from any other failure by its text. The client then says "try again in
// an hour" with no retry button (a retry inside the hour only burns another
// attempt); every other rejection keeps the generic retry card. The message
// carries no data.
export class CheckoutRateLimitedError extends Error {
  constructor() {
    super("checkout rate limited");
    this.name = "CheckoutRateLimitedError";
  }
}

// Embedded Checkout needs a publishable key on the client (loadStripe). When
// it's unset we create a HOSTED session and redirect — identical to the
// pre-embedded behavior — so a deploy that hasn't received the key yet keeps
// working instead of rendering a dead iframe.
//
// IMPORTANT: read at REQUEST time, dynamically, NOT via `process.env.NEXT_PUBLIC_…`
// (which Next inlines at build time). The publishable key was added to the env
// AFTER an existing build, and Vercel's build cache reuses Next's inlined client
// chunks across an env-only change — so a build-time read can be stale (server
// says embedded while the client never got the key → dead iframe; or vice
// versa). NEXT_PUBLIC_* vars are present in the server runtime env on Vercel, so
// a dynamic `process.env[name]` lookup returns the deployment's CURRENT value.
// The client can't read env at runtime, so the /checkout page reads this server
// side and passes the key down as a prop (see app/checkout/page.tsx).
const PUBLISHABLE_KEY_ENV = "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY";

// `name` is a parameter, so the bundler can't constant-fold this into a
// build-time inline — it stays a runtime lookup.
function readRuntimeEnv(name: string): string | undefined {
  return process.env[name];
}

export function getPublishableKey(): string | null {
  const key = readRuntimeEnv(PUBLISHABLE_KEY_ENV);
  return key && key.length > 0 ? key : null;
}

export function embeddedCheckoutEnabled(): boolean {
  return getPublishableKey() !== null;
}

// The one step both sweeps share (ADR 0002): expire a session the buyer must
// not be able to pay any more. `expire` is a 400 on a session that is not
// open, and that is the usual way this loses a race — a parallel sweep or the
// buyer completing it in the other tab got there first, which is exactly the
// state wanted. So a failed expire is followed by a `retrieve`, and only a
// session that is STILL open makes the failure propagate; a retrieve that
// fails propagates too — the caller fails closed on anything it cannot prove.
export async function expireIfOpen(
  stripe: Stripe,
  sessionId: string,
): Promise<void> {
  try {
    await stripe.checkout.sessions.expire(sessionId);
  } catch (err) {
    const now = await stripe.checkout.sessions.retrieve(sessionId);
    if (now.status === "open") throw err;
  }
}

// The tiers checkout can sell right now (#537): those with a configured price
// id, in display order. Keys and list prices only — a price id never leaves
// the server.
export function getOfferedTiers(): OfferedTier[] {
  return offeredTiers(process.env);
}

// What a server page hands its tier chooser (#537): the tiers on sale and
// whether the greeting perks are announced (TIER_GREETINGS_ENABLED=1). Read
// per request; the client gets the result, never the env.
export function getTierOffer(): TierOffer {
  return {
    tiers: getOfferedTiers(),
    greetings: tierGreetingsEnabled(process.env),
  };
}

// The tier a checkout request buys and the Stripe price that sells it. `raw`
// is whatever the client sent; an unoffered, misspelt or non-string value is
// the default tier — never an error, never echoed. Only the default tier can
// lack a price id (an offered tier has one by definition), so the throw keeps
// today's exact message for an unset STRIPE_PRICE_MONTHLY.
export function resolveCheckoutPrice(raw: unknown): {
  tier: SubscriptionTier;
  priceId: string;
} {
  const tier = resolveCheckoutTier(raw, process.env);
  const priceId = tierPriceIds(process.env)[tier];
  if (!priceId) throw new Error("Stripe price for monthly not configured");
  return { tier, priceId };
}

// The tier table's list prices (lib/subscription-tiers.ts) are what the site
// SAYS a tier costs; the Stripe price is what it CHARGES. A session whose
// subtotal disagrees with the table means one of the two was changed without
// the other — logged loudly so it is fixed, never blocking a purchase (the
// buyer sees Stripe's real amount on the form). A coupon or tax does not
// trip this: the subtotal is before both. Ids and the tier key only.
export function warnOnTierAmountDrift(
  session: { id: string; amount_subtotal?: number | null },
  tier: SubscriptionTier,
  priceId: string,
): void {
  if (typeof session.amount_subtotal !== "number") return;
  if (session.amount_subtotal === TIER_SPECS[tier].priceCents) return;
  console.error("checkout: tier price amount differs from the tier table", {
    tier,
    priceId,
    sessionId: session.id,
  });
}
