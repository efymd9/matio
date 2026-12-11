import { readFileSync } from "node:fs";
import { join } from "node:path";
import { prerender } from "react-dom/static";
import { beforeEach, describe, expect, it, vi } from "vitest";

// #310 — /terms, /privacy and /cookies as the app opens them (`?embed=app`,
// which proxy.ts turns into the x-matio-embed request header). The embed
// variant is a second URL of the same document: out of the index, canonical
// on the normal page. Its only ways out are the links to the other two
// documents, and those stay inside the embed — never «home», which is the
// full site. The normal pages stay exactly as they were. Since #445 every
// one of them is English, with no Spanish twin to link or annotate.
//
// Real getDict and real LegalLink: only the request is faked.

const h = vi.hoisted(() => ({ headers: new Map<string, string>() }));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => ({ get: (k: string) => h.headers.get(k) ?? null }),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next/link", async () => await import("@/tools/test/next-link-probe"));
vi.mock("@/lib/free-mode", () => ({ paymentsEnabled: () => true }));

import CookiesPage, { generateMetadata as cookiesMetadata } from "./cookies/page";
import PrivacyPage, { generateMetadata as privacyMetadata } from "./privacy/page";
import TermsPage, { generateMetadata as termsMetadata } from "./terms/page";
import { tiersEn } from "@/lib/i18n/tiers-dictionaries";
import { SUBSCRIPTION_TIERS, TIER_SPECS } from "@/lib/subscription-tiers";
import { GREETINGS } from "@/lib/tier-greetings";
import { type TierPerk, formatTierPrice, tierPerks, tierSummary } from "@/lib/tier-offer";
import { TOS_VERSION } from "@/lib/wallet-checkout";

const PAGES = [
  { path: "/terms", Page: TermsPage, metadata: termsMetadata, others: ["/privacy", "/cookies"] },
  { path: "/privacy", Page: PrivacyPage, metadata: privacyMetadata, others: ["/terms", "/cookies"] },
  { path: "/cookies", Page: CookiesPage, metadata: cookiesMetadata, others: ["/privacy", "/terms"] },
] as const;

function request(opts: { embed?: boolean }) {
  h.headers = new Map();
  if (opts.embed) h.headers.set("x-matio-embed", "app");
}

async function render(Page: () => Promise<React.JSX.Element>): Promise<string> {
  const { prelude } = await prerender(await Page());
  return new Response(prelude).text();
}

function hrefs(html: string): string[] {
  return [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1].replaceAll("&amp;", "&"));
}

beforeEach(() => request({}));

describe.each(PAGES)("$path", ({ path, Page, metadata, others }) => {
  it("normal page: indexed, links home and to the bare documents", async () => {
    request({});

    const meta = await metadata();
    expect(meta.robots).toEqual({ index: true, follow: true });
    expect(meta.alternates?.canonical).toBe(`https://matio.tv${path}`);

    const links = hrefs(await render(Page));
    expect(links).toContain("/");
    for (const other of others) expect(links).toContain(other);
    expect(links.some((l) => l.includes("embed="))).toBe(false);
  });

  it("embed: noindex, canonical on the normal URL, no way home", async () => {
    request({ embed: true });

    const meta = await metadata();
    expect(meta.robots).toMatchObject({ index: false });
    expect(meta.alternates?.canonical).toBe(`https://matio.tv${path}`);

    const links = hrefs(await render(Page));
    expect(links).not.toContain("/");
    for (const other of others) {
      expect(links).toContain(`${other}?embed=app`);
      expect(links).not.toContain(other);
    }
    // Every internal link stays inside the embed.
    for (const link of links.filter((l) => l.startsWith("/"))) {
      expect(link).toMatch(/\?embed=app$/);
    }
  });

  it("English only (#445): a stray x-matio-locale=es changes nothing — no /es link, no hreflang", async () => {
    request({ embed: true });
    h.headers.set("x-matio-locale", "es");

    const meta = await metadata();
    expect(meta.alternates).toEqual({ canonical: `https://matio.tv${path}` });

    const html = await render(Page);
    for (const link of hrefs(html)) expect(link).not.toMatch(/^\/es(?:\/|$|\?)/);
    for (const other of others) expect(hrefs(html)).toContain(`${other}?embed=app`);
  });
});

// Withdrawing the Spanish translation (#445) was not a new edition of a
// document whose English text did not change by a word. Removing the
// 60-second preview (#462) is one for all three: /terms §4, the /cookies
// `trial_session` row and /privacy §2 + §11 describe the free-episode record
// instead. The three plans in /terms §5 with the greetings of Premium and
// Superfan (#537, #555) are the next /terms edition.
// /terms is tied to the wallet checkbox's TOS_VERSION (#214) — a stored
// acceptance has to name the edition the page shows.
describe("«Last updated»", () => {
  it("/terms shows the TOS_VERSION edition", async () => {
    const edition = new Date(`${TOS_VERSION}T00:00:00Z`).toLocaleDateString("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: "UTC",
    });
    expect(edition).toBe("December 11, 2026");
    expect(await render(TermsPage)).toContain(`Last updated: ${edition}`);
  });

  // #537 — §5 lists every plan and its price, says the plans on sale are the
  // ones shown before paying; #555 — and the greetings Premium and Superfan
  // include, delivered by email, by fictional characters.
  it("/terms §5 names the three plans, their prices and the greetings", async () => {
    const s5 = await termsSection5();
    for (const tier of SUBSCRIPTION_TIERS) {
      expect(s5).toContain(`USD ${formatTierPrice(TIER_SPECS[tier].priceCents)} per month`);
    }
    expect(s5).toContain("not every plan is offered at all times");
    expect(s5).toContain("Video up to 4K where an episode is available in 4K");
    expect(s5).toContain("before you confirm");
    expect(s5).toContain("If you became a member before December 11, 2026");
    expect(s5).toContain("fictional characters");
    expect(s5).toContain("not a message from a real person");
    expect(s5).toContain("sent by email to the email address of your matio account");
    expect(s5).toContain("not part of the video catalogue");
    expect(s5).toContain(`normally within ${GREETINGS.fulfilWithinDays} days`);
    expect(s5).toContain("We may decline a request");
  });

  // The §5 cut-off is the tiers edition's own date, a constant of its own —
  // never the page's moving «Last updated», which a later edit will change.
  it("/terms §5 dates the cut-off from the tiers edition, not «Last updated»", () => {
    const src = readFileSync(join(__dirname, "terms", "page.tsx"), "utf8");
    expect(src).toContain('const TIERS_EDITION_DATE = "December 11, 2026";');
    expect(src).toContain("If you became a member before {TIERS_EDITION_DATE}");
    expect(src).not.toContain("If you became a member before {LAST_UPDATED}");
  });

  // #466 — the banner for every country is a new edition of /cookies.
  it("/cookies has the #466 edition", async () => {
    expect(await render(CookiesPage)).toContain("Last updated: October 19, 2026");
  });

  // #485 — the approximate location Clerk records per sign-in session was a
  // new disclosure, so a new edition of /privacy; #503 — §11 now says
  // continuing with Apple or Google is on iPhone only (the Android app signs
  // in by email code), the next edition; #555 — the greetings, the next.
  it("/privacy has the #555 edition", async () => {
    const html = await render(PrivacyPage);
    expect(html).toContain("Last updated: December 11, 2026");
    expect(html).toContain("On iPhone, you can instead continue with Apple or Google");
  });

  it("/privacy says how greetings and greeting requests are handled — with no price, in the app's embed too", async () => {
    request({ embed: true });
    const t = plain(await render(PrivacyPage));
    expect(t).toContain("Greeting requests — on the Premium and Superfan plans");
    expect(t).toContain(`by emailing ${GREETINGS.requestEmail}`);
    expect(t).toContain("We handle requests by hand in our business mailbox");
    expect(t).toContain("To send the video greetings your plan includes");
    expect(t).toMatch(/to read, fulfil or decline the greeting requests you email us\. Lawful basis: performance of the contract/);
    expect(t).toContain("greeting requests and the video greetings we send");
    // The person a greeting is for is not a party to the member's contract:
    // what a request says about them has its own basis.
    expect(t).toMatch(
      /To make a greeting for someone you name — .*who is not a party to your plan\. Lawful basis: legitimate interests/,
    );
    // One promise, the one the monthly sweep keeps: a ceiling from the
    // request, not "until fulfilled".
    expect(t).toContain(
      `Greeting requests: deleted within ${GREETINGS.requestRetentionMonths} months of the request — earlier if you ask us to.`,
    );
    expect(t).not.toContain("until we have fulfilled or declined them");
    expect(t).not.toMatch(/[$€£]\s?\d/);
  });
});

/** §5 of /terms as text: tags stripped, entities decoded, whitespace collapsed. */
async function termsSection5(): Promise<string> {
  const html = await render(TermsPage);
  const start = html.indexOf('id="subscription"');
  const end = html.indexOf('id="withdrawal"');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return plain(html.slice(start, end));
}

/** One plan's list item in §5's text: from "<Plan> — USD" to the next item or paragraph. */
function planItem(s5: string, plan: string): string {
  const start = s5.indexOf(`${plan} — USD`);
  expect(start).toBeGreaterThan(-1);
  const ends = ["Standard — USD", "Premium — USD", "Superfan — USD", "The plans on sale"]
    .map((m) => s5.indexOf(m, start + 1))
    .filter((i) => i > start);
  return s5.slice(start, Math.min(...ends));
}

function plain(markup: string): string {
  return markup
    .replace(/<!-- -->/g, "")
    .replace(/<[^>]+>/g, "")
    .replaceAll("&amp;", "&")
    .replaceAll("&#x27;", "'")
    .replace(/\s+/g, " ");
}

// #555 — every line the chooser can show (TIER_GREETINGS_ENABLED=1 included)
// is a promise the Terms make. The perk list is read from lib/tier-offer.ts,
// not retyped: a perk added there without a Terms sentence fails here, and so
// does a §5 sentence edited away from what the chooser still says.
describe("/terms §5 promises what the chooser lists", () => {
  const OFFERS: (readonly ("standard" | "premium" | "superfan")[])[] = [
    ["standard", "premium", "superfan"],
    ["premium", "superfan"],
    ["standard", "premium"],
    ["premium"],
  ];
  function shown(greetings: boolean): Map<TierPerk, Set<string>> {
    const out = new Map<TierPerk, Set<string>>();
    for (const offered of OFFERS) {
      for (const tier of offered) {
        for (const perk of [
          ...tierPerks(tier, { greetings, offered }),
          ...tierSummary(tier, { greetings, offered }),
        ]) {
          if (!out.has(perk)) out.set(perk, new Set());
          out.get(perk)!.add(tier);
        }
      }
    }
    return out;
  }
  const on = shown(true);
  const off = shown(false);
  const greetingPerks = [...on.keys()].filter((p) => !off.has(p));

  // The Terms sentence behind EVERY perk the chooser can show (a Record, so a
  // new TierPerk does not compile without one), and where in §5 it sits: the
  // intro paragraph that covers every plan, or one plan's list item.
  type Where = "intro" | "Standard" | "Premium" | "Superfan";
  const PROMISE: Record<TierPerk, { where: Where; text: string }> = {
    fullLibrary: {
      where: "intro",
      text: "Every plan includes the full catalogue — every show and every new episode",
    },
    upToFullHd: { where: "Standard", text: "Video up to Full HD (1080p)" },
    upTo4k: { where: "Premium", text: "Video up to 4K where an episode is available in 4K" },
    // Standard is the catalogue in Full HD; Premium has the catalogue (intro)
    // and a higher ceiling (its own item).
    everythingInStandard: {
      where: "intro",
      text: "Every plan includes the full catalogue — every show and every new episode",
    },
    everythingInPremium: { where: "Superfan", text: "Everything in Premium" },
    monthlyGreeting: {
      where: "Premium",
      text: `one video greeting from ${GREETINGS.characters} each calendar month`,
    },
    requestGreeting: { where: "Premium", text: "personal greetings on request" },
    moreGreetings: {
      where: "Superfan",
      text: "plus one additional video greeting each calendar month and priority for your greeting requests",
    },
    // "Directly supports the studio" is a fee for the service, never a gift.
    supportsStudio: {
      where: "Superfan",
      text: "The Superfan price is a subscription fee for the service, not a donation.",
    },
  };

  it("the chooser's greeting-only perks are the three greeting perks", () => {
    expect(greetingPerks.sort()).toEqual(["monthlyGreeting", "moreGreetings", "requestGreeting"]);
    for (const perk of greetingPerks) {
      expect(tiersEn.perk[perk].toLowerCase() + tiersEn.perkShort[perk].toLowerCase()).toContain(
        "greeting",
      );
    }
  });

  it("every perk the chooser can show, greetings on or off, has a Terms sentence", () => {
    for (const perk of [...on.keys(), ...off.keys()]) {
      expect(PROMISE[perk], perk).toBeDefined();
    }
  });

  it.each([...on.keys()])("%s is promised in §5", async (perk) => {
    const { where, text } = PROMISE[perk];
    const s5 = await termsSection5();
    if (where === "intro") {
      // Before the first plan's item: the sentence that covers every plan.
      const intro = s5.slice(0, s5.indexOf("Standard — USD"));
      expect(intro).toContain(text);
      return;
    }
    // The chooser shows the perk on that plan (or on Superfan through
    // "Everything in Premium", which §5 repeats).
    expect(on.get(perk)).toContain(where.toLowerCase());
    expect(planItem(s5, where)).toContain(text);
  });

  it("the request route in §5 is the one /support and /privacy give", async () => {
    const s5 = await termsSection5();
    expect(s5).toContain(`You may ask for a personal greeting by emailing ${GREETINGS.requestEmail}`);
    expect(s5).toContain("Superfan requests first");
  });
});

// #462 — the preview is gone from the legal pages: none of them may still
// promise one, and /terms §4 says what replaced it.
describe("no 60-second preview", () => {
  it("is promised by /terms, /privacy or /cookies", async () => {
    for (const Page of [TermsPage, PrivacyPage, CookiesPage]) {
      const html = (await render(Page)).replace(/\s+/g, " ");
      expect(html).not.toMatch(/60-second|free preview|preview expires/i);
    }
  });

  it("/terms §4 is about episode access, without numbers for the anonymous limit", async () => {
    const html = (await render(TermsPage)).replace(/\s+/g, " ");
    expect(html).toContain("4. Episode access");
    expect(html).toContain("does not offer a time-limited preview");
    expect(html).toContain("short, muted teaser that plays on our home page");
    expect(html).toContain("never stops a free episode from playing");
    expect(html).not.toContain("three per network per hour");
  });
});
