// Which of the root layout's consent-gated loaders a page goes without.
//
// Every page mounts the cookie banner and the four third-party loaders — the
// Meta Pixel, GA4, PostHog and the ChatGPT Ads pixel (each still waits for an
// «Accept all»). A few pages get a document without some of them: proxy.ts
// stamps AD_PIXELS_HEADER on the request, and the root layout reads it through
// layoutLoadersFor(). Three levels, each dropping everything the one before it
// drops:
//
// - AD_PIXELS_OFF, `/careers` (#376, the owner's option (а)): no Meta Pixel and
//   no GA4. The page carries a form with a candidate's name and email, and
//   whether Meta's Automatic Advanced Matching or GA4's automatic
//   user-provided-data detection is on is still unconfirmed (#341) — either
//   would read those fields past every gate in our code. Until #341 is closed,
//   the page simply does not get the two loaders. Consent is untouched (the
//   banner, and proxy.ts's attribution cookies under it), and PostHog and the
//   ChatGPT Ads pixel stay as they are.
// - TRACKERS_OFF, `/unsubscribe`: none of the four third-party loaders. Its
//   URL is the reminder email's footer link, `?e=<base64url address>&t=<HMAC>`
//   (lib/email-unsubscribe.ts), and each of those SDKs attaches the page URL
//   to what it sends (Meta's `dl`, GA4's `page_location`, PostHog's
//   `$current_url` and `$session_entry_url`, the oaiq page view) — a
//   consenting subscriber's address and a working unsubscribe token would
//   reach three ad networks and the analytics processor. Sentry already strips
//   that query (#346, lib/observability.ts). The banner and the first-party
//   visit beacon stay: /api/t reads nothing from the query but `utm_*`.
//   The stamp covers this document only. The document loaded NEXT from it —
//   the footer's plain <a> links (/careers; /api/billing-portal, which
//   redirects to `/` or /subscribe), any link opened in a new tab, the 303 of
//   a confirm pressed before hydration — is an ordinary one, and by the
//   browser's default it would get this whole URL as `document.referrer`:
//   PostHog sends that as `$referrer`, Meta as `rl`, GA4 as `dr`, and /api/t
//   stores it in `visitors.referrer` with no consent asked. So proxy.ts also
//   answers a TRACKERS_OFF request with TRACKER_FREE_REFERRER_POLICY below,
//   and the next document sees `https://matio.tv/` and nothing more.
// - ADMIN_SURFACE, the admin panel: none of the four and no banner either. The
//   panel is no audience to measure, and PostHog's session replay masks text
//   but not attributes — it would record the candidate profile links
//   /admin/careers/<id> renders as `href`s. proxy.ts stamps it in its admin
//   branch, after the role check, so only an admin's request carries it.
//
// The mechanism is the `?embed=app` one (lib/app-embed.ts). A layout renders
// on a document load only, so a link INTO one of these pages is a plain <a>
// (the footer's /careers link) and no public page links into /admin with
// next/link — a client-side navigation would reach the page inside a document
// whose layout already mounted the loaders. Every way into /unsubscribe with
// its query is a document load (the email link, or the 307 from
// /api/email/unsubscribe). Leaving one of these pages by a client-side link
// keeps its smaller layout until something re-renders the root layout for
// the new URL — a full load, or the `router.refresh()` Clerk runs after a
// sign-in or sign-out in that document (docs/registry.md).
//
// That re-render mounts the four loaders inside a document the stamp kept
// them out of, so each loader also guards itself (lib/use-tracker-free.ts),
// by the SAME path rule the stamp uses — isTrackerFreePath below:
// - a document BORN on a tracker-free URL (the navigation entry's URL,
//   documentBornTrackerFree) never loads a third-party SDK at all, for its
//   whole life: its history holds the address-bearing URL, a Back press is a
//   client-side navigation to it, and the SDKs read the page URL, the
//   referrer and the session's entry URL on their own, some of them from
//   history listeners that run before React does;
// - in any other document, nothing is sent while the current path is a
//   tracker-free one: a loader that has not started yet waits, one that has
//   is switched off through its SDK's own kill-switch and back on the way
//   out, and no page event is fired for the tracker-free path (the way out
//   counts as a new page). PostHog's `before_send` also drops any event that
//   carries a tracker-free URL in a property.
//
// Universal and import-free: proxy.ts, the layout and the four loaders read
// it.

export const AD_PIXELS_HEADER = "x-matio-ad-pixels";
export const AD_PIXELS_OFF = "off";
export const TRACKERS_OFF = "trackers-off";
export const ADMIN_SURFACE = "admin";

// The `Referrer-Policy` of a TRACKERS_OFF response: the origin alone, on
// same-origin navigations too (the browser's default,
// strict-origin-when-cross-origin, hands a same-origin document the full
// URL). Never `no-referrer`: under it a form POST carries `Origin: null`,
// which Next's Server Action origin check rejects — the page's confirm
// button would stop working where it runs without JavaScript.
export const TRACKER_FREE_REFERRER_POLICY = "strict-origin";

// Exact bare paths (an /es URL is redirected away before this is asked).
const AD_PIXEL_FREE_PATHS: ReadonlySet<string> = new Set(["/careers"]);
const TRACKER_FREE_PATHS: ReadonlySet<string> = new Set(["/unsubscribe"]);

// One trailing slash is the same page: next.config.ts sets
// `skipTrailingSlashRedirect` (for PostHog's /ingest), so `/careers/` is the
// careers page with a 200 and no redirect. Only one slash is dropped —
// `/careers/ai-creator` and `/careersx` stay as they are.
function withoutTrailingSlash(basePath: string): string {
  return basePath.length > 1 && basePath.endsWith("/")
    ? basePath.slice(0, -1)
    : basePath;
}

// A public page stamped TRACKERS_OFF.
function isTrackerFreePublicPath(basePath: string): boolean {
  return TRACKER_FREE_PATHS.has(withoutTrailingSlash(basePath));
}

// The stamp for a public page, or null for none (the admin branch stamps
// ADMIN_SURFACE itself).
export function trackerStampFor(basePath: string): string | null {
  if (isTrackerFreePublicPath(basePath)) return TRACKERS_OFF;
  if (AD_PIXEL_FREE_PATHS.has(withoutTrailingSlash(basePath))) {
    return AD_PIXELS_OFF;
  }
  return null;
}

export type LayoutLoaders = {
  cookieBanner: boolean;
  metaPixel: boolean;
  googleAnalytics: boolean;
  posthog: boolean;
  openaiPixel: boolean;
};

const EVERY_LOADER: LayoutLoaders = {
  cookieBanner: true,
  metaPixel: true,
  googleAnalytics: true,
  posthog: true,
  openaiPixel: true,
};
const WITHOUT_AD_PIXELS: LayoutLoaders = {
  ...EVERY_LOADER,
  metaPixel: false,
  googleAnalytics: false,
};
const WITHOUT_TRACKERS: LayoutLoaders = {
  ...WITHOUT_AD_PIXELS,
  posthog: false,
  openaiPixel: false,
};
const ADMIN_LOADERS: LayoutLoaders = { ...WITHOUT_TRACKERS, cookieBanner: false };

// What the root layout mounts for the request's stamp. Only the exact values
// count; any other value, or no header at all, mounts everything.
export function layoutLoadersFor(stamp: string | null): LayoutLoaders {
  if (stamp === ADMIN_SURFACE) return ADMIN_LOADERS;
  if (stamp === TRACKERS_OFF) return WITHOUT_TRACKERS;
  if (stamp === AD_PIXELS_OFF) return WITHOUT_AD_PIXELS;
  return EVERY_LOADER;
}

// The admin panel: `/admin` and everything under it — not a path that merely
// starts with the same letters.
export function isAdminPath(pathname: string | null | undefined): boolean {
  return pathname === "/admin" || (pathname?.startsWith("/admin/") ?? false);
}

// The ONE path rule of a page that sends nothing to a third-party tracker:
// the public pages trackerStampFor stamps TRACKERS_OFF, and the admin panel.
// The server stamp and every loader's client guard read it, so the two
// cannot drift. A path, not a URL: the query is not consulted.
export function isTrackerFreePath(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  return isTrackerFreePublicPath(pathname) || isAdminPath(pathname);
}

// The same rule for an absolute URL (`$current_url`, a referrer, a
// navigation entry). A value that does not parse as one is not tracker-free.
// With `origin`, only a URL on that origin can be: the path rule is about OUR
// pages, and another site's `/admin/…` (a referrer from a CMS) is not one.
export function isTrackerFreeUrl(url: unknown, origin?: string): boolean {
  if (typeof url !== "string") return false;
  try {
    const parsed = new URL(url);
    if (origin !== undefined && parsed.origin !== origin) return false;
    return isTrackerFreePath(parsed.pathname);
  } catch {
    return false;
  }
}

// Was this document loaded on a tracker-free page? The navigation entry keeps
// the document's own URL (after any redirect) through every client-side
// navigation and history change. Browser-only; false on the server and where
// the Navigation Timing API is missing.
export function documentBornTrackerFree(): boolean {
  if (
    typeof performance === "undefined" ||
    typeof performance.getEntriesByType !== "function"
  ) {
    return false;
  }
  const [entry] = performance.getEntriesByType("navigation");
  return isTrackerFreeUrl(entry?.name);
}
