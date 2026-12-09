// The membership tiers (#537): what a subscription's Stripe PRICE sells.
// Standard / Premium / Superfan, one monthly interval each. Premium is the $25
// plan every subscriber before #537 holds, under its new name.
//
// Universal and pure on purpose — no `server-only`, no `@/` imports, no env
// read of its own (every reader passes `process.env` in): the Drizzle schema
// imports the tuple for the `subscription_tier` enum (drizzle-kit loads it
// outside the app's path aliases), `next.config.ts` imports the duplicate-id
// check for its build guard, and tsx scripts import the price table.
//
// "Tier" here is always the SUBSCRIPTION tier. The episode access tier
// (free / member / subscriber) is a different thing with a different type —
// hence `SubscriptionTier`, never a bare `Tier`.

/** Ascending, which is also the order the tiers are displayed in. */
export const SUBSCRIPTION_TIERS = ["standard", "premium", "superfan"] as const;
export type SubscriptionTier = (typeof SUBSCRIPTION_TIERS)[number];

/** Today's plan: what a checkout without a valid tier sells. */
export const DEFAULT_TIER: SubscriptionTier = "premium";

export const TIER_CURRENCY = "USD" as const;

type PriceEnv =
  | "STRIPE_PRICE_STANDARD"
  | "STRIPE_PRICE_MONTHLY"
  | "STRIPE_PRICE_SUPERFAN";

// List prices in cents. Stripe stays authoritative for what is CHARGED (the
// Purchase conversion reads the item's unit_amount); these numbers serve the
// display, the admin MRR estimate and the checkout drift check. Premium keeps
// the STRIPE_PRICE_MONTHLY name: the build guard, Vercel, the mirror and the
// docs all know it by that name.
export const TIER_SPECS: Record<
  SubscriptionTier,
  { priceEnv: PriceEnv; priceCents: number }
> = {
  standard: { priceEnv: "STRIPE_PRICE_STANDARD", priceCents: 1499 },
  premium: { priceEnv: "STRIPE_PRICE_MONTHLY", priceCents: 2500 },
  superfan: { priceEnv: "STRIPE_PRICE_SUPERFAN", priceCents: 4900 },
};

type Env = Readonly<Record<string, string | undefined>>;

// Premium first: when two price vars name the same id, the id stays with
// premium — the tier every existing subscriber holds — so a misconfigured env
// can never re-tier them (the production build refuses duplicates outright,
// next.config.ts).
const RESOLUTION_ORDER: readonly SubscriptionTier[] = [
  "premium",
  "standard",
  "superfan",
];

export function isSubscriptionTier(v: unknown): v is SubscriptionTier {
  return (
    typeof v === "string" && (SUBSCRIPTION_TIERS as readonly string[]).includes(v)
  );
}

/** The configured price id per tier: trimmed, non-empty, and never one id for two tiers. */
export function tierPriceIds(
  env: Env,
): Partial<Record<SubscriptionTier, string>> {
  const ids: Partial<Record<SubscriptionTier, string>> = {};
  const taken = new Set<string>();
  for (const tier of RESOLUTION_ORDER) {
    const id = env[TIER_SPECS[tier].priceEnv]?.trim();
    if (!id || taken.has(id)) continue;
    taken.add(id);
    ids[tier] = id;
  }
  return ids;
}

/** Names of the price vars that share a value with another one (sorted) — for the build guard. */
export function duplicateTierPriceVars(env: Env): string[] {
  const vars = SUBSCRIPTION_TIERS.map((t) => TIER_SPECS[t].priceEnv);
  const valueOf = (name: PriceEnv) => env[name]?.trim() || null;
  return vars
    .filter((name) => {
      const v = valueOf(name);
      return v !== null && vars.some((o) => o !== name && valueOf(o) === v);
    })
    .sort();
}

type PriceLike =
  | {
      id: string;
      unit_amount?: number | null;
      metadata?: Record<string, string> | null;
    }
  | undefined;

// Is this price the membership, and which tier does it sell?
//   null              — not the membership at all;
//   { tier: null }    — the membership, but the price says nothing about its
//                       tier (the mirror then keeps the row's stored tier);
//   { tier }          — the membership at that tier.
//
// A configured price id wins over anything the price says about itself.
// Otherwise the price must carry `metadata.plan === "monthly"` (the #514 rule:
// scripts/stripe-setup.ts stamps it, and a price change leaves subscribers on
// their OLD price id). `metadata.tier` alone never makes a price the
// membership, so another product that happens to carry it cannot be mistaken
// for one. A plan-only price with no tier is premium only at today's exact
// amount — the one case that is provably the pre-#537 plan; any other amount
// would otherwise sell the top tier's playback for less.
export function classifyPrice(
  price: PriceLike,
  ids: Partial<Record<SubscriptionTier, string>>,
): { tier: SubscriptionTier | null } | null {
  if (!price) return null;
  for (const tier of RESOLUTION_ORDER) {
    if (ids[tier] !== undefined && price.id === ids[tier]) return { tier };
  }
  if (price.metadata?.plan !== "monthly") return null;
  const stamped = price.metadata?.tier;
  if (isSubscriptionTier(stamped)) return { tier: stamped };
  if (price.unit_amount === TIER_SPECS.premium.priceCents) {
    return { tier: "premium" };
  }
  return { tier: null };
}

export type OfferedTier = {
  key: SubscriptionTier;
  priceCents: number;
  currency: typeof TIER_CURRENCY;
  isDefault: boolean;
};

/** The tiers a checkout can sell — those with a configured price id — in display order. */
export function offeredTiers(env: Env): OfferedTier[] {
  const ids = tierPriceIds(env);
  return SUBSCRIPTION_TIERS.filter((t) => ids[t] !== undefined).map((key) => ({
    key,
    priceCents: TIER_SPECS[key].priceCents,
    currency: TIER_CURRENCY,
    isDefault: key === DEFAULT_TIER,
  }));
}

// The tier a checkout request asks for: an EXACT offered key, else the
// default. Never throws and never echoes the input — anything else (a
// case variant, an unoffered tier, an array from a repeated query param) is
// today's plan.
export function resolveCheckoutTier(raw: unknown, env: Env): SubscriptionTier {
  if (isSubscriptionTier(raw) && tierPriceIds(env)[raw] !== undefined) {
    return raw;
  }
  return DEFAULT_TIER;
}

/** The tier's list price in currency units (14.99 / 25 / 49). */
export function tierValue(tier: SubscriptionTier): number {
  return TIER_SPECS[tier].priceCents / 100;
}

export type PlaybackQuality = "hd" | "uhd";

// Standard is capped at HD; a row with no known tier gets the cap too. No
// `default`: the switch is exhaustive, so a new tier without a case here is a
// compile error (the function would lack an ending return), never a silent cap.
export function playbackQualityForTier(
  tier: SubscriptionTier | null,
): PlaybackQuality {
  switch (tier) {
    case "premium":
    case "superfan":
      return "uhd";
    case "standard":
    case null:
      return "hd";
  }
}
