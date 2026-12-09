import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  getOfferedTiers,
  getTierOffer,
  resolveCheckoutPrice,
  warnOnTierAmountDrift,
} from "./checkout-session";

// The env-reading seam between the checkout builders and the pure tier table
// (#537): which tiers are on sale, and which Stripe price a raw request buys.

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function offer(prices: { standard?: string; premium?: string; superfan?: string }) {
  vi.stubEnv("STRIPE_PRICE_STANDARD", prices.standard ?? "");
  vi.stubEnv("STRIPE_PRICE_MONTHLY", prices.premium ?? "");
  vi.stubEnv("STRIPE_PRICE_SUPERFAN", prices.superfan ?? "");
}

describe("getOfferedTiers", () => {
  it("offers only Premium while only its price is set — today's production", () => {
    offer({ premium: "price_monthly" });

    expect(getOfferedTiers()).toEqual([
      { key: "premium", priceCents: 2500, currency: "USD", isDefault: true },
    ]);
  });

  it("lists every configured tier in display order — and never a price id", () => {
    offer({
      standard: "price_dummy_standard",
      premium: "price_monthly",
      superfan: "price_dummy_superfan",
    });

    const tiers = getOfferedTiers();
    expect(tiers.map((t) => t.key)).toEqual(["standard", "premium", "superfan"]);
    expect(JSON.stringify(tiers)).not.toContain("price_");
  });
});

describe("getTierOffer", () => {
  it.each([[undefined], ["0"], ["true"]])(
    "announces no greetings with TIER_GREETINGS_ENABLED=%j",
    (value) => {
      offer({ premium: "price_monthly", superfan: "price_dummy_superfan" });
      if (value === undefined) vi.stubEnv("TIER_GREETINGS_ENABLED", undefined);
      else vi.stubEnv("TIER_GREETINGS_ENABLED", value);

      expect(getTierOffer().greetings).toBe(false);
    },
  );

  it('announces greetings with TIER_GREETINGS_ENABLED="1" — and still offers the configured tiers', () => {
    offer({ premium: "price_monthly", superfan: "price_dummy_superfan" });
    vi.stubEnv("TIER_GREETINGS_ENABLED", "1");

    const o = getTierOffer();
    expect(o.greetings).toBe(true);
    expect(o.tiers.map((t) => t.key)).toEqual(["premium", "superfan"]);
  });
});

describe("resolveCheckoutPrice", () => {
  it("sells an offered tier at its own price", () => {
    offer({ premium: "price_monthly", superfan: "price_dummy_superfan" });

    expect(resolveCheckoutPrice("superfan")).toEqual({
      tier: "superfan",
      priceId: "price_dummy_superfan",
    });
  });

  it.each([[undefined], [null], ["standard"], ["Superfan"], ["price_dummy_superfan"], [["superfan"]], [7]])(
    "sells Premium for %j — never an error, never a price id from the request",
    (raw) => {
      offer({ premium: "price_monthly", superfan: "price_dummy_superfan" });

      expect(resolveCheckoutPrice(raw)).toEqual({
        tier: "premium",
        priceId: "price_monthly",
      });
    },
  );

  it("throws today's exact message when the Premium price is unset", () => {
    offer({ superfan: "price_dummy_superfan" });

    expect(() => resolveCheckoutPrice(undefined)).toThrow(
      new Error("Stripe price for monthly not configured"),
    );
    // An offered tier still sells: only the default can lack a price.
    expect(resolveCheckoutPrice("superfan").priceId).toBe("price_dummy_superfan");
  });
});

describe("warnOnTierAmountDrift", () => {
  it("logs ids and the tier key when the subtotal is not the table's price", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    warnOnTierAmountDrift({ id: "cs_test_1", amount_subtotal: 2600 }, "premium", "price_monthly");

    expect(error).toHaveBeenCalledWith(
      "checkout: tier price amount differs from the tier table",
      { tier: "premium", priceId: "price_monthly", sessionId: "cs_test_1" },
    );
  });

  it.each([[2500], [null], [undefined]])("stays quiet for a subtotal of %j", (amount) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    warnOnTierAmountDrift({ id: "cs_test_1", amount_subtotal: amount }, "premium", "price_monthly");

    expect(error).not.toHaveBeenCalled();
  });
});
