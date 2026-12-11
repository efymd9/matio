"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { Icon } from "@/components/site/icon";
import { useT } from "@/lib/i18n/client";
import { tiersEn } from "@/lib/i18n/tiers-dictionaries";
import { GREETINGS_DISCLOSURE } from "@/lib/tier-greetings";
import { capturePostHog } from "@/lib/posthog-events";
import type { OfferedTier, SubscriptionTier } from "@/lib/subscription-tiers";
import {
  buildCheckoutHref,
  defaultOfferedTier,
  formatTierPrice,
  tierPerks,
  tierSummary,
} from "@/lib/tier-offer";

// The plan chooser (#537): what the in-player paywall and /subscribe show
// when more than one membership tier is on sale. Two layouts of the same
// offer — rows with one CTA (phone, the owner's option A) and three cards
// with a button each (desktop, option B) — and in `auto` both are rendered,
// one of them `display:none` by a CONTAINER query, so the hidden one leaves
// the accessibility tree and the tab order. No resize hook: the wall's own
// box decides (on the wall the container is the whole player area, which is
// also why a landscape phone gets rows — it is not tall enough for cards).
//
// Rows: the radio group is React state (the CTA's text and href follow it);
// the visuals follow the native radio through `peer-*`, never `:has()`
// (iOS Safari < 15.4 ignores it). Arrow keys move the choice natively.
//
// Every link is a /checkout link with the chosen tier (buildCheckoutHref —
// with several tiers on sale every link names its tier, Premium's too, since
// /checkout without one goes back to the chooser, #552), and
// never prefetched: /checkout creates a Stripe session on mount, and intent
// must be a click.

export type TierLayout = "rows" | "cards";

/** On each layout's subtree; `readTierLayout` asks which one is visible. */
export const TIER_LAYOUT_ATTR = "data-tier-layout";

/**
 * Which layout the viewer is actually looking at: the cards subtree has
 * client rects only while it is displayed. Read from the DOM because the
 * switch is CSS (a container query) — what the analytics events report is
 * what was on screen, not what a prop asked for.
 */
export function readTierLayout(root: Element | null): TierLayout {
  const cards = root?.querySelector(`[${TIER_LAYOUT_ATTR}="cards"]`);
  return cards && cards.getClientRects().length > 0 ? "cards" : "rows";
}

/** The gold primary CTA — shared with the paywall's own single-plan button. */
export const TIER_PRIMARY_CTA =
  "inline-flex h-[52px] items-center justify-center rounded-full bg-gold-cta px-7 text-sm font-extrabold text-gold-deep shadow-cta transition-[transform,filter,box-shadow] duration-150 ease-out hover:brightness-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70 focus-visible:ring-offset-2 focus-visible:ring-offset-espresso-2 active:scale-[0.98]";

const SECONDARY_CTA =
  "inline-flex h-[52px] items-center justify-center rounded-full border border-cream/28 px-7 text-sm font-bold text-cream transition-colors hover:bg-cream/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70 focus-visible:ring-offset-2 focus-visible:ring-offset-espresso-2";

const KICKER =
  "inline-flex rounded-full bg-burgundy px-3.5 py-1.5 text-[10px] font-extrabold uppercase tracking-[0.2em] text-cream";

export type TierChooserProps = {
  /** At least two, in display order. */
  tiers: OfferedTier[];
  greetings: boolean;
  /** `paywall`: the wall's sheet / panel, headers and analytics. `subscribe`: the body only. */
  surface: "paywall" | "subscribe";
  layout?: "rows" | "cards" | "auto";
  /** Preselected row; the default tier when omitted. */
  initialTier?: SubscriptionTier;
  checkout: { show?: string | null; ep?: string | null; resume?: number | null };
  showTitle?: string;
  episodeLabel?: string;
  /** Paywall analytics only. */
  showSlug?: string;
};

export function TierChooser({
  tiers,
  greetings,
  surface,
  layout = "auto",
  initialTier,
  checkout,
  showTitle,
  episodeLabel,
  showSlug,
}: TierChooserProps) {
  const t = useT();
  const offered = tiers.map((x) => x.key);
  const fallback = defaultOfferedTier(tiers)?.key;
  const [selected, setSelected] = useState<SubscriptionTier | undefined>(
    initialTier && offered.includes(initialTier) ? initialTier : fallback,
  );

  const onChoose = (tier: SubscriptionTier, shown: TierLayout) => {
    if (surface !== "paywall") return;
    capturePostHog("signup_cta_clicked", {
      auth: "signed_in",
      show_slug: showSlug,
      subscription_tier: tier,
      layout: shown,
    });
  };

  const view: ViewProps = {
    tiers,
    offered,
    greetings,
    surface,
    checkout,
    title: showTitle ?? t.paywall.yourStory,
    episodeLabel,
    fallbackTier: fallback,
    onChoose,
  };

  const paywall = surface === "paywall";
  // Literal class strings (Tailwind only sees what is written out). The
  // wall's breakpoint has a height clause: the cards' panel does not scroll
  // in practice, so cards show only where all three "Choose" buttons fit
  // in the box — a landscape phone or a short tablet gets rows, whose CTA
  // is pinned. Measured in Chromium, three plans: the tallest need is 620px
  // at the narrowest width (834) with the greeting perks on (563 off; from
  // 1024 wide 572 on / 524 off), so 640 leaves 20px for text wrapping a
  // line differently — and a 1366×768 laptop's ~650px box still gets cards.
  // /subscribe scrolls, so width alone.
  const rowsAuto = paywall
    ? "[@container(min-width:834px)_and_(min-height:640px)]:hidden"
    : "[@container(min-width:834px)]:hidden";
  const cardsAuto = paywall
    ? "hidden [@container(min-width:834px)_and_(min-height:640px)]:flex"
    : "hidden [@container(min-width:834px)]:flex";

  const rows =
    layout === "cards" ? null : (
      <Rows
        {...view}
        selected={selected}
        onSelect={setSelected}
        visibility={layout === "auto" ? rowsAuto : ""}
      />
    );
  const cards =
    layout === "rows" ? null : (
      <Cards {...view} visibility={layout === "auto" ? cardsAuto : "flex"} />
    );

  return (
    <div
      className={
        paywall ? "absolute inset-0 @container-size" : "@container w-full"
      }
    >
      {rows}
      {cards}
    </div>
  );
}

// Where the chooser lists a greeting it also says who sends it (#555): the
// characters are fictional and AI-assisted, at the point of sale — not only
// in the Terms. Only Premium and Superfan carry greetings.
function GreetingsDisclosure({
  greetings,
  offered,
  className,
}: {
  greetings: boolean;
  offered: SubscriptionTier[];
  className: string;
}) {
  if (!greetings || !offered.some((t) => t !== "standard")) return null;
  return <p className={className}>{GREETINGS_DISCLOSURE}</p>;
}

type ViewProps = {
  tiers: OfferedTier[];
  offered: SubscriptionTier[];
  greetings: boolean;
  surface: "paywall" | "subscribe";
  checkout: TierChooserProps["checkout"];
  title: string;
  episodeLabel?: string;
  fallbackTier?: SubscriptionTier;
  onChoose: (tier: SubscriptionTier, shown: TierLayout) => void;
};

function Rows({
  tiers,
  offered,
  greetings,
  surface,
  checkout,
  title,
  episodeLabel,
  selected,
  onSelect,
  onChoose,
  visibility,
}: ViewProps & {
  selected?: SubscriptionTier;
  onSelect: (tier: SubscriptionTier) => void;
  visibility: string;
}) {
  const id = useId();
  const kickerId = `${id}-kicker`;
  const name = `${id}-tier`;
  const current = tiers.find((x) => x.key === selected) ?? tiers[0];
  const paywall = surface === "paywall";
  const multiTier = tiers.length > 1;

  const group = (
    <div
      role="radiogroup"
      {...(paywall
        ? { "aria-labelledby": kickerId }
        : { "aria-label": tiersEn.chooser.kicker })}
      className="flex flex-col gap-2.5"
    >
      {tiers.map((tier) => {
        const checked = tier.key === current?.key;
        const summary = tierSummary(tier.key, { greetings, offered })
          .map((p) => tiersEn.perkShort[p])
          .join(" · ");
        return (
          <label key={tier.key} className="relative block cursor-pointer">
            <input
              type="radio"
              name={name}
              value={tier.key}
              checked={checked}
              onChange={() => onSelect(tier.key)}
              className="peer sr-only"
            />
            <span className="flex min-h-16 items-center gap-3.5 rounded-[14px] border border-cream/16 bg-cream/3 px-4 py-3.5 text-left [@container(max-height:480px)]:min-h-14 [@container(max-height:480px)]:py-2.5 transition-colors peer-checked:border-gold peer-checked:bg-gold/10 peer-focus-visible:ring-2 peer-focus-visible:ring-gold/70 peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-espresso-2">
              <span
                aria-hidden
                className={`flex size-5 shrink-0 items-center justify-center rounded-full border-[1.5px] ${checked ? "border-gold" : "border-cream/28"}`}
              >
                {checked ? (
                  <span className="size-2.5 rounded-full bg-gold" />
                ) : null}
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-[15px] font-bold leading-[1.3] text-cream">
                    {tiersEn.names[tier.key]}
                  </span>
                  {tier.isDefault ? (
                    <span className="rounded-full bg-gold/16 px-2 py-[3px] text-[11px] font-bold uppercase leading-[1.2] tracking-[0.08em] text-gold">
                      {tiersEn.chooser.mostPopular}
                    </span>
                  ) : null}
                </span>
                <span className="text-[13px] leading-[1.35] text-cream/72">
                  {summary}
                </span>
              </span>
              <span className="shrink-0 text-[17px] font-extrabold leading-[1.2] text-cream">
                {formatTierPrice(tier.priceCents)}
                <span className="text-xs font-semibold text-cream/72">
                  {tiersEn.chooser.perMonthShort}
                </span>
              </span>
            </span>
          </label>
        );
      })}
    </div>
  );

  const cta = current ? (
    <Link
      href={buildCheckoutHref({ ...checkout, tier: current.key, multiTier })}
      prefetch={false}
      onClick={() => onChoose(current.key, "rows")}
      className={`${TIER_PRIMARY_CTA} w-full`}
    >
      {tiersEn.chooser.continueWith(
        tiersEn.names[current.key],
        formatTierPrice(current.priceCents),
      )}
    </Link>
  ) : null;

  const finePrint = (
    <>
      <p className="mt-3 flex items-center justify-center gap-1.5 text-xs text-cream/62">
        <Icon name="lock" size={12} />
        {tiersEn.chooser.chargedToday}
      </p>
      <GreetingsDisclosure
        greetings={greetings}
        offered={offered}
        className="mt-1.5 text-center text-xs text-cream/62"
      />
    </>
  );

  if (!paywall) {
    return (
      <div
        data-testid="tier-rows"
        {...{ [TIER_LAYOUT_ATTR]: "rows" }}
        className={`w-full ${visibility}`}
      >
        <p className="mb-4 text-sm leading-[1.45] text-cream/72">
          {tiersEn.chooser.allPlansInclude}
        </p>
        {group}
        <div className="mt-5">
          {cta}
          {finePrint}
        </div>
      </div>
    );
  }

  return (
    // The sheet: a scrolling top (header + rows) over a footer that never
    // scrolls, so the CTA cannot be pushed out of a short screen.
    <div
      data-testid="tier-rows"
      {...{ [TIER_LAYOUT_ATTR]: "rows" }}
      className={`absolute inset-x-0 bottom-0 z-10 flex max-h-full flex-col border-t border-rust/30 bg-espresso-2/95 backdrop-blur-2xl ${visibility}`}
    >
      <div
        data-testid="tier-rows-scroll"
        className="min-h-0 overflow-y-auto overscroll-contain pt-3 pl-[max(env(safe-area-inset-left),1.25rem)] pr-[max(env(safe-area-inset-right),1.25rem)]"
      >
        {/* A short box (a landscape phone) keeps the show's name and all
            the rows in view: the handle, the kicker (still the group's
            label — aria-labelledby reads hidden text) and the footnote go,
            the heading shrinks, the rows tighten. */}
        <div className="mx-auto flex max-w-xl flex-col gap-3 [@container(max-height:480px)]:gap-2">
          <div
            className="mx-auto mb-1 h-1 w-9 rounded-full bg-cream/20 [@container(max-height:480px)]:hidden"
            aria-hidden
          />
          <span
            id={kickerId}
            className={`${KICKER} self-start [@container(max-height:480px)]:hidden`}
          >
            {tiersEn.chooser.kicker}
          </span>
          <h2 className="font-display text-[30px] uppercase leading-[1.05] tracking-[0.02em] text-cream [@container(max-height:480px)]:text-[22px]">
            {title}
            {episodeLabel ? (
              <span className="text-cream/62"> · {episodeLabel}</span>
            ) : null}
          </h2>
          <p className="text-sm leading-[1.45] text-cream/72 [@container(max-height:480px)]:hidden">
            {tiersEn.chooser.allPlansInclude}
          </p>
          <div className="pt-2 [@container(max-height:480px)]:pt-0">
            {group}
          </div>
        </div>
      </div>
      <div className="shrink-0 pt-4 [@container(max-height:480px)]:pt-3 pl-[max(env(safe-area-inset-left),1.25rem)] pr-[max(env(safe-area-inset-right),1.25rem)] pb-[max(env(safe-area-inset-bottom),1.25rem)]">
        <div className="mx-auto max-w-xl">
          {cta}
          {finePrint}
        </div>
      </div>
    </div>
  );
}

function Cards({
  tiers,
  offered,
  greetings,
  surface,
  checkout,
  title,
  fallbackTier,
  onChoose,
  visibility,
}: ViewProps & { visibility: string }) {
  const id = useId();
  const kickerId = `${id}-kicker`;
  const paywall = surface === "paywall";
  const multiTier = tiers.length > 1;
  // A wall box under 800px tall (cards start at 640) compacts the panel so
  // ALL of it fits, the footer line included, not only the buttons. Measured
  // in Chromium, three plans, greeting perks on, 834 wide (the tallest
  // case): the full-size panel needs ~718px of box, ~758px when a longer
  // show name wraps the 40px heading to two lines; compacted, a 640px box
  // fits everything with the panel's own padding to spare — with the
  // greetings disclosure line too (#555), on the compact py-4. Wall-only —
  // /subscribe scrolls, and its container has no height.
  const short = (classes: string) => (paywall ? classes : "");

  const row = (
    <div className="flex items-stretch gap-5 pt-1.5">
      {tiers.map((tier) => {
        const highlighted = tier.key === fallbackTier;
        const nameId = `${id}-${tier.key}`;
        const perks = tierPerks(tier.key, { greetings, offered });
        return (
          <section
            key={tier.key}
            aria-labelledby={nameId}
            className={`relative flex min-w-0 flex-1 flex-col gap-[18px] rounded-[14px] p-6 ${short("[@container(max-height:799px)]:gap-3 [@container(max-height:799px)]:pb-5")} ${
              highlighted
                ? "border-[1.5px] border-gold bg-gold/10 pt-8.5"
                : "mt-3 border border-cream/16 bg-cream/3"
            }`}
          >
            {tier.isDefault ? (
              <span className="absolute -top-3 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full border border-gold bg-gold-deep px-3.5 py-1.5 text-[11px] font-extrabold uppercase tracking-[0.14em] text-gold-hi">
                {tiersEn.chooser.mostPopular}
              </span>
            ) : null}
            <h3
              id={nameId}
              className="font-display text-[22px] uppercase tracking-[0.04em] text-cream"
            >
              {tiersEn.names[tier.key]}
            </h3>
            <p className="text-[40px] font-extrabold leading-none tracking-[-0.02em] text-cream">
              {formatTierPrice(tier.priceCents)}
              <span className="text-sm font-medium tracking-normal text-cream/72">
                {tiersEn.chooser.perMonthLong}
              </span>
            </p>
            {tier.key === "superfan" ? (
              <p className="text-[13px] text-cream/72">
                {tiersEn.superfanTagline}
              </p>
            ) : null}
            <ul
              className={`flex flex-1 flex-col gap-2 text-sm text-cream/72 ${short("[@container(max-height:799px)]:gap-1.5")}`}
            >
              {perks.map((perk) => (
                <li
                  key={perk}
                  className={`flex items-start gap-2 ${perk === "upTo4k" ? "font-semibold text-cream" : ""}`}
                >
                  <Icon
                    name="check"
                    size={16}
                    className="mt-0.5 shrink-0 text-gold"
                  />
                  {tiersEn.perk[perk]}
                </li>
              ))}
            </ul>
            <Link
              href={buildCheckoutHref({ ...checkout, tier: tier.key, multiTier })}
              prefetch={false}
              onClick={() => onChoose(tier.key, "cards")}
              // The visible text names the plan; the accessible name adds
              // its price after it (label-in-name: the visible words first).
              aria-label={`${tiersEn.chooser.choose(tiersEn.names[tier.key])} · ${formatTierPrice(tier.priceCents)}${tiersEn.chooser.perMonthShort}`}
              className={highlighted ? TIER_PRIMARY_CTA : SECONDARY_CTA}
            >
              {tiersEn.chooser.choose(tiersEn.names[tier.key])}
            </Link>
          </section>
        );
      })}
    </div>
  );

  const footer = (
    <div className="flex flex-col gap-0.5">
      <p className="text-center text-[13px] text-cream/62">
        {tiersEn.chooser.allPlansInclude}
      </p>
      <GreetingsDisclosure
        greetings={greetings}
        offered={offered}
        className="text-center text-xs text-cream/62"
      />
    </div>
  );

  if (!paywall) {
    return (
      <div
        data-testid="tier-cards"
        {...{ [TIER_LAYOUT_ATTR]: "cards" }}
        className={`w-full flex-col gap-6 ${visibility}`}
      >
        {row}
        {footer}
      </div>
    );
  }

  return (
    <div
      data-testid="tier-cards"
      {...{ [TIER_LAYOUT_ATTR]: "cards" }}
      className={`absolute inset-0 z-10 items-center justify-center p-6 [@container(max-height:799px)]:py-4 ${visibility}`}
    >
      <div className="flex max-h-full w-full max-w-[62.5rem] flex-col gap-6 overflow-y-auto overscroll-contain rounded-2xl border border-rust/30 bg-espresso-2/95 px-10 py-7 [@container(max-height:799px)]:gap-4 [@container(max-height:799px)]:py-4">
        <header className="flex flex-col items-center gap-3 text-center [@container(max-height:799px)]:gap-2">
          <span id={kickerId} className={KICKER}>
            {tiersEn.chooser.kicker}
          </span>
          <h2 className="font-display text-[40px] uppercase leading-[1.05] tracking-[0.02em] text-cream [@container(max-height:799px)]:text-[32px]">
            {tiersEn.chooser.keepWatching(title)}
          </h2>
          <p className="text-[15px] font-medium text-cream/72">
            {tiersEn.chooser.chargedTodaySentence}
          </p>
        </header>
        {row}
        {footer}
      </div>
    </div>
  );
}
