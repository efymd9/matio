import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { offeredTiers, type SubscriptionTier } from "./subscription-tiers";
import {
  buildCheckoutHref,
  defaultOfferedTier,
  formatTierPrice,
  TIER_CARDS_MIN_WIDTH_PX,
  TIER_PAYWALL_CARDS_MIN_HEIGHT_PX,
  tierGreetingsEnabled,
  tierPerks,
  tierSummary,
} from "./tier-offer";

const ALL: SubscriptionTier[] = ["standard", "premium", "superfan"];

describe("formatTierPrice", () => {
  it("prints whole dollars without cents and keeps cents otherwise", () => {
    expect(formatTierPrice(1499)).toBe("$14.99");
    expect(formatTierPrice(2500)).toBe("$25");
    expect(formatTierPrice(4900)).toBe("$49");
    expect(formatTierPrice(999)).toBe("$9.99");
    expect(formatTierPrice(1005)).toBe("$10.05");
  });
});

describe("tierGreetingsEnabled", () => {
  it("is on only for exactly \"1\"", () => {
    expect(tierGreetingsEnabled({ TIER_GREETINGS_ENABLED: "1" })).toBe(true);
    for (const v of ["true", " 1", "", "0", "yes"]) {
      expect(tierGreetingsEnabled({ TIER_GREETINGS_ENABLED: v })).toBe(false);
    }
    expect(tierGreetingsEnabled({})).toBe(false);
  });
});

describe("tierPerks — the full lists on the cards", () => {
  it("all three on sale, greetings off", () => {
    const o = { greetings: false, offered: ALL };
    expect(tierPerks("standard", o)).toEqual(["fullLibrary", "upToFullHd"]);
    expect(tierPerks("premium", o)).toEqual(["everythingInStandard", "upTo4k"]);
    expect(tierPerks("superfan", o)).toEqual([
      "everythingInPremium",
      "supportsStudio",
    ]);
  });

  it("all three on sale, greetings on", () => {
    const o = { greetings: true, offered: ALL };
    expect(tierPerks("standard", o)).toEqual(["fullLibrary", "upToFullHd"]);
    expect(tierPerks("premium", o)).toEqual([
      "everythingInStandard",
      "upTo4k",
      "monthlyGreeting",
      "requestGreeting",
    ]);
    expect(tierPerks("superfan", o)).toEqual([
      "everythingInPremium",
      "moreGreetings",
      "supportsStudio",
    ]);
  });

  it("Standard off sale: Premium spells out Standard's perks instead of naming it", () => {
    const offered: SubscriptionTier[] = ["premium", "superfan"];
    expect(tierPerks("premium", { greetings: false, offered })).toEqual([
      "fullLibrary",
      "upToFullHd",
      "upTo4k",
    ]);
    expect(tierPerks("premium", { greetings: true, offered })).toEqual([
      "fullLibrary",
      "upToFullHd",
      "upTo4k",
      "monthlyGreeting",
      "requestGreeting",
    ]);
    // Premium is still on sale, so Superfan may refer to it.
    expect(tierPerks("superfan", { greetings: false, offered })).toEqual([
      "everythingInPremium",
      "supportsStudio",
    ]);
  });

  it("Premium alone: its list never refers to another plan", () => {
    const offered: SubscriptionTier[] = ["premium"];
    expect(tierPerks("premium", { greetings: false, offered })).toEqual([
      "fullLibrary",
      "upToFullHd",
      "upTo4k",
    ]);
  });

  it("Premium off sale: Superfan spells out Premium's own list", () => {
    const offered: SubscriptionTier[] = ["standard", "superfan"];
    expect(tierPerks("superfan", { greetings: false, offered })).toEqual([
      "everythingInStandard",
      "upTo4k",
      "supportsStudio",
    ]);
    expect(
      tierPerks("superfan", { greetings: true, offered: ["superfan"] }),
    ).toEqual([
      "fullLibrary",
      "upToFullHd",
      "upTo4k",
      "monthlyGreeting",
      "requestGreeting",
      "moreGreetings",
      "supportsStudio",
    ]);
  });
});

describe("tierSummary — the two-item line on the rows", () => {
  it("all three on sale, greetings off", () => {
    const o = { greetings: false, offered: ALL };
    expect(tierSummary("standard", o)).toEqual(["fullLibrary", "upToFullHd"]);
    expect(tierSummary("premium", o)).toEqual(["fullLibrary", "upTo4k"]);
    expect(tierSummary("superfan", o)).toEqual([
      "everythingInPremium",
      "supportsStudio",
    ]);
  });

  it("all three on sale, greetings on", () => {
    const o = { greetings: true, offered: ALL };
    expect(tierSummary("standard", o)).toEqual(["fullLibrary", "upToFullHd"]);
    expect(tierSummary("premium", o)).toEqual(["upTo4k", "monthlyGreeting"]);
    expect(tierSummary("superfan", o)).toEqual([
      "moreGreetings",
      "supportsStudio",
    ]);
  });

  it("subsets: [premium, superfan] and [premium]", () => {
    const pair: SubscriptionTier[] = ["premium", "superfan"];
    expect(tierSummary("premium", { greetings: false, offered: pair })).toEqual([
      "fullLibrary",
      "upTo4k",
    ]);
    expect(
      tierSummary("superfan", { greetings: false, offered: pair }),
    ).toEqual(["everythingInPremium", "supportsStudio"]);
    expect(
      tierSummary("premium", { greetings: false, offered: ["premium"] }),
    ).toEqual(["fullLibrary", "upTo4k"]);
  });

  it("Premium off sale: Superfan spells out Premium's summary", () => {
    expect(
      tierSummary("superfan", {
        greetings: false,
        offered: ["standard", "superfan"],
      }),
    ).toEqual(["fullLibrary", "upTo4k", "supportsStudio"]);
  });
});

describe("defaultOfferedTier", () => {
  it("prefers the default tier", () => {
    const tiers = offeredTiers({
      STRIPE_PRICE_STANDARD: "price_s",
      STRIPE_PRICE_MONTHLY: "price_p",
      STRIPE_PRICE_SUPERFAN: "price_f",
    });
    expect(defaultOfferedTier(tiers)?.key).toBe("premium");
  });

  it("falls back to the first tier when the default is not offered", () => {
    const tiers = offeredTiers({
      STRIPE_PRICE_STANDARD: "price_s",
      STRIPE_PRICE_SUPERFAN: "price_f",
    });
    expect(defaultOfferedTier(tiers)?.key).toBe("standard");
  });

  it("is undefined for an empty list", () => {
    expect(defaultOfferedTier([])).toBeUndefined();
  });
});

describe("buildCheckoutHref", () => {
  it("reproduces today's paywall link exactly", () => {
    expect(buildCheckoutHref({ show: "the-scarlet-oath", ep: "ep-3" })).toBe(
      "/checkout?show=the-scarlet-oath&ep=ep-3",
    );
  });

  it("keeps the default tier out of the link and appends any other", () => {
    expect(
      buildCheckoutHref({ show: "s", ep: "e", tier: "premium" }),
    ).toBe("/checkout?show=s&ep=e");
    expect(
      buildCheckoutHref({ show: "s", ep: "e", tier: "standard" }),
    ).toBe("/checkout?show=s&ep=e&tier=standard");
  });

  it("with several tiers on sale names EVERY tier, the default included (#552)", () => {
    for (const tier of ["standard", "premium", "superfan"] as const) {
      expect(
        buildCheckoutHref({ show: "s", ep: "e", tier, multiTier: true }),
      ).toBe(`/checkout?show=s&ep=e&tier=${tier}`);
    }
  });

  it("with one tier on sale (multiTier false or absent) is today's link", () => {
    expect(
      buildCheckoutHref({ show: "s", ep: "e", tier: "premium", multiTier: false }),
    ).toBe("/checkout?show=s&ep=e");
    expect(buildCheckoutHref({ show: "s", ep: "e", tier: "premium" })).toBe(
      "/checkout?show=s&ep=e",
    );
  });

  it("orders show, ep, resume, tier", () => {
    expect(
      buildCheckoutHref({ tier: "superfan", resume: 128, ep: "e", show: "s" }),
    ).toBe("/checkout?show=s&ep=e&resume=128&tier=superfan");
  });

  it("drops a resume that is 0, null or under a second, and floors the rest", () => {
    expect(buildCheckoutHref({ show: "s", resume: 0 })).toBe("/checkout?show=s");
    expect(buildCheckoutHref({ show: "s", resume: null })).toBe(
      "/checkout?show=s",
    );
    expect(buildCheckoutHref({ show: "s", resume: 0.4 })).toBe(
      "/checkout?show=s",
    );
    expect(buildCheckoutHref({ show: "s", resume: 128 })).toBe(
      "/checkout?show=s&resume=128",
    );
    expect(buildCheckoutHref({ show: "s", resume: 128.9 })).toBe(
      "/checkout?show=s&resume=128",
    );
  });

  it("is bare /checkout with nothing to carry", () => {
    expect(buildCheckoutHref({})).toBe("/checkout");
    expect(buildCheckoutHref({ show: null, ep: null })).toBe("/checkout");
  });

  it("encodes the values", () => {
    expect(buildCheckoutHref({ show: "a b&c", ep: "x/y" })).toBe(
      "/checkout?show=a+b%26c&ep=x%2Fy",
    );
  });
});

describe("TIER_CARDS_MIN_WIDTH_PX", () => {
  it("is the tablet breakpoint in app/globals.css", () => {
    const css = readFileSync(join(__dirname, "..", "app", "globals.css"), "utf8");
    expect(css).toContain(`--breakpoint-tablet: ${TIER_CARDS_MIN_WIDTH_PX}px;`);
  });

  it("is the width every container query in the tier chooser uses", () => {
    const src = readFileSync(
      join(__dirname, "..", "components", "site", "tier-chooser.tsx"),
      "utf8",
    );
    const widths = [...src.matchAll(/@container\(min-width:(\d+)px/g)].map(
      (m) => Number(m[1]),
    );
    expect(widths.length).toBeGreaterThan(0);
    expect(new Set(widths)).toEqual(new Set([TIER_CARDS_MIN_WIDTH_PX]));
    const heights = [...src.matchAll(/@container\(min-width:\d+px\)_and_\(min-height:(\d+)px/g)].map(
      (m) => Number(m[1]),
    );
    // The paywall's two literals: rows hidden, cards shown.
    expect(heights).toEqual([
      TIER_PAYWALL_CARDS_MIN_HEIGHT_PX,
      TIER_PAYWALL_CARDS_MIN_HEIGHT_PX,
    ]);
  });
});
