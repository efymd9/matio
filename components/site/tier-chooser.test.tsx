/** @vitest-environment jsdom */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { prefetchOf } from "@/tools/test/next-link-probe";
import type { OfferedTier } from "@/lib/subscription-tiers";

// `prefetch={false}` leaves no trace in the HTML — the probe records it.
vi.mock("next/link", async () => await import("@/tools/test/next-link-probe"));

const posthog = vi.hoisted(() => ({ capturePostHog: vi.fn() }));
vi.mock("@/lib/posthog-events", () => posthog);

import {
  readTierLayout,
  TIER_LAYOUT_ATTR,
  TierChooser,
  type TierChooserProps,
} from "./tier-chooser";

// jsdom applies no CSS, so in `auto` both layouts are in the DOM — every
// query is scoped to one subtree, which is also what the viewer sees.
const STANDARD: OfferedTier = { key: "standard", priceCents: 1499, currency: "USD", isDefault: false };
const PREMIUM: OfferedTier = { key: "premium", priceCents: 2500, currency: "USD", isDefault: true };
const SUPERFAN: OfferedTier = { key: "superfan", priceCents: 4900, currency: "USD", isDefault: false };
const THREE = [STANDARD, PREMIUM, SUPERFAN];

function renderChooser(over: Partial<TierChooserProps> = {}) {
  return render(
    <TierChooser
      tiers={THREE}
      greetings={false}
      surface="paywall"
      checkout={{ show: "s", ep: "e", resume: 128 }}
      showTitle="The Scarlet Oath"
      episodeLabel="Ep. 8"
      showSlug="s"
      {...over}
    />,
  );
}

const rows = () => within(screen.getByTestId("tier-rows"));
const cards = () => within(screen.getByTestId("tier-cards"));
const rowsCta = () => rows().getByRole("link", { name: /^Continue with/ });

beforeEach(() => posthog.capturePostHog.mockClear());
afterEach(cleanup);

describe("TierChooser — rows (phone)", () => {
  it("lists every tier as a radio, Premium preselected and the only one marked most popular", () => {
    renderChooser();

    const radios = rows().getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map((r) => r.value)).toEqual(["standard", "premium", "superfan"]);
    expect(radios.map((r) => r.checked)).toEqual([false, true, false]);
    expect(rows().getAllByText("Most popular")).toHaveLength(1);
    expect(rows().getByText("Most popular").closest("label")).toBe(
      radios[1].closest("label"),
    );
    expect(cards().getAllByText("Most popular")).toHaveLength(1);
    expect(
      within(cards().getByRole("region", { name: "Premium" })).getByText(
        "Most popular",
      ),
    ).toBeTruthy();
  });

  it("the CTA names Premium and its price, and its link names the tier (#552)", () => {
    // With several plans on sale /checkout refuses a tier-less request, so
    // even the default plan's link carries tier=premium.
    renderChooser();

    expect(rowsCta().textContent).toBe("Continue with Premium · $25/mo");
    expect(rowsCta().getAttribute("href")).toBe(
      "/checkout?show=s&ep=e&resume=128&tier=premium",
    );
  });

  it("a different row changes the CTA's text and link", () => {
    renderChooser();

    fireEvent.click(rows().getByRole("radio", { name: /^Standard/ }));
    expect(rowsCta().textContent).toBe("Continue with Standard · $14.99/mo");
    expect(rowsCta().getAttribute("href")).toBe(
      "/checkout?show=s&ep=e&resume=128&tier=standard",
    );

    fireEvent.click(rows().getByRole("radio", { name: /^Superfan/ }));
    expect(rowsCta().textContent).toBe("Continue with Superfan · $49/mo");
    expect(rowsCta().getAttribute("href")).toBe(
      "/checkout?show=s&ep=e&resume=128&tier=superfan",
    );
  });

  it("initialTier preselects an offered tier and ignores one that is not on sale", () => {
    renderChooser({ initialTier: "superfan" });
    expect(
      (rows().getByRole("radio", { name: /^Superfan/ }) as HTMLInputElement).checked,
    ).toBe(true);
    cleanup();

    renderChooser({ tiers: [PREMIUM, SUPERFAN], initialTier: "standard" });
    expect(
      (rows().getByRole("radio", { name: /^Premium/ }) as HTMLInputElement).checked,
    ).toBe(true);
  });

  it("the radio group is labelled by the 'Choose your plan' kicker", () => {
    renderChooser();

    const group = rows().getByRole("radiogroup");
    const label = document.getElementById(group.getAttribute("aria-labelledby")!);
    expect(label?.textContent).toBe("Choose your plan");
  });
});

describe("TierChooser — cards (desktop)", () => {
  it("each card is a region named by its tier with its own Choose link", () => {
    renderChooser();

    const standard = within(cards().getByRole("region", { name: "Standard" }));
    expect(standard.getByRole("link", { name: "Choose Standard · $14.99/mo" }).getAttribute("href")).toBe(
      "/checkout?show=s&ep=e&resume=128&tier=standard",
    );
    // The price rides in the accessible name, after the visible words.
    expect(standard.getByRole("link", { name: /^Choose Standard/ }).textContent).toBe(
      "Choose Standard",
    );
    const premium = within(cards().getByRole("region", { name: "Premium" }));
    expect(premium.getByRole("link", { name: "Choose Premium · $25/mo" }).getAttribute("href")).toBe(
      "/checkout?show=s&ep=e&resume=128&tier=premium",
    );
    expect(premium.getByText("$25")).toBeTruthy();
    expect(cards().getByRole("heading", { level: 2 }).textContent).toBe(
      "Keep watching The Scarlet Oath",
    );
  });
});

describe("TierChooser — perks", () => {
  it("greetings off: no greeting is promised and no placeholder is drawn", () => {
    const { container } = renderChooser();

    expect(container.textContent).not.toMatch(/greeting/i);
    expect(container.textContent).not.toContain("[");
    const superfan = within(cards().getByRole("region", { name: "Superfan" }));
    expect(superfan.getByText("Everything in Premium")).toBeTruthy();
    expect(superfan.getByText("Directly supports the studio")).toBeTruthy();
    expect(superfan.getByText("For fans who want to back the studio.")).toBeTruthy();
  });

  it("greetings on: the greeting perks are listed", () => {
    renderChooser({ greetings: true });

    expect(cards().getByText("A monthly video greeting from Adrian & Victoria")).toBeTruthy();
    expect(cards().getByText("Request your own greeting")).toBeTruthy();
    expect(cards().getByText("More greetings from Adrian & Victoria")).toBeTruthy();
    expect(rows().getByText("Up to 4K · Monthly greeting")).toBeTruthy();
  });

  // #555 — the point of sale says what the characters are, in both layouts,
  // not only the Terms: fictional, AI-assisted, not real people.
  it("greetings on: both layouts say the characters are fictional and AI-assisted", () => {
    renderChooser({ greetings: true });

    for (const view of [cards(), rows()]) {
      const line = view.getByText(/^Greetings come from Adrian & Victoria/);
      expect(line.textContent).toContain("fictional, AI-assisted characters from our shows");
      expect(line.textContent).toContain("not from real people");
    }
  });

  it("greetings off: no disclosure line", () => {
    const { container } = renderChooser();
    expect(container.textContent).not.toMatch(/AI-assisted/);
  });

  it("two tiers: no reference to a plan that is not on sale", () => {
    const { container } = renderChooser({ tiers: [PREMIUM, SUPERFAN] });

    expect(rows().getAllByRole("radio")).toHaveLength(2);
    expect(cards().getAllByRole("region")).toHaveLength(2);
    expect(container.textContent).not.toContain("Everything in Standard");
    const premium = within(cards().getByRole("region", { name: "Premium" }));
    expect(premium.getByText("Full library")).toBeTruthy();
    expect(premium.getByText("Up to Full HD")).toBeTruthy();
  });
});

describe("TierChooser — analytics", () => {
  it("the paywall rows CTA reports the chosen tier and the rows layout", () => {
    renderChooser();
    fireEvent.click(rows().getByRole("radio", { name: /^Standard/ }));
    fireEvent.click(rowsCta());

    expect(posthog.capturePostHog).toHaveBeenCalledTimes(1);
    expect(posthog.capturePostHog).toHaveBeenCalledWith("signup_cta_clicked", {
      auth: "signed_in",
      show_slug: "s",
      subscription_tier: "standard",
      layout: "rows",
    });
  });

  it("a card reports the cards layout", () => {
    renderChooser();
    fireEvent.click(cards().getByRole("link", { name: "Choose Superfan · $49/mo" }));

    expect(posthog.capturePostHog).toHaveBeenCalledWith("signup_cta_clicked", {
      auth: "signed_in",
      show_slug: "s",
      subscription_tier: "superfan",
      layout: "cards",
    });
  });

  it("on /subscribe nothing is reported (that page has its own measurement)", () => {
    renderChooser({ surface: "subscribe" });
    fireEvent.click(rowsCta());
    fireEvent.click(cards().getByRole("link", { name: "Choose Standard · $14.99/mo" }));

    expect(posthog.capturePostHog).not.toHaveBeenCalled();
  });
});

describe("TierChooser — links and layouts", () => {
  it("no link is ever prefetched (/checkout creates a Stripe session on mount)", () => {
    const { container } = renderChooser();

    const links = Array.from(container.querySelectorAll("a"));
    expect(links.length).toBe(4);
    for (const a of links) expect(prefetchOf(a)).toBe("false");
  });

  it("an explicit layout renders only that subtree", () => {
    renderChooser({ layout: "rows" });
    expect(screen.queryByTestId("tier-cards")).toBeNull();
    expect(screen.getByTestId("tier-rows")).toBeTruthy();
    cleanup();

    renderChooser({ layout: "cards" });
    expect(screen.queryByTestId("tier-rows")).toBeNull();
    expect(screen.getByTestId("tier-cards")).toBeTruthy();
  });

  it("/subscribe draws no sheet chrome: no kicker, no heading, the radio group named in words", () => {
    renderChooser({ surface: "subscribe" });

    expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
    expect(screen.queryByText("Choose your plan")).toBeNull();
    expect(rows().getByRole("radiogroup").getAttribute("aria-label")).toBe(
      "Choose your plan",
    );
  });
});

describe("readTierLayout", () => {
  function rootWithCards(rects: number) {
    const root = document.createElement("div");
    const node = document.createElement("div");
    node.setAttribute(TIER_LAYOUT_ATTR, "cards");
    node.getClientRects = () =>
      ({ length: rects }) as unknown as DOMRectList;
    root.appendChild(node);
    return root;
  }

  it("cards when the cards subtree is displayed (it has client rects)", () => {
    expect(readTierLayout(rootWithCards(1))).toBe("cards");
  });

  it("rows when the cards subtree is display:none, absent, or there is no root", () => {
    expect(readTierLayout(rootWithCards(0))).toBe("rows");
    expect(readTierLayout(document.createElement("div"))).toBe("rows");
    expect(readTierLayout(null)).toBe("rows");
  });
});
