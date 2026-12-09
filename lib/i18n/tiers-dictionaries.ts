// Copy of the membership tiers (#537): plan names, perks, the chooser on the
// paywall and /subscribe, a subscriber's plan status. English only.
//
// Web-only on purpose, like ideas-dictionaries.ts and careers-dictionaries.ts:
// dictionaries.ts is bundled and type-checked by the Expo app, and tier copy
// must never reach the app (App Store 3.1.1). Types come in by RELATIVE path
// so the module stays universal; nothing in mobile/ imports it.
//
// Prices are never written here — they come from TIER_SPECS through
// formatTierPrice (lib/tier-offer.ts), one source for every surface.

import type { SubscriptionTier } from "../subscription-tiers";
import type { TierPerk } from "../tier-offer";

export const tiersEn = {
  names: {
    standard: "Standard",
    premium: "Premium",
    superfan: "Superfan",
  } satisfies Record<SubscriptionTier, string>,
  perk: {
    fullLibrary: "Full library",
    upToFullHd: "Up to Full HD",
    upTo4k: "Up to 4K where available",
    everythingInStandard: "Everything in Standard",
    everythingInPremium: "Everything in Premium",
    monthlyGreeting: "A monthly video greeting from Adrian & Victoria",
    requestGreeting: "Request your own greeting",
    moreGreetings: "More greetings from Adrian & Victoria",
    supportsStudio: "Directly supports the studio",
  } satisfies Record<TierPerk, string>,
  perkShort: {
    fullLibrary: "Full library",
    upToFullHd: "Up to Full HD",
    upTo4k: "Up to 4K",
    everythingInStandard: "Everything in Standard",
    everythingInPremium: "Everything in Premium",
    monthlyGreeting: "Monthly greeting",
    requestGreeting: "Request a greeting",
    moreGreetings: "More greetings",
    supportsStudio: "Supports the studio",
  } satisfies Record<TierPerk, string>,
  superfanTagline: "For fans who want to back the studio.",
  chooser: {
    kicker: "Choose your plan",
    allPlansInclude: "All plans include every show and every new episode.",
    keepWatching: (show: string) => `Keep watching ${show}`,
    mostPopular: "Most popular",
    perMonthShort: "/mo",
    perMonthLong: "/month",
    continueWith: (name: string, price: string) =>
      `Continue with ${name} · ${price}/mo`,
    choose: (name: string) => `Choose ${name}`,
    chargedToday: "Charged today · Cancel anytime",
    chargedTodaySentence: "Charged today · Cancel anytime.",
  },
  single: {
    subscribeCta: (price: string) => `Subscribe · ${price}/mo`,
    chargedTodayFromAccount:
      "Charged today · Cancel anytime from your account.",
  },
  status: {
    yourPlan: (name: string) => `Your plan: ${name}`,
    activeNextBilling: (date: string) => `Active · next billing date ${date}`,
    cancellationScheduled: (date: string) =>
      `Cancellation scheduled · access until ${date}`,
    pastDue:
      "Your last payment didn't go through. Update your card in Manage subscription.",
    changePlan: "Change plan",
  },
  support: {
    switchPlans:
      "You can switch between plans there too; the portal shows the new price, and any charge, before you confirm.",
  },
};

export type TiersDict = typeof tiersEn;
