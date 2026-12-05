// POST /api/consent/attribution — the cookie banner's «Accept all» on a page
// opened with a campaign (#513). Deliberately EMPTY: the work is done by
// proxy.ts, whose catch-all runs on this path like on any page and writes
// attribution_first (write-if-absent), attribution_last and _fbc
// (write-if-absent) when the request carries a current-version marketing yes
// in its own `cookie_consent` and the campaign in its own query — the banner
// sends exactly those (lib/cookie-consent.ts consentAttributionUrl). Keeping
// the proxy the one writer is the point: the same consent check, the same
// cookie attributes, the same normalisation, nothing to drift. Without a yes
// the proxy writes nothing and this answers the same 204.
//
// A route handler, not a server action: an action that sets a cookie
// re-renders the current page into its response, and on /watch or / that is
// a fresh playback/hero token for nothing. Nothing is read here, nothing is
// logged, no body is sent back. The /api/v1 early return in proxy.ts does not
// cover this path, and the matcher keeps it in — both pinned in proxy.test.ts.
export function POST(): Response {
  return new Response(null, { status: 204 });
}
