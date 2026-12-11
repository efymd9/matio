// The rule in front of every /checkout surface (#552): with more than one
// membership tier on sale, a checkout may start only from a choice — a
// signed-in buyer who names an offered tier. Anything else goes back to the
// plan chooser on /subscribe: no tier (the old silent Premium), a garbled or
// unoffered one, and every anonymous visitor (no guest checkout in
// multi-tier mode — /subscribe sends them through sign-up first). With one
// tier on sale the rule always proceeds, so that mode stays what it was.
//
// Universal and pure: no `server-only`, no env read — the caller passes the
// offered keys, the raw query value, whether a session exists and the
// already VALIDATED watch-flow target (lib/checkout-target.ts) for the way
// back. The page (app/checkout/page.tsx) and both server actions
// (app/checkout/actions.ts) read this one rule through
// lib/checkout-chooser.ts, so their answers cannot drift.

import {
  isSubscriptionTier,
  type SubscriptionTier,
} from "./subscription-tiers";

export type CheckoutGateTarget = {
  showSlug: string | null;
  episodeId: string | null;
  resume: string | null;
};

// `chooser` carries the offered tier to preselect there (null = none).
export type CheckoutGate =
  | { kind: "proceed" }
  | { kind: "chooser"; tier: SubscriptionTier | null };

export function checkoutGate(p: {
  offered: readonly SubscriptionTier[];
  tier: unknown;
  signedIn: boolean;
}): CheckoutGate {
  if (p.offered.length <= 1) return { kind: "proceed" };
  // As strict as resolveCheckoutTier: an EXACT offered key; a case variant,
  // an array from a repeated param or garbage is "no choice".
  const chosen =
    isSubscriptionTier(p.tier) && p.offered.includes(p.tier) ? p.tier : null;
  if (chosen && p.signedIn) return { kind: "proceed" };
  return { kind: "chooser", tier: chosen };
}

// Where `chooser` leads: /subscribe with the validated watch-flow params
// (show, ep, resume — the order the paywall's own links use) and the tier to
// preselect.
export function chooserHref(
  target: CheckoutGateTarget,
  tier: SubscriptionTier | null,
): string {
  const params = new URLSearchParams();
  if (target.showSlug) params.set("show", target.showSlug);
  if (target.episodeId) params.set("ep", target.episodeId);
  if (target.resume) params.set("resume", target.resume);
  if (tier) params.set("tier", tier);
  const qs = params.toString();
  return qs ? `/subscribe?${qs}` : "/subscribe";
}
