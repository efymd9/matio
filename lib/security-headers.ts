// The baseline security headers every response carries — the ONE list
// next.config.ts → headers() serves (#524). Kept here, pure and
// dependency-free, because next.config.ts sits outside the coverage
// `include`: the values are pinned by lib/security-headers.test.ts instead.
//
// Why next.config.ts and not vercel.json or proxy.ts: Next compiles these
// rules into the routes Vercel serves, so they reach every response — pages,
// /api/*, public/ files, `_next` assets, the /ingest rewrite, and the routes
// OUTSIDE proxy.ts's matcher (/api/healthz, static files) that the proxy
// never sees — and they work the same under `next start`. vercel.json would
// be Vercel-only and untestable; proxy.ts would miss everything outside its
// matcher. Config headers are applied BEFORE the proxy runs, so a header the
// proxy sets on its own response wins on the same key.
//
// What is deliberately NOT here: a script/style/connect Content-Security-
// Policy. Clerk, Stripe, Mux, PostHog, the Meta Pixel, GA4, the ChatGPT Ads
// pixel and Sentry each need sources listed, and such a policy needs a
// report-only period first (docs/registry.md). The CSP below holds the one
// directive that needs no inventory.
//
// UNIVERSAL: imported by next.config.ts at build time — no `@/` alias, no
// server-only.

// The PostHog EU app. Its in-app heatmap viewer shows the live site in an
// iframe from this origin (heatmaps are on — components/site/posthog-
// provider.tsx). Nothing else may frame matio.tv: the app opens the legal
// pages in the system browser (`openBrowserAsync`, no WebView), and the
// iframes we render ourselves — Stripe's Embedded Checkout, Clerk's captcha —
// are governed by the framing page's policy, not by this one.
export const POSTHOG_APP_ORIGIN = "https://eu.posthog.com";

// `frame-ancestors` only — never other directives here (see above). No
// `X-Frame-Options` beside it: it cannot name an allowed origin, so DENY or
// SAMEORIGIN would blank the PostHog viewer in a browser that honours it, and
// every current browser obeys `frame-ancestors` instead when both are sent.
export const FRAME_ANCESTORS_CSP = `frame-ancestors 'self' ${POSTHOG_APP_ORIGIN}`;

// Features the site never uses, switched off for the page and every frame in
// it. What stays ON, on purpose: `payment` (Stripe's Embedded Checkout and
// the paywall's Apple Pay / Google Pay button run in Stripe's iframes),
// `fullscreen`, `picture-in-picture`, `autoplay` and `encrypted-media` (the
// watch player and the home hero), `publickey-credentials-*` (Clerk
// passkeys), and anything a vendor script might use that we cannot prove
// unused (motion sensors, wake lock). Only names every Chromium recognises —
// an unknown name prints a console error.
export const DENIED_FEATURES = [
  "camera",
  "microphone",
  "geolocation",
  "usb",
  "serial",
  "hid",
  "midi",
] as const;

export const PERMISSIONS_POLICY = DENIED_FEATURES.map((f) => `${f}=()`).join(
  ", ",
);

// The browser default, pinned so a dependency cannot loosen it: full URL to
// our own pages, the origin alone across sites, nothing on an https → http
// step. Never stricter site-wide — `no-referrer` makes a form POST carry
// `Origin: null`, which Next's Server Action origin check rejects.
export const DEFAULT_REFERRER_POLICY = "strict-origin-when-cross-origin";

export type HeaderEntry = { key: string; value: string };
export type HeaderRoute = { source: string; headers: HeaderEntry[] };

// Every path.
export const ALL_PATHS_SOURCE = "/:path*";

// Every path but /unsubscribe (with or without its trailing slash —
// `skipTrailingSlashRedirect` serves both). proxy.ts answers that page with
// its own, stricter `Referrer-Policy` (TRACKER_FREE_REFERRER_POLICY,
// lib/ad-pixels.ts); leaving the path out here means that header has no
// competitor, whatever order a platform merges config and proxy headers in.
export const REFERRER_POLICY_SOURCE = "/((?!unsubscribe/?$).*)";

export const SECURITY_HEADERS: readonly HeaderEntry[] = [
  { key: "Content-Security-Policy", value: FRAME_ANCESTORS_CSP },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Permissions-Policy", value: PERMISSIONS_POLICY },
];

export function securityHeaderRoutes(): HeaderRoute[] {
  return [
    { source: ALL_PATHS_SOURCE, headers: [...SECURITY_HEADERS] },
    {
      source: REFERRER_POLICY_SOURCE,
      headers: [{ key: "Referrer-Policy", value: DEFAULT_REFERRER_POLICY }],
    },
  ];
}
