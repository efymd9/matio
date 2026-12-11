import type { ReactNode } from "react";
import { prerender } from "react-dom/static";
import { beforeEach, describe, expect, it, vi } from "vitest";

// #310 — the root layout renders a legal document the app opened
// (`?embed=app`, stamped by proxy.ts as a request header) with NOTHING around
// it: no site header (its Subscribe link is a Stripe purchase outside the App
// Store), no footer, no cookie banner, and none of the tracker loaders. The
// normal page keeps every one of them.
//
// The header and footer are the REAL components (the Subscribe link is theirs
// to render); the banner, the four consent-gated loaders and the visit beacon
// are stand-ins that only say "I was mounted" — each one does its work in an
// effect, which a server render never runs, so a stand-in is the only honest
// way to see whether the layout mounts it at all.

const h = vi.hoisted(() => ({
  headers: new Map<string, string>(),
  cookies: new Map<string, string>(),
  // The props each stand-in was last rendered with — how the #466 case reads
  // the consent state the layout hands every loader.
  props: new Map<string, Record<string, unknown>>(),
  paymentsOn: true,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => ({ get: (k: string) => h.headers.get(k) ?? null }),
  cookies: async () => ({
    get: (k: string) => {
      const value = h.cookies.get(k);
      return value === undefined ? undefined : { name: k, value };
    },
  }),
}));
vi.mock("next/font/google", () => {
  const font = () => ({ variable: "font-stub" });
  return { Anton: font, Geist: font, Geist_Mono: font };
});
vi.mock("next/navigation", () => ({ usePathname: () => "/terms" }));
vi.mock("@clerk/nextjs", () => ({
  ClerkProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/lib/free-mode", () => ({ paymentsEnabled: () => h.paymentsOn }));
vi.mock("@/components/site/user-menu", () => ({ UserMenu: marker("user-menu") }));

function marker(name: string) {
  function Mounted(props: Record<string, unknown>) {
    h.props.set(name, props);
    return <i data-mounted={name} />;
  }
  return Mounted;
}
vi.mock("@/components/site/cookie-banner", () => ({ CookieBanner: marker("cookie-banner") }));
vi.mock("@/components/site/meta-pixel", () => ({ MetaPixel: marker("meta-pixel") }));
vi.mock("@/components/site/posthog-provider", () => ({
  PostHogProvider: marker("posthog"),
}));
vi.mock("@/components/site/google-analytics", () => ({
  GoogleAnalytics: marker("google-analytics"),
}));
vi.mock("@/components/site/openai-pixel", () => ({ OpenAIPixel: marker("openai-pixel") }));
vi.mock("@/components/site/visit-beacon", () => ({ VisitBeacon: marker("visit-beacon") }));

import { CONSENT_VERSION, serializeConsent } from "@/lib/cookie-consent";
import RootLayout, { generateMetadata } from "./layout";

const LOADERS = [
  "cookie-banner",
  "meta-pixel",
  "posthog",
  "google-analytics",
  "openai-pixel",
  "visit-beacon",
];

async function render(): Promise<string> {
  const tree = await RootLayout({ children: <main>THE DOCUMENT</main> });
  const { prelude } = await prerender(tree);
  return new Response(prelude).text();
}

beforeEach(() => {
  h.headers = new Map();
  h.cookies = new Map();
  h.props.clear();
  h.paymentsOn = true;
});

describe("RootLayout — the app's embed variant (#310)", () => {
  it("renders the document and nothing around it", async () => {
    h.headers.set("x-matio-embed", "app");

    const html = await render();

    expect(html).toContain("THE DOCUMENT");
    expect(html).not.toContain("<header");
    expect(html).not.toContain("<footer");
    expect(html).not.toContain('href="/subscribe"');
    for (const loader of LOADERS) {
      expect(html).not.toContain(`data-mounted="${loader}"`);
    }
  });

  it("keeps the whole site chrome on the normal page", async () => {
    const html = await render();

    expect(html).toContain("THE DOCUMENT");
    expect(html).toContain("<header");
    expect(html).toContain("<footer");
    // Paid mode: the header's Subscribe link is exactly what the app must
    // never show — and exactly what the web keeps.
    expect(html).toContain('href="/subscribe"');
    for (const loader of LOADERS) {
      expect(html).toContain(`data-mounted="${loader}"`);
    }
  });

  it("ignores any other value of the header", async () => {
    h.headers.set("x-matio-embed", "1");

    const html = await render();

    expect(html).toContain("<header");
    expect(html).toContain('data-mounted="meta-pixel"');
  });
});

// #376, the owner's option (а): /careers loads no Meta Pixel and no GA4 until
// #341 confirms their automatic form-field collection is off. proxy.ts stamps
// the request (x-matio-ad-pixels: off, lib/ad-pixels.ts); the layout drops
// exactly those two loaders and nothing else — the banner (consent), PostHog,
// the ChatGPT Ads pixel and the visit beacon stay. A page without the stamp
// (/ideas, say) keeps all of them.
describe("RootLayout — /careers without the ad pixels (#376)", () => {
  it("/careers: no Meta Pixel and no GA4 loader; every other loader and the chrome stay", async () => {
    h.headers.set("x-matio-ad-pixels", "off");

    const html = await render();

    expect(html).not.toContain('data-mounted="meta-pixel"');
    expect(html).not.toContain('data-mounted="google-analytics"');
    for (const loader of ["cookie-banner", "posthog", "openai-pixel", "visit-beacon"]) {
      expect(html).toContain(`data-mounted="${loader}"`);
    }
    expect(html).toContain("<header");
    expect(html).toContain("<footer");
  });

  it("a neighbour page (/ideas — no stamp) mounts both of them, like every other page", async () => {
    const html = await render();

    expect(html).toContain('data-mounted="meta-pixel"');
    expect(html).toContain('data-mounted="google-analytics"');
  });

  it("only the exact value switches them off", async () => {
    h.headers.set("x-matio-ad-pixels", "1");

    const html = await render();

    expect(html).toContain('data-mounted="meta-pixel"');
    expect(html).toContain('data-mounted="google-analytics"');
  });
});

// /unsubscribe: the reminder email's footer link carries the subscriber's
// address (base64url) and a working token in its query, and every tracker
// SDK attaches the page URL to what it sends. proxy.ts stamps the request
// (x-matio-ad-pixels: trackers-off, lib/ad-pixels.ts); the layout mounts none
// of the four third-party loaders. The banner (consent UI) and the
// first-party beacon (its /api/t reads only utm_* from the query) stay, and so
// does the chrome.
describe("RootLayout — /unsubscribe without any third-party tracker", () => {
  it("mounts no Meta Pixel, GA4, PostHog or ChatGPT Ads pixel; the banner, the beacon and the chrome stay", async () => {
    h.headers.set("x-matio-ad-pixels", "trackers-off");
    h.cookies.set(
      "cookie_consent",
      serializeConsent({ necessary: true, marketing: true, ts: 1, v: CONSENT_VERSION }),
    );

    const html = await render();

    // Even under a current «Accept all» — the loader is simply not there.
    for (const loader of ["meta-pixel", "google-analytics", "posthog", "openai-pixel"]) {
      expect(html, loader).not.toContain(`data-mounted="${loader}"`);
    }
    expect(html).toContain('data-mounted="cookie-banner"');
    expect(html).toContain('data-mounted="visit-beacon"');
    expect(html).toContain("<header");
    expect(html).toContain("<footer");
    expect(html).toContain("THE DOCUMENT");
  });
});

// The admin panel: proxy.ts stamps an admin's request past the role check
// (x-matio-ad-pixels: admin). The panel is no audience — no consent banner over
// its forms, and none of the four third-party loaders (PostHog's replay would
// record the candidate profile links /admin/careers/<id> renders as hrefs).
// The beacon stays mounted; it skips /admin paths itself.
describe("RootLayout — the admin panel without the banner and the trackers", () => {
  it("mounts neither the cookie banner nor any of the four loaders", async () => {
    h.headers.set("x-matio-ad-pixels", "admin");
    h.cookies.set(
      "cookie_consent",
      serializeConsent({ necessary: true, marketing: true, ts: 1, v: CONSENT_VERSION }),
    );

    const html = await render();

    for (const loader of [
      "cookie-banner",
      "meta-pixel",
      "google-analytics",
      "posthog",
      "openai-pixel",
    ]) {
      expect(html, loader).not.toContain(`data-mounted="${loader}"`);
    }
    expect(html).toContain('data-mounted="visit-beacon"');
    expect(html).toContain("THE DOCUMENT");
  });

  it("the /careers value does not reach that far — the banner, PostHog and the ChatGPT Ads pixel stay there", async () => {
    // The three levels are distinct: closing #341 (removing /careers from
    // lib/ad-pixels.ts) must never switch the admin or /unsubscribe levels off.
    h.headers.set("x-matio-ad-pixels", "off");

    const html = await render();

    for (const loader of ["cookie-banner", "posthog", "openai-pixel"]) {
      expect(html, loader).toContain(`data-mounted="${loader}"`);
    }
  });
});

// #445 — the site speaks English only: the page says so, the chrome carries no
// language switcher, and the home metadata names no Spanish twin.
describe("RootLayout — English only (#445)", () => {
  it('renders <html lang="en"> with no language switcher in the header or footer', async () => {
    const html = await render();

    expect(html).toContain('lang="en"');
    expect(html).not.toContain("Español");
    expect(html).not.toMatch(/href="\/es(?:[/"?])/);
  });

  it("emits a canonical with no hreflang cluster and no Spanish OG locale", async () => {
    const meta = await generateMetadata();

    expect(meta.alternates).toEqual({ canonical: "https://matio.tv" });
    expect(meta.openGraph).toMatchObject({ url: "https://matio.tv", locale: "en_US" });
    expect(meta.openGraph).not.toHaveProperty("alternateLocale");
  });
});

// #466 — the banner and every consent-gated loader take their state from the
// layout's one server-side parse. A record of an older CONSENT_VERSION — the
// v1 records proxy.ts wrote by itself outside Europe are indistinguishable
// from a real «Accept all» — reaches all of them as "no choice yet": the
// banner shows, and no tracker loads on first paint.
describe("RootLayout — a stale consent record is no consent (#466)", () => {
  const CONSENT_TAKERS = [
    "cookie-banner",
    "meta-pixel",
    "posthog",
    "google-analytics",
    "openai-pixel",
  ];

  it("hands the banner and every loader null for a v1 `marketing: true` record", async () => {
    h.cookies.set(
      "cookie_consent",
      JSON.stringify({ necessary: true, marketing: true, ts: 1, v: 1 }),
    );

    await render();

    for (const name of CONSENT_TAKERS) {
      expect(h.props.has(name), name).toBe(true);
      expect(h.props.get(name)?.initialConsent, name).toBeNull();
    }
  });

  it("hands them the record for an «Accept all» of the current version", async () => {
    h.cookies.set(
      "cookie_consent",
      serializeConsent({ necessary: true, marketing: true, ts: 1, v: CONSENT_VERSION }),
    );

    await render();

    for (const name of CONSENT_TAKERS) {
      expect(h.props.get(name)?.initialConsent, name).toMatchObject({
        marketing: true,
        v: CONSENT_VERSION,
      });
    }
  });
});

// #552 — the header's sign-up sends a new account to the tier chooser only in
// paid mode; the layout is what tells the menu which mode it is in. Free mode
// keeps the old behaviour (no forced redirect — /subscribe sends home there).
describe("RootLayout — the user menu learns the payments mode (#552)", () => {
  it("paid mode: the menu gets paymentsEnabled true", async () => {
    h.paymentsOn = true;

    await render();

    expect(h.props.get("user-menu")?.paymentsEnabled).toBe(true);
  });

  it("free mode: the menu gets paymentsEnabled false", async () => {
    h.paymentsOn = false;

    await render();

    expect(h.props.has("user-menu")).toBe(true);
    expect(h.props.get("user-menu")?.paymentsEnabled).toBe(false);
  });
});
