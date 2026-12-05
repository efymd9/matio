// The legal documents as the app shows them (#310).
//
// The Expo app opens /terms, /privacy and /cookies (an /es URL from a build
// that asks for one is redirected (308) to the bare one first, #445) in an
// in-app browser. The full site page carries the header, and in paid mode the
// header's «Subscribe» link leads to a Stripe purchase outside the App Store
// (guideline 3.1.1), plus the cookie banner and, once a visitor accepts it,
// the consent-gated trackers (Meta Pixel, GA4, PostHog, OpenAI).
// With `?embed=app` the page is the document and nothing else: proxy.ts sees
// the parameter on exactly these paths and stamps APP_EMBED_HEADER on the
// request, and the root layout then renders only the page — no header, footer,
// cookie banner, tracker loaders or visit beacon.
//
// Universal and import-free: proxy.ts, the layout, the legal pages,
// /v1/config and the app (through mobile/src/shared/app-embed.ts, the same
// relative re-export as lib/seo.ts) all read it.

export const APP_EMBED_PARAM = "embed";
export const APP_EMBED_VALUE = "app";

// Set by proxy.ts only — the layout and the pages read it, the URL never
// reaches them (a layout gets no searchParams).
export const APP_EMBED_HEADER = "x-matio-embed";

// Only the three legal documents have an embed variant. Bare paths: an /es
// URL is redirected away before this is asked.
const EMBEDDABLE_PATHS: ReadonlySet<string> = new Set([
  "/terms",
  "/privacy",
  "/cookies",
]);

export function isAppEmbedRequest(
  basePath: string,
  searchParams: URLSearchParams,
): boolean {
  // One trailing slash is the same document: `skipTrailingSlashRedirect`
  // (next.config.ts) serves `/terms/` as /terms with no redirect. Only one is
  // dropped, so `/terms/x` stays a different path (lib/ad-pixels.ts, the same
  // rule).
  const path =
    basePath.length > 1 && basePath.endsWith("/")
      ? basePath.slice(0, -1)
      : basePath;
  return (
    EMBEDDABLE_PATHS.has(path) &&
    searchParams.get(APP_EMBED_PARAM) === APP_EMBED_VALUE
  );
}

// The embed variant of a path that carries no query of its own.
export function withAppEmbed(path: string): string {
  return `${path}?${APP_EMBED_PARAM}=${APP_EMBED_VALUE}`;
}
