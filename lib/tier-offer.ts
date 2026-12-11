// What the paywall and /subscribe show about the membership tiers (#537):
// which perks each tier lists, how a price reads, which tier is preselected,
// and the /checkout link a choice leads to.
//
// Universal and pure on purpose — no `server-only`, no `@/` imports, no env
// read of its own (the one switch below takes `process.env` from its server
// caller): the server pages build a `TierOffer`, client components render it,
// and the tier copy module (lib/i18n/tiers-dictionaries.ts) imports the perk
// type by relative path. Nothing in the Expo app imports this module — tier
// copy never reaches the app (App Store 3.1.1).

import {
  DEFAULT_TIER,
  type OfferedTier,
  type SubscriptionTier,
} from "./subscription-tiers";

export type TierPerk =
  | "fullLibrary"
  | "upToFullHd"
  | "upTo4k"
  | "everythingInStandard"
  | "everythingInPremium"
  | "monthlyGreeting"
  | "requestGreeting"
  | "moreGreetings"
  | "supportsStudio";

/** What a server page hands its client chooser: the tiers on sale and whether greetings are announced. */
export type TierOffer = { tiers: OfferedTier[]; greetings: boolean };

type Env = Readonly<Record<string, string | undefined>>;

/**
 * The greeting perks are listed only once the studio can deliver them:
 * `TIER_GREETINGS_ENABLED=1` exactly, anything else (unset included) = off.
 */
export function tierGreetingsEnabled(env: Env): boolean {
  return env.TIER_GREETINGS_ENABLED === "1";
}

/** USD cents → "$25" / "$14.99" — whole dollars drop the cents. */
export function formatTierPrice(priceCents: number): string {
  const dollars = Math.floor(priceCents / 100);
  const cents = priceCents % 100;
  return cents === 0
    ? `$${dollars}`
    : `$${dollars}.${String(cents).padStart(2, "0")}`;
}

type PerkOptions = {
  greetings: boolean;
  offered: readonly SubscriptionTier[];
};

/**
 * The full perk list of a tier (the desktop cards). "Everything in X" is
 * used only while X is on sale next to it; otherwise X's own list is
 * spelled out, so a perk is never a reference to a plan the viewer cannot see.
 */
export function tierPerks(tier: SubscriptionTier, o: PerkOptions): TierPerk[] {
  switch (tier) {
    case "standard":
      return ["fullLibrary", "upToFullHd"];
    case "premium": {
      const base: TierPerk[] = o.offered.includes("standard")
        ? ["everythingInStandard"]
        : tierPerks("standard", o);
      return o.greetings
        ? [...base, "upTo4k", "monthlyGreeting", "requestGreeting"]
        : [...base, "upTo4k"];
    }
    case "superfan": {
      const base: TierPerk[] = o.offered.includes("premium")
        ? ["everythingInPremium"]
        : tierPerks("premium", o);
      return o.greetings
        ? [...base, "moreGreetings", "supportsStudio"]
        : [...base, "supportsStudio"];
    }
  }
}

/**
 * The short perk line of a tier (the phone rows): two items, the ones that
 * set it apart. With Premium off sale, Superfan spells out Premium's own
 * summary instead of referring to it.
 */
export function tierSummary(
  tier: SubscriptionTier,
  o: PerkOptions,
): TierPerk[] {
  switch (tier) {
    case "standard":
      return ["fullLibrary", "upToFullHd"];
    case "premium":
      return o.greetings
        ? ["upTo4k", "monthlyGreeting"]
        : ["fullLibrary", "upTo4k"];
    case "superfan":
      if (o.greetings) return ["moreGreetings", "supportsStudio"];
      return o.offered.includes("premium")
        ? ["everythingInPremium", "supportsStudio"]
        : [...tierSummary("premium", o), "supportsStudio"];
  }
}

/** The tier preselected in a chooser: the default tier when offered, else the first one. */
export function defaultOfferedTier(
  tiers: readonly OfferedTier[],
): OfferedTier | undefined {
  return tiers.find((t) => t.isDefault) ?? tiers[0];
}

/**
 * The /checkout link of a choice. Params in a fixed order (show, ep, resume,
 * tier); `resume` only when positive, as whole seconds. With more than one
 * tier on sale (`multiTier`) the link always names its tier, the default
 * included — /checkout sends a tier-less request back to the chooser (#552).
 * With one tier the default adds no param, so the link stays what it was.
 */
export function buildCheckoutHref(p: {
  show?: string | null;
  ep?: string | null;
  resume?: number | null;
  tier?: SubscriptionTier;
  multiTier?: boolean;
}): string {
  const params = new URLSearchParams();
  if (p.show) params.set("show", p.show);
  if (p.ep) params.set("ep", p.ep);
  if (typeof p.resume === "number" && p.resume > 0) {
    const whole = Math.floor(p.resume);
    if (whole > 0) params.set("resume", String(whole));
  }
  if (p.tier && (p.multiTier || p.tier !== DEFAULT_TIER)) {
    params.set("tier", p.tier);
  }
  const qs = params.toString();
  return qs ? `/checkout?${qs}` : "/checkout";
}

/**
 * Width at which the chooser switches from rows to cards. Tailwind compiles only
 * class strings written out in full, so components/site/tier-chooser.tsx writes
 * this number as a literal; this constant is the value those literals are
 * checked against, and it is itself pinned to `--breakpoint-tablet` in
 * app/globals.css (both by lib/tier-offer.test.ts).
 */
export const TIER_CARDS_MIN_WIDTH_PX = 834;

/**
 * Height from which the in-player paywall shows cards instead of rows (the
 * /subscribe page scrolls and has no height clause). Below it the three
 * "Choose" buttons would not all fit in the wall's box. Same arrangement as
 * the width: the component writes the literal, lib/tier-offer.test.ts pins
 * it to this value.
 */
export const TIER_PAYWALL_CARDS_MIN_HEIGHT_PX = 640;
