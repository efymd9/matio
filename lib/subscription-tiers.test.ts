import { describe, expect, it } from "vitest";

import { subscriptionTier } from "@/db/schema/subscriptions";

import {
  classifyPrice,
  DEFAULT_TIER,
  duplicateTierPriceVars,
  isSubscriptionTier,
  offeredTiers,
  playbackQualityForTier,
  resolveCheckoutTier,
  SUBSCRIPTION_TIERS,
  TIER_CURRENCY,
  TIER_SPECS,
  tierPriceIds,
  tierValue,
} from "./subscription-tiers";

const ALL = {
  STRIPE_PRICE_STANDARD: "price_dummy_standard",
  STRIPE_PRICE_MONTHLY: "price_dummy_premium",
  STRIPE_PRICE_SUPERFAN: "price_dummy_superfan",
};
const ONLY_PREMIUM = { STRIPE_PRICE_MONTHLY: "price_dummy_premium" };

describe("the tier table", () => {
  it("pins the tiers, their order, prices and env names", () => {
    expect(SUBSCRIPTION_TIERS).toEqual(["standard", "premium", "superfan"]);
    expect(DEFAULT_TIER).toBe("premium");
    expect(TIER_CURRENCY).toBe("USD");
    expect(TIER_SPECS).toEqual({
      standard: { priceEnv: "STRIPE_PRICE_STANDARD", priceCents: 1499 },
      premium: { priceEnv: "STRIPE_PRICE_MONTHLY", priceCents: 2500 },
      superfan: { priceEnv: "STRIPE_PRICE_SUPERFAN", priceCents: 4900 },
    });
  });

  it("is the pg enum's value list, in the same order", () => {
    expect([...subscriptionTier.enumValues]).toEqual([...SUBSCRIPTION_TIERS]);
  });

  it("recognises only the exact keys", () => {
    expect(SUBSCRIPTION_TIERS.every(isSubscriptionTier)).toBe(true);
    for (const v of ["Premium", "gold", "", null, undefined, 3, ["premium"]]) {
      expect(isSubscriptionTier(v)).toBe(false);
    }
  });

  it("states each tier's value in currency units", () => {
    expect(SUBSCRIPTION_TIERS.map(tierValue)).toEqual([14.99, 25, 49]);
  });
});

describe("tierPriceIds", () => {
  it("trims, drops blanks, and maps every configured tier", () => {
    expect(tierPriceIds({ ...ALL, STRIPE_PRICE_STANDARD: "  price_dummy_standard " })).toEqual({
      standard: "price_dummy_standard",
      premium: "price_dummy_premium",
      superfan: "price_dummy_superfan",
    });
    expect(tierPriceIds({ ...ONLY_PREMIUM, STRIPE_PRICE_STANDARD: "   " })).toEqual({
      premium: "price_dummy_premium",
    });
    expect(tierPriceIds({})).toEqual({});
  });

  it("keeps a shared id for premium — never re-tiers today's subscribers", () => {
    expect(
      tierPriceIds({ ...ALL, STRIPE_PRICE_STANDARD: "price_dummy_premium" }),
    ).toEqual({ premium: "price_dummy_premium", superfan: "price_dummy_superfan" });
  });

  it("between standard and superfan, keeps a shared id for standard", () => {
    expect(
      tierPriceIds({ ...ALL, STRIPE_PRICE_SUPERFAN: "price_dummy_standard" }),
    ).toEqual({ standard: "price_dummy_standard", premium: "price_dummy_premium" });
  });
});

describe("duplicateTierPriceVars", () => {
  it("names every var that shares its value with another, sorted", () => {
    expect(duplicateTierPriceVars(ALL)).toEqual([]);
    expect(
      duplicateTierPriceVars({ ...ALL, STRIPE_PRICE_SUPERFAN: " price_dummy_premium" }),
    ).toEqual(["STRIPE_PRICE_MONTHLY", "STRIPE_PRICE_SUPERFAN"]);
    expect(
      duplicateTierPriceVars({
        STRIPE_PRICE_STANDARD: "price_dummy_x",
        STRIPE_PRICE_MONTHLY: "price_dummy_x",
        STRIPE_PRICE_SUPERFAN: "price_dummy_x",
      }),
    ).toEqual(["STRIPE_PRICE_MONTHLY", "STRIPE_PRICE_STANDARD", "STRIPE_PRICE_SUPERFAN"]);
  });

  it("does not count two blank vars as a duplicate", () => {
    expect(
      duplicateTierPriceVars({ ...ONLY_PREMIUM, STRIPE_PRICE_STANDARD: "", STRIPE_PRICE_SUPERFAN: " " }),
    ).toEqual([]);
  });
});

describe("classifyPrice", () => {
  const ids = tierPriceIds(ALL);

  it.each([
    ["price_dummy_standard", "standard"],
    ["price_dummy_premium", "premium"],
    ["price_dummy_superfan", "superfan"],
  ] as const)("the env price %s sells %s", (id, tier) => {
    expect(classifyPrice({ id }, ids)).toEqual({ tier });
  });

  it("lets the env id win over what the price says about itself", () => {
    expect(
      classifyPrice(
        { id: "price_dummy_standard", unit_amount: 4900, metadata: { plan: "monthly", tier: "superfan" } },
        ids,
      ),
    ).toEqual({ tier: "standard" });
  });

  it("reads a stamped tier off a membership price", () => {
    expect(
      classifyPrice({ id: "price_dummy_x", metadata: { plan: "monthly", tier: "superfan" } }, ids),
    ).toEqual({ tier: "superfan" });
  });

  it("treats an invalid stamped tier as absent", () => {
    expect(
      classifyPrice(
        { id: "price_dummy_x", unit_amount: 1499, metadata: { plan: "monthly", tier: "gold" } },
        ids,
      ),
    ).toEqual({ tier: null });
  });

  it("calls a plan-only price premium only at today's exact $25", () => {
    expect(
      classifyPrice({ id: "price_dummy_x", unit_amount: 2500, metadata: { plan: "monthly" } }, ids),
    ).toEqual({ tier: "premium" });
    expect(
      classifyPrice({ id: "price_dummy_x", unit_amount: 1499, metadata: { plan: "monthly" } }, ids),
    ).toEqual({ tier: null });
    expect(
      classifyPrice({ id: "price_dummy_x", unit_amount: null, metadata: { plan: "monthly" } }, ids),
    ).toEqual({ tier: null });
  });

  it("never takes a price for the membership on metadata.tier alone", () => {
    expect(
      classifyPrice({ id: "price_dummy_x", unit_amount: 2500, metadata: { tier: "premium" } }, ids),
    ).toBeNull();
  });

  it("is not the membership for any other plan, a missing price or a bare one", () => {
    expect(
      classifyPrice({ id: "price_dummy_x", unit_amount: 2500, metadata: { plan: "annual" } }, ids),
    ).toBeNull();
    expect(classifyPrice(undefined, ids)).toBeNull();
    expect(classifyPrice({ id: "price_dummy_x", unit_amount: 2500 }, {})).toBeNull();
    expect(classifyPrice({ id: "price_dummy_x", metadata: null }, ids)).toBeNull();
  });
});

describe("offeredTiers", () => {
  it("with only today's price set offers exactly today's plan", () => {
    expect(offeredTiers(ONLY_PREMIUM)).toEqual([
      { key: "premium", priceCents: 2500, currency: "USD", isDefault: true },
    ]);
  });

  it("with all three set offers them in display order", () => {
    expect(offeredTiers(ALL)).toEqual([
      { key: "standard", priceCents: 1499, currency: "USD", isDefault: false },
      { key: "premium", priceCents: 2500, currency: "USD", isDefault: true },
      { key: "superfan", priceCents: 4900, currency: "USD", isDefault: false },
    ]);
  });
});

describe("resolveCheckoutTier", () => {
  it("takes an exact offered key", () => {
    expect(resolveCheckoutTier("superfan", ALL)).toBe("superfan");
    expect(resolveCheckoutTier("standard", ALL)).toBe("standard");
  });

  it("falls back to premium for anything else", () => {
    expect(resolveCheckoutTier("superfan", ONLY_PREMIUM)).toBe("premium"); // not offered
    for (const raw of ["Premium", "SUPERFAN", "gold", ["superfan"], null, undefined, 2]) {
      expect(resolveCheckoutTier(raw, ALL)).toBe("premium");
    }
  });
});

describe("playbackQualityForTier", () => {
  it("caps standard and an unknown tier at HD, and lets premium and superfan through", () => {
    expect(SUBSCRIPTION_TIERS.map(playbackQualityForTier)).toEqual(["hd", "uhd", "uhd"]);
    expect(playbackQualityForTier(null)).toBe("hd");
  });
});
