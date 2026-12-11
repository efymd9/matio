/** @vitest-environment jsdom */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OfferedTier } from "@/lib/subscription-tiers";
import type { TierOffer } from "@/lib/tier-offer";

import { en } from "@/lib/i18n/dictionaries";
import { isNextLink, prefetchOf } from "@/tools/test/next-link-probe";

// `prefetch={false}` leaves no trace in the HTML — the probe records it
// (see its header; shared with the #259 / #260 suites).
vi.mock("next/link", async () => await import("@/tools/test/next-link-probe"));

// Clerk's <Show> is the auth branch; the wallet slot lives inside its
// "signed-in" arm. Rendering both arms would hide exactly the bug this suite
// exists to catch, so the mock honours the `when` prop.
vi.mock("@clerk/nextjs", () => ({
  Show: ({
    when,
    children,
  }: {
    when: string;
    children: React.ReactNode;
  }) => (when === "signed-in" ? <>{children}</> : null),
  SignInButton: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SignUpButton: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock("@/lib/i18n/client", async () => {
  const { en } = await import("@/lib/i18n/dictionaries");
  return { useT: () => en };
});

const posthog = vi.hoisted(() => ({
  capturePostHog: vi.fn(),
  onPostHogReady: vi.fn((cb: () => void) => {
    void cb;
    return () => undefined;
  }),
}));
vi.mock("@/lib/posthog-events", () => posthog);

// The real chooser renders (its own suite covers it); only the DOM read of
// which layout is on screen is a spy — jsdom applies no CSS, so the real
// read would always answer "rows" and prove nothing about what is passed in.
const chooser = vi.hoisted(() => ({
  readTierLayout: vi.fn((root: Element | null) => {
    void root;
    return "cards" as const;
  }),
}));
vi.mock("@/components/site/tier-chooser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/site/tier-chooser")>()),
  readTierLayout: chooser.readTierLayout,
}));

// next/dynamic would defer the wallet component past the assertion; render it
// synchronously so "did the paywall mount it at all" is what is measured.
vi.mock("next/dynamic", () => ({
  default: (loader: () => Promise<{ default: unknown }>) => {
    void loader;
    return function WalletStub({ tier }: { tier?: string }) {
      return <div data-testid="wallet-slot" data-tier={tier ?? ""} />;
    };
  },
}));

import { Paywall } from "./paywall";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const STANDARD: OfferedTier = { key: "standard", priceCents: 1499, currency: "USD", isDefault: false };
const PREMIUM: OfferedTier = { key: "premium", priceCents: 2500, currency: "USD", isDefault: true };
const SUPERFAN: OfferedTier = { key: "superfan", priceCents: 4900, currency: "USD", isDefault: false };
const SINGLE: TierOffer = { tiers: [PREMIUM], greetings: false };
const MULTI: TierOffer = { tiers: [STANDARD, PREMIUM, SUPERFAN], greetings: false };

// paywall_shown fires from onPostHogReady — run the callback at once.
function postHogReadyNow() {
  posthog.onPostHogReady.mockImplementation((cb: () => void) => {
    cb();
    return () => undefined;
  });
}

describe("Paywall — the in-place wallet slot (#210)", () => {
  it("mounts nothing wallet-shaped when no publishable key was threaded down", () => {
    // The key is a runtime read gated on WALLET_EXPRESS_CHECKOUT, so null is
    // the state on every deployment where the vertical is dark. Nothing may be
    // mounted then — not a hidden slot, not Stripe.js.
    render(<Paywall showSlug="the-scarlet-oath" walletPublishableKey={null} />);

    expect(screen.queryByTestId("wallet-slot")).toBeNull();
  });

  it("mounts nothing when the prop is omitted entirely", () => {
    // Every pre-existing call site passes no such prop; they must be unchanged.
    render(<Paywall showSlug="the-scarlet-oath" />);

    expect(screen.queryByTestId("wallet-slot")).toBeNull();
  });

  it("mounts the wallet slot for a signed-in viewer once a key is present", () => {
    render(
      <Paywall showSlug="the-scarlet-oath" walletPublishableKey="pk_test_x" />,
    );

    expect(screen.getByTestId("wallet-slot")).toBeTruthy();
  });

  it("keeps the card CTA visible alongside the wallet", () => {
    // Apple's Acceptable Use Guidelines require the wallet to sit ALONGSIDE
    // other payment methods, and a device with no wallet must still be able to
    // pay — so the CTA is never traded away for the button.
    render(
      <Paywall showSlug="the-scarlet-oath" walletPublishableKey="pk_test_x" />,
    );

    const cta = screen.getByRole("link", { name: /subscribe/i });
    // Straight to /checkout since #462 — the card form, no /subscribe card.
    expect(cta.getAttribute("href")).toContain("/checkout?show=the-scarlet-oath");
  });

  it("carries the episode and playhead into the wallet's checkout target", () => {
    // The same params the card CTA carries: without them a new subscriber
    // resumes episode 1 at another episode's playhead.
    render(
      <Paywall
        showSlug="the-scarlet-oath"
        episodeId="ep-3"
        resumeSeconds={128}
        walletPublishableKey="pk_test_x"
      />,
    );

    const href = screen.getByRole("link", { name: /subscribe/i }).getAttribute("href");
    expect(href).toContain("ep=ep-3");
    expect(href).toContain("resume=128");
  });
});

describe("Paywall — the signed-in link goes straight to /checkout, never prefetched (#264, #462)", () => {
  // #264: the link pointed at /subscribe, whose render writes (trial linking,
  // attribution) — next/link prefetches whatever scrolls into view, so a
  // viewer merely SHOWN the paywall got those writes without a click. Since
  // #462 it points at /checkout (the watch page has already done those
  // writes); the prefetch stays off — intent must be a click, not an
  // impression (the same class as #259 / #260).

  it("Continue · Subscribe is a next/link to /checkout, with prefetch switched off", () => {
    render(<Paywall showSlug="the-scarlet-oath" episodeId="ep-3" />);

    const cta = screen.getByRole("link", {
      name: en.paywall.continueSubscribe,
    });
    expect(cta.getAttribute("href")).toBe(
      "/checkout?show=the-scarlet-oath&ep=ep-3",
    );
    // Still next/link: the click itself keeps client navigation.
    expect(isNextLink(cta)).toBe(true);
    expect(prefetchOf(cta)).toBe("false");
  });
});

describe("Paywall — one plan on sale names its price (#470, #537)", () => {
  it("Subscribe · $25/mo, to exactly today's /checkout link, with the charged-today fine print", () => {
    render(
      <Paywall
        showSlug="the-scarlet-oath"
        episodeId="ep-3"
        variant="tier"
        tierOffer={SINGLE}
      />,
    );

    const cta = screen.getByRole("link", { name: "Subscribe · $25/mo" });
    expect(cta.getAttribute("href")).toBe(
      "/checkout?show=the-scarlet-oath&ep=ep-3",
    );
    expect(prefetchOf(cta)).toBe("false");
    expect(
      screen.getByText("Charged today · Cancel anytime from your account."),
    ).toBeTruthy();
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });

  it("without an offer the button and fine print are what they were", () => {
    render(<Paywall showSlug="the-scarlet-oath" variant="tier" />);

    expect(
      screen.getByRole("link", { name: en.paywall.continueSubscribe }),
    ).toBeTruthy();
    expect(
      screen.getByText(en.paywall.cancelAnytimeFromAccount),
    ).toBeTruthy();
  });

  it("no offer at all: the sheet, and the signed-in click reports the default plan", () => {
    render(
      <Paywall showSlug="the-scarlet-oath" episodeId="ep-3" variant="tier" />,
    );

    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryByTestId("tier-rows")).toBeNull();
    const cta = screen.getByRole("link", { name: en.paywall.continueSubscribe });
    expect(cta.getAttribute("href")).toBe(
      "/checkout?show=the-scarlet-oath&ep=ep-3",
    );
    fireEvent.click(cta);

    expect(posthog.capturePostHog).toHaveBeenCalledWith("signup_cta_clicked", {
      auth: "signed_in",
      subscription_tier: "premium",
      layout: "single",
    });
  });

  it("paywall_shown without an offer reports no offered tiers, layout single", () => {
    postHogReadyNow();
    render(<Paywall showSlug="the-scarlet-oath" variant="tier" />);

    expect(posthog.capturePostHog).toHaveBeenCalledWith("paywall_shown", {
      show_slug: "the-scarlet-oath",
      wall: "subscription",
      offered_tiers: [],
      layout: "single",
    });
    expect(chooser.readTierLayout).not.toHaveBeenCalled();
  });

  it("the wallet is told which plan it sells", () => {
    render(
      <Paywall
        showSlug="the-scarlet-oath"
        variant="tier"
        tierOffer={SINGLE}
        walletPublishableKey="pk_test_x"
      />,
    );

    expect(screen.getByTestId("wallet-slot").getAttribute("data-tier")).toBe(
      "premium",
    );
  });

  it("the click reports the plan and the single layout", () => {
    render(
      <Paywall showSlug="the-scarlet-oath" variant="tier" tierOffer={SINGLE} />,
    );
    fireEvent.click(screen.getByRole("link", { name: "Subscribe · $25/mo" }));

    expect(posthog.capturePostHog).toHaveBeenCalledWith("signup_cta_clicked", {
      auth: "signed_in",
      subscription_tier: "premium",
      layout: "single",
    });
  });

  it("paywall_shown carries the offered tiers and layout: single — no DOM read", () => {
    postHogReadyNow();
    render(
      <Paywall showSlug="the-scarlet-oath" variant="tier" tierOffer={SINGLE} />,
    );

    expect(posthog.capturePostHog).toHaveBeenCalledWith("paywall_shown", {
      show_slug: "the-scarlet-oath",
      wall: "subscription",
      offered_tiers: ["premium"],
      layout: "single",
    });
    expect(chooser.readTierLayout).not.toHaveBeenCalled();
  });

  it("keeps the 16:9 frame", () => {
    const { container } = render(
      <Paywall showSlug="the-scarlet-oath" variant="tier" tierOffer={SINGLE} />,
    );

    expect((container.firstElementChild as HTMLElement).className).toContain(
      "sm:aspect-video",
    );
  });
});

describe("Paywall — several plans on sale: the chooser is the wall (#537)", () => {
  it("renders the plan chooser instead of the sheet: no badge, no wallet", () => {
    render(
      <Paywall
        showSlug="the-scarlet-oath"
        episodeId="ep-3"
        variant="tier"
        tierOffer={MULTI}
        walletPublishableKey="pk_test_x"
      />,
    );

    expect(
      within(screen.getByTestId("tier-rows")).getAllByRole("radio"),
    ).toHaveLength(3);
    expect(screen.queryByText(en.paywall.allFreeWatched)).toBeNull();
    expect(screen.queryByTestId("wallet-slot")).toBeNull();
    expect(
      screen.queryByRole("link", { name: en.paywall.continueSubscribe }),
    ).toBeNull();
  });

  it("hands the chooser the offer's greetings flag: off — no greeting promised", () => {
    const { container } = render(
      <Paywall showSlug="the-scarlet-oath" variant="tier" tierOffer={MULTI} />,
    );

    expect(screen.getByTestId("tier-rows")).toBeTruthy();
    expect(container.textContent).not.toMatch(/greeting/i);
  });

  it("hands the chooser the offer's greetings flag: on — the greeting perks are listed", () => {
    const { container } = render(
      <Paywall
        showSlug="the-scarlet-oath"
        variant="tier"
        tierOffer={{ ...MULTI, greetings: true }}
      />,
    );

    expect(container.textContent).toMatch(/greeting/i);
    expect(
      within(screen.getByTestId("tier-cards")).getByText(
        "A monthly video greeting from Adrian & Victoria",
      ),
    ).toBeTruthy();
  });

  it("carries the show, the episode and the playhead into every chooser link", () => {
    render(
      <Paywall
        showSlug="the-scarlet-oath"
        episodeId="ep-3"
        resumeSeconds={128}
        variant="tier"
        tierOffer={MULTI}
      />,
    );

    const rows = within(screen.getByTestId("tier-rows"));
    const cta = () => rows.getByRole("link", { name: /^Continue with/ });
    // Several plans on sale (#552): Premium's link names its tier too —
    // /checkout without one goes back to the chooser.
    expect(cta().getAttribute("href")).toBe(
      "/checkout?show=the-scarlet-oath&ep=ep-3&resume=128&tier=premium",
    );
    fireEvent.click(rows.getByRole("radio", { name: /^Standard/ }));
    expect(cta().getAttribute("href")).toBe(
      "/checkout?show=the-scarlet-oath&ep=ep-3&resume=128&tier=standard",
    );

    const card = within(screen.getByTestId("tier-cards")).getByRole("link", {
      name: /^Choose Standard/,
    });
    const params = new URL(card.getAttribute("href")!, "https://matio.test")
      .searchParams;
    expect(params.get("show")).toBe("the-scarlet-oath");
    expect(params.get("ep")).toBe("ep-3");
    expect(params.get("resume")).toBe("128");
    expect(params.get("tier")).toBe("standard");
  });

  it("the legacy trial wall never offers a plan choice", () => {
    render(
      <Paywall showSlug="the-scarlet-oath" variant="trial" tierOffer={MULTI} />,
    );

    expect(screen.queryByRole("radiogroup")).toBeNull();
  });

  it("paywall_shown reports all three keys and the layout read from the wall's own root", () => {
    postHogReadyNow();
    const { container } = render(
      <Paywall showSlug="the-scarlet-oath" variant="tier" tierOffer={MULTI} />,
    );

    expect(chooser.readTierLayout).toHaveBeenCalledWith(
      container.firstElementChild,
    );
    expect(posthog.capturePostHog).toHaveBeenCalledWith("paywall_shown", {
      show_slug: "the-scarlet-oath",
      wall: "subscription",
      offered_tiers: ["standard", "premium", "superfan"],
      layout: "cards",
    });
  });

  it("drops the 16:9 frame — there is no video behind the chooser", () => {
    const { container } = render(
      <Paywall showSlug="the-scarlet-oath" variant="tier" tierOffer={MULTI} />,
    );

    expect((container.firstElementChild as HTMLElement).className).not.toContain(
      "aspect-video",
    );
  });
});
