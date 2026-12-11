import { describe, expect, it } from "vitest";
import { checkoutGate, chooserHref } from "./checkout-gate";
import type { SubscriptionTier } from "./subscription-tiers";

const ALL: SubscriptionTier[] = ["standard", "premium", "superfan"];
const ONE: SubscriptionTier[] = ["premium"];

describe("checkoutGate (#552)", () => {
  it("one tier on sale: always proceeds — signed in or not, with or without a tier", () => {
    for (const signedIn of [true, false]) {
      for (const tier of [undefined, "premium", "garbage", ["premium"]]) {
        expect(checkoutGate({ offered: ONE, tier, signedIn })).toEqual({
          kind: "proceed",
        });
      }
    }
  });

  it("several tiers: a signed-in buyer with an exact offered key proceeds", () => {
    for (const tier of ALL) {
      expect(checkoutGate({ offered: ALL, tier, signedIn: true })).toEqual({
        kind: "proceed",
      });
    }
  });

  it("several tiers: no tier, garbage, a case variant or an array is no choice → the chooser", () => {
    for (const tier of [undefined, null, "", "garbage", "Standard", "PREMIUM", ["standard"], 1]) {
      expect(checkoutGate({ offered: ALL, tier, signedIn: true })).toEqual({
        kind: "chooser",
        tier: null,
      });
    }
  });

  it("several tiers: a tier that is not on sale is no choice", () => {
    expect(
      checkoutGate({ offered: ["standard", "premium"], tier: "superfan", signedIn: true }),
    ).toEqual({ kind: "chooser", tier: null });
  });

  it("several tiers: an anonymous visitor never proceeds, and keeps an offered tier for preselection", () => {
    expect(checkoutGate({ offered: ALL, tier: "standard", signedIn: false })).toEqual({
      kind: "chooser",
      tier: "standard",
    });
    expect(checkoutGate({ offered: ALL, tier: undefined, signedIn: false })).toEqual({
      kind: "chooser",
      tier: null,
    });
    expect(checkoutGate({ offered: ALL, tier: "Standard", signedIn: false })).toEqual({
      kind: "chooser",
      tier: null,
    });
  });
});

describe("chooserHref", () => {
  const NONE = { showSlug: null, episodeId: null, resume: null };

  it("is bare /subscribe with nothing to carry", () => {
    expect(chooserHref(NONE, null)).toBe("/subscribe");
  });

  it("keeps show, ep, resume in the paywall's order, then the tier", () => {
    expect(
      chooserHref({ showSlug: "the-scarlet-oath", episodeId: "ep-3", resume: "128" }, "standard"),
    ).toBe("/subscribe?show=the-scarlet-oath&ep=ep-3&resume=128&tier=standard");
    expect(chooserHref({ ...NONE, showSlug: "s" }, null)).toBe("/subscribe?show=s");
    expect(chooserHref(NONE, "superfan")).toBe("/subscribe?tier=superfan");
  });

  it("encodes the values", () => {
    expect(chooserHref({ ...NONE, showSlug: "a b&c" }, null)).toBe(
      "/subscribe?show=a+b%26c",
    );
  });
});
