import type { Decorator, Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, userEvent, within } from "storybook/test";

import { TONE_GRADIENT, WALL_SCRIM } from "@/lib/design";
import type { OfferedTier } from "@/lib/subscription-tiers";

import { readTierLayout, TierChooser } from "./tier-chooser";

// The plan chooser as it ships (#537): phone rows (the owner's option A) and
// desktop cards (option B), switched by a container query on the chooser's
// own box. The five variants were judged on the design canvas; these stories
// pin the shipped component's states. No golden(): the plays assert the
// layout through computed `display` and bounding rects instead.
//
// Each story mounts the chooser in a fixed-size frame with the classes of the
// multi-plan Paywall root and its backdrop, so the sizes the container query
// sees are the sizes the wall would give it.

const STANDARD: OfferedTier = { key: "standard", priceCents: 1499, currency: "USD", isDefault: false };
const PREMIUM: OfferedTier = { key: "premium", priceCents: 2500, currency: "USD", isDefault: true };
const SUPERFAN: OfferedTier = { key: "superfan", priceCents: 4900, currency: "USD", isDefault: false };

type Frame = { w: number; h: number };

const withFrame: Decorator = (Story, ctx) => {
  const frame = (ctx.parameters.frame as Frame | undefined) ?? { w: 390, h: 844 };
  return (
    <div
      data-testid="frame"
      className="relative h-full w-full overflow-hidden bg-espresso"
      style={{ width: frame.w, height: frame.h }}
    >
      <div
        className="absolute inset-0"
        aria-hidden
        style={{ backgroundImage: TONE_GRADIENT.a }}
      />
      <div className="duotone-strong pointer-events-none absolute inset-0" aria-hidden />
      <div
        className="pointer-events-none absolute inset-0"
        aria-hidden
        style={{ backgroundImage: WALL_SCRIM }}
      />
      <div className="glow-floor pointer-events-none absolute inset-0" aria-hidden />
      <Story />
    </div>
  );
};

const meta = {
  title: "Site/Tier chooser",
  component: TierChooser,
  args: {
    tiers: [STANDARD, PREMIUM, SUPERFAN],
    greetings: false,
    surface: "paywall",
    layout: "auto",
    checkout: { show: "the-scarlet-oath", ep: "ep-8", resume: 128 },
    showTitle: "The Scarlet Oath",
    episodeLabel: "Ep. 8",
    showSlug: "the-scarlet-oath",
  },
  decorators: [withFrame],
  parameters: {
    layout: "fullscreen",
    nextjs: { appDirectory: true },
  },
} satisfies Meta<typeof TierChooser>;

export default meta;
type Story = StoryObj<typeof meta>;

const frameOf = (el: HTMLElement) => within(el).getByTestId("frame");
const display = (el: Element) => getComputedStyle(el).display;
const rowsCta = (el: HTMLElement) =>
  within(within(el).getByTestId("tier-rows")).getByRole("link", {
    name: /^Continue with/,
  });

/** a lies inside b (1px of rounding allowed). */
function inside(a: DOMRect, b: DOMRect) {
  return (
    a.top >= b.top - 1 &&
    a.bottom <= b.bottom + 1 &&
    a.left >= b.left - 1 &&
    a.right <= b.right + 1
  );
}

// 390×844 portrait phone: rows, Premium preselected, one CTA naming it.
export const PaywallPhoneRows: Story = {
  parameters: { frame: { w: 390, h: 844 } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(display(canvas.getByTestId("tier-rows"))).not.toBe("none");
    await expect(display(canvas.getByTestId("tier-cards"))).toBe("none");
    const premium = canvas.getByRole("radio", { name: /^Premium/ });
    await expect(premium).toBeChecked();
    await expect(rowsCta(canvasElement)).toHaveTextContent(
      "Continue with Premium · $25/mo",
    );
    await expect(readTierLayout(frameOf(canvasElement))).toBe("rows");
    // The CTA is inside the frame — the footer never scrolls away.
    await expect(
      inside(
        rowsCta(canvasElement).getBoundingClientRect(),
        frameOf(canvasElement).getBoundingClientRect(),
      ),
    ).toBe(true);
  },
};

// A tap on another row moves the CTA's text and link with it.
export const PaywallSelectStandard: Story = {
  parameters: { frame: { w: 390, h: 844 } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(
      within(canvas.getByTestId("tier-rows")).getByText("Standard"),
    );
    await expect(canvas.getByRole("radio", { name: /^Standard/ })).toBeChecked();
    const cta = rowsCta(canvasElement);
    await expect(cta).toHaveTextContent("Continue with Standard · $14.99/mo");
    await expect(cta.getAttribute("href")).toBe(
      "/checkout?show=the-scarlet-oath&ep=ep-8&resume=128&tier=standard",
    );
  },
};

// Native radio-group keys: the arrow moves the choice.
export const PaywallKeyboard: Story = {
  parameters: { frame: { w: 390, h: 844 } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const premium = canvas.getByRole("radio", { name: /^Premium/ });
    premium.focus();
    await userEvent.keyboard("{ArrowDown}");
    await expect(canvas.getByRole("radio", { name: /^Superfan/ })).toBeChecked();
    await expect(rowsCta(canvasElement)).toHaveTextContent(
      "Continue with Superfan · $49/mo",
    );
  },
};

// 844×390 landscape phone: wide enough for cards, not tall enough — rows,
// compacted so all three rows and the CTA are in view without scrolling.
export const PaywallLandscapePhone: Story = {
  parameters: { frame: { w: 844, h: 390 } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(display(canvas.getByTestId("tier-cards"))).toBe("none");
    const region = canvas.getByTestId("tier-rows-scroll").getBoundingClientRect();
    const labels = canvas
      .getAllByRole("radio")
      .map((r) => r.closest("label")!.getBoundingClientRect());
    await expect(labels).toHaveLength(3);
    for (const rect of labels) await expect(inside(rect, region)).toBe(true);
    await expect(
      inside(
        rowsCta(canvasElement).getBoundingClientRect(),
        frameOf(canvasElement).getBoundingClientRect(),
      ),
    ).toBe(true);
  },
};

// 390×560 with the greeting perks: the rows scroll, the CTA stays put, and
// the visually hidden radio sits on its own row (the label is its
// containing block) — focus never lands somewhere off the visible row.
export const PaywallShortWithGreetings: Story = {
  args: { greetings: true },
  parameters: { frame: { w: 390, h: 560 } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const scroll = canvas.getByTestId("tier-rows-scroll");
    scroll.scrollTop = scroll.scrollHeight;
    const superfan = canvas.getByRole("radio", { name: /^Superfan/ });
    superfan.focus();
    const radio = superfan.getBoundingClientRect();
    const row = superfan.closest("label")!.getBoundingClientRect();
    // sr-only is a 1px box pulled out by a -1px margin, so it touches the
    // row's corner rather than sitting strictly inside it.
    await expect(
      radio.left <= row.right &&
        radio.right >= row.left &&
        radio.top <= row.bottom &&
        radio.bottom >= row.top,
    ).toBe(true);
    // …and that row is the one on screen inside the scrolled region.
    await expect(inside(row, scroll.getBoundingClientRect())).toBe(true);
    await expect(canvas.getByText("More greetings · Supports the studio")).toBeTruthy();
    await expect(
      rowsCta(canvasElement).getBoundingClientRect().bottom,
    ).toBeLessThanOrEqual(frameOf(canvasElement).getBoundingClientRect().bottom + 1);
  },
};

// 1366×650 laptop: cards. Only the default plan's button is the gold CTA.
export const PaywallLaptopCards: Story = {
  parameters: { frame: { w: 1366, h: 650 } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(display(canvas.getByTestId("tier-rows"))).toBe("none");
    await expect(display(canvas.getByTestId("tier-cards"))).not.toBe("none");
    await expect(canvas.getAllByRole("region")).toHaveLength(3);
    for (const name of ["Standard", "Premium", "Superfan"]) {
      const link = within(canvas.getByRole("region", { name })).getByRole("link", {
        name: new RegExp(`^Choose ${name} · \\$[\\d.]+/mo$`),
      });
      const bg = getComputedStyle(link).backgroundImage;
      if (name === "Premium") await expect(bg).toContain("linear-gradient");
      else await expect(bg).toBe("none");
    }
    await expect(readTierLayout(frameOf(canvasElement))).toBe("cards");
  },
};

// The wall's breakpoint (TIER_PAYWALL_CARDS_MIN_HEIGHT_PX): cards only where
// every card's button is in view without scrolling, with or without the
// greeting perks — 834 wide is the narrowest, so the tallest, case. Just
// above it: cards, all three Choose links inside the frame and the panel.
// Just below: rows, the pinned CTA inside the frame.
async function expectCardsWithButtonsInView(canvasElement: HTMLElement) {
  // Measure with the real faces: Anton is wider than its fallback, and the
  // heading wrapping to a second line is what makes 834 the tallest case.
  await document.fonts.ready;
  const canvas = within(canvasElement);
  await expect(display(canvas.getByTestId("tier-rows"))).toBe("none");
  await expect(display(canvas.getByTestId("tier-cards"))).not.toBe("none");
  await expect(readTierLayout(frameOf(canvasElement))).toBe("cards");
  const frame = frameOf(canvasElement).getBoundingClientRect();
  const panel = canvas
    .getByTestId("tier-cards")
    .firstElementChild!.getBoundingClientRect();
  const links = within(canvas.getByTestId("tier-cards")).getAllByRole("link", {
    name: /^Choose /,
  });
  await expect(links).toHaveLength(3);
  for (const link of links) {
    const rect = link.getBoundingClientRect();
    await expect(inside(rect, frame)).toBe(true);
    await expect(inside(rect, panel)).toBe(true);
  }
  // …and the whole panel fits: its last line ("All plans include…") is in
  // view, not half-cut or scrolled below the fold (a short box compacts the
  // panel instead — the 834×640…680 greetings boxes used to clip it).
  const footer = within(canvas.getByTestId("tier-cards")).getByText(
    /^All plans include/,
  );
  await expect(inside(footer.getBoundingClientRect(), panel)).toBe(true);
  await expect(inside(footer.getBoundingClientRect(), frame)).toBe(true);
  // The panel has nothing below the fold at all, padding included.
  const scroller = canvas.getByTestId("tier-cards").firstElementChild!;
  await expect(scroller.scrollHeight - scroller.clientHeight).toBeLessThanOrEqual(1);
}

async function expectRowsWithCtaInView(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  await expect(display(canvas.getByTestId("tier-cards"))).toBe("none");
  await expect(display(canvas.getByTestId("tier-rows"))).not.toBe("none");
  await expect(readTierLayout(frameOf(canvasElement))).toBe("rows");
  await expect(
    inside(
      rowsCta(canvasElement).getBoundingClientRect(),
      frameOf(canvasElement).getBoundingClientRect(),
    ),
  ).toBe(true);
}

export const PaywallBreakpointCards: Story = {
  parameters: { frame: { w: 834, h: 640 } },
  play: async ({ canvasElement }) => expectCardsWithButtonsInView(canvasElement),
};

export const PaywallBreakpointRows: Story = {
  parameters: { frame: { w: 834, h: 639 } },
  play: async ({ canvasElement }) => expectRowsWithCtaInView(canvasElement),
};

export const PaywallBreakpointCardsGreetings: Story = {
  args: { greetings: true },
  parameters: { frame: { w: 834, h: 640 } },
  play: async ({ canvasElement }) => expectCardsWithButtonsInView(canvasElement),
};

export const PaywallBreakpointRowsGreetings: Story = {
  args: { greetings: true },
  parameters: { frame: { w: 834, h: 639 } },
  play: async ({ canvasElement }) => expectRowsWithCtaInView(canvasElement),
};

// Just above the breakpoint with the greeting perks — the tallest panel —
// the panel compacts so its footer line stays in view, not only the buttons.
export const PaywallBreakpointCardsGreetings680: Story = {
  args: { greetings: true },
  parameters: { frame: { w: 834, h: 680 } },
  play: async ({ canvasElement }) => expectCardsWithButtonsInView(canvasElement),
};

// A longer show name wraps the full-size heading to two lines at 834 wide,
// and the full-size panel then needs ~758px of box — a 750px box is still
// compacted (the compaction runs to 799px), so it all fits.
export const PaywallLongTitleGreetings750: Story = {
  args: { greetings: true, showTitle: "The Scarlet Oath: The Second Vow" },
  parameters: { frame: { w: 834, h: 750 } },
  play: async ({ canvasElement }) => expectCardsWithButtonsInView(canvasElement),
};

export const PaywallBreakpointCardsGreetings900: Story = {
  args: { greetings: true },
  parameters: { frame: { w: 900, h: 640 } },
  play: async ({ canvasElement }) => expectCardsWithButtonsInView(canvasElement),
};

// The box the reviewer saw fail: 834×520 used to get cards with every
// button below the fold. Rows now.
export const PaywallShortTablet: Story = {
  parameters: { frame: { w: 834, h: 520 } },
  play: async ({ canvasElement }) => expectRowsWithCtaInView(canvasElement),
};

// A 1366×768 laptop's player box keeps cards, greetings on too.
export const PaywallLaptopCardsGreetings: Story = {
  args: { greetings: true },
  parameters: { frame: { w: 1366, h: 650 } },
  play: async ({ canvasElement }) => expectCardsWithButtonsInView(canvasElement),
};

// 834×1112 tablet portrait: exactly the tablet breakpoint — cards.
export const PaywallTabletPortrait: Story = {
  parameters: { frame: { w: 834, h: 1112 } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(display(canvas.getByTestId("tier-cards"))).not.toBe("none");
    await expect(display(canvas.getByTestId("tier-rows"))).toBe("none");
    await expect(readTierLayout(frameOf(canvasElement))).toBe("cards");
  },
};

// Two plans on sale: two cards, and Premium spells out what Standard would
// have been instead of pointing at a plan the viewer cannot see.
export const PaywallTwoTiers: Story = {
  args: { tiers: [PREMIUM, SUPERFAN] },
  parameters: { frame: { w: 1280, h: 720 } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const cards = within(canvas.getByTestId("tier-cards"));
    await expect(cards.getAllByRole("region")).toHaveLength(2);
    await expect(cards.queryByText("Everything in Standard")).toBeNull();
    await expect(cards.getByText("Up to Full HD")).toBeTruthy();
  },
};

// The greeting perks, once TIER_GREETINGS_ENABLED=1.
export const PaywallGreetingsOn: Story = {
  args: { greetings: true },
  parameters: { frame: { w: 1280, h: 720 } },
  play: async ({ canvasElement }) => {
    const cards = within(within(canvasElement).getByTestId("tier-cards"));
    await expect(
      cards.getByText("A monthly video greeting from Adrian & Victoria"),
    ).toBeTruthy();
    await expect(cards.getByText("Request your own greeting")).toBeTruthy();
    await expect(cards.getByText("More greetings from Adrian & Victoria")).toBeTruthy();
  },
};

// /subscribe on a phone: the body only — no sheet, no kicker, no heading.
export const SubscribeRows: Story = {
  args: { surface: "subscribe", showTitle: undefined, episodeLabel: undefined },
  parameters: { frame: { w: 390, h: 760 } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(display(canvas.getByTestId("tier-rows"))).not.toBe("none");
    await expect(display(canvas.getByTestId("tier-cards"))).toBe("none");
    await expect(canvas.queryByRole("heading", { level: 2 })).toBeNull();
    await expect(canvas.queryByTestId("tier-rows-scroll")).toBeNull();
    await expect(canvas.getByRole("radiogroup")).toHaveAccessibleName(
      "Choose your plan",
    );
  },
};

// /subscribe on a desktop: cards, width alone decides (the page scrolls).
export const SubscribeCards: Story = {
  args: { surface: "subscribe", showTitle: undefined, episodeLabel: undefined },
  parameters: { frame: { w: 1280, h: 760 } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(display(canvas.getByTestId("tier-cards"))).not.toBe("none");
    await expect(display(canvas.getByTestId("tier-rows"))).toBe("none");
    await expect(canvas.getAllByRole("region")).toHaveLength(3);
  },
};
