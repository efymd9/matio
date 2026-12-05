import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { eq } from "drizzle-orm";
import type { NextFetchEvent, NextRequest } from "next/server";
import { NextResponse, userAgent } from "next/server";
import { db } from "@/db";
import { users } from "@/db/schema";
import {
  ATTRIBUTION_FIRST_COOKIE,
  ATTRIBUTION_FIRST_MAX_AGE,
  ATTRIBUTION_LAST_COOKIE,
  ATTRIBUTION_LAST_MAX_AGE,
  hasAnyField,
  readAttributionFromSearchParams,
  serializeAttribution,
} from "@/lib/attribution";
import {
  APP_EMBED_HEADER,
  APP_EMBED_VALUE,
  isAppEmbedRequest,
} from "@/lib/app-embed";
import {
  AD_PIXELS_HEADER,
  ADMIN_SURFACE,
  TRACKER_FREE_REFERRER_POLICY,
  TRACKERS_OFF,
  trackerStampFor,
} from "@/lib/ad-pixels";
import {
  authorizedPartiesForRequest,
  NATIVE_API_PREFIX,
  resolveAuthorizedParties,
} from "@/lib/authorized-parties";
import { FBC_COOKIE, buildFbc } from "@/lib/capi-identity";
import { CONSENT_COOKIE, hasMarketingConsent } from "@/lib/cookie-consent";
import { paymentsEnabled } from "@/lib/free-mode";
import { LEGACY_ALIAS_HOST, SITE_URL, stripLocalePrefix } from "@/lib/seo";
import {
  evaluateStagingLock,
  NOINDEX_HEADER,
  NOINDEX_VALUE,
  stagingLockChallenge,
} from "@/lib/staging-lock";
import { VISITOR_COOKIE, VISITOR_COOKIE_MAX_AGE } from "@/lib/visitor-cookie";

const isAdminRoute = createRouteMatcher(["/admin(.*)"]);
const isAuthRoute = createRouteMatcher(["/subscribe(.*)"]);

// The trial_session cookie used to be minted here on any /watch/* hit,
// which (a) leaked cookies for unpublished/draft slugs and (b) started the
// 60-second clock on page load before the user ever pressed play. Cookie
// minting now happens in /api/playback-token, where the show is verified
// published+ready and the trial row is created at the moment of play.

// Cache for the per-user role lookup. Without it, every /admin/* request —
// including RSC prefetches and the matcher-caught fan-out — translates 1:1
// into a Neon roundtrip; a single signed-in user can saturate the pooled
// connection by spamming admin URLs. TTL kept short so role changes
// (promote/demote) propagate quickly. The cache lives in module scope and
// is process-local; Vercel Fluid Compute reuses instances across requests,
// so the amortisation actually happens.
const ROLE_CACHE_TTL_MS = 5_000;
const roleCache = new Map<string, { role: string | null; expiresAt: number }>();

async function getUserRoleCached(userId: string): Promise<string | null> {
  const now = Date.now();
  const hit = roleCache.get(userId);
  if (hit && hit.expiresAt > now) return hit.role;
  const [row] = await db
    .select({ role: users.role })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const role = row?.role ?? null;
  roleCache.set(userId, { role, expiresAt: now + ROLE_CACHE_TTL_MS });
  return role;
}

// Returns a NextResponse with marketing cookies set, or null if there's
// nothing to do. Handles:
//   - attribution_first / attribution_last — UTM campaign snapshots
//     (first: write-if-absent; last: overwrite every landing).
//   - _fbc — derived from a Meta click id (?fbclid=) for CAPI matching
//     (write-if-absent, 90-day life). _fbp is set by the pixel JS, never here.
// Both are written ONLY under an explicit «Accept all» — a cookie_consent
// record of the current version with marketing:true, which only the banner
// writes. No consent default, in any country (#466): until then a visitor
// outside the EU/EEA/UK/CH got `marketing:true` written here on the first
// request; now nothing here writes or forwards a consent record, and a
// stale-version record (CONSENT_VERSION) counts as no choice at all.
type MarketingDecision = {
  marketingOk: boolean;
  incoming: ReturnType<typeof readAttributionFromSearchParams>;
  hasAttribution: boolean;
  fbclid: string | null;
  needFbc: boolean;
};

// Evaluate what marketing state this request warrants — kept apart from the
// cookie writing below (applyMarketingCookies runs both).
function evaluateMarketing(req: NextRequest): MarketingDecision {
  const marketingOk = hasMarketingConsent(req.cookies.get(CONSENT_COOKIE)?.value);
  const incoming = readAttributionFromSearchParams(req.nextUrl.searchParams);
  const hasAttribution = hasAnyField(incoming);
  const fbclid = req.nextUrl.searchParams.get("fbclid");
  const needFbc = !!fbclid && !req.cookies.get(FBC_COOKIE);
  return { marketingOk, incoming, hasAttribution, fbclid, needFbc };
}

// Build the pass-through response, carrying any request header the caller
// asks the render to see (`extra` — the tracker stamp on /careers,
// /unsubscribe and the admin panel, lib/ad-pixels.ts).
function buildBaseResponse(
  req: NextRequest,
  extra: Record<string, string> = {},
): NextResponse {
  if (Object.keys(extra).length === 0) return NextResponse.next();
  const headers = new Headers(req.headers);
  for (const [name, value] of Object.entries(extra)) headers.set(name, value);
  return NextResponse.next({ request: { headers } });
}

// Write the attribution / _fbc cookies onto a response.
function writeMarketingCookies(
  res: NextResponse,
  req: NextRequest,
  d: MarketingDecision,
): void {
  const prod = process.env.NODE_ENV === "production";
  if (d.marketingOk && d.hasAttribution) {
    const payload = serializeAttribution(d.incoming);
    if (!req.cookies.get(ATTRIBUTION_FIRST_COOKIE)) {
      res.cookies.set(ATTRIBUTION_FIRST_COOKIE, payload, {
        maxAge: ATTRIBUTION_FIRST_MAX_AGE,
        sameSite: "lax",
        // Not httpOnly: client-side analytics may read these; non-sensitive
        // UTM params the browser was already sending in the URL.
        path: "/",
        secure: prod,
      });
    }
    res.cookies.set(ATTRIBUTION_LAST_COOKIE, payload, {
      maxAge: ATTRIBUTION_LAST_MAX_AGE,
      sameSite: "lax",
      path: "/",
      secure: prod,
    });
  }
  if (d.marketingOk && d.needFbc && d.fbclid) {
    res.cookies.set(FBC_COOKIE, buildFbc(d.fbclid, Date.now()), {
      maxAge: ATTRIBUTION_FIRST_MAX_AGE,
      sameSite: "lax",
      // Not httpOnly: the Meta Pixel reads _fbc client-side to attach to
      // browser events, and CAPI reads it server-side via cookies().
      path: "/",
      secure: prod,
    });
  }
}

function applyMarketingCookies(
  req: NextRequest,
  extra: Record<string, string> = {},
): NextResponse | null {
  const d = evaluateMarketing(req);
  // Nothing to persist: no consent, or nothing in the URL to persist.
  // A request header to forward still needs a response that carries it.
  if (!d.marketingOk || (!d.hasAttribution && !d.needFbc)) {
    return Object.keys(extra).length > 0 ? buildBaseResponse(req, extra) : null;
  }
  const res = buildBaseResponse(req, extra);
  writeMarketingCookies(res, req, d);
  return res;
}

// A legal document in the app's in-app browser (`?embed=app`, #310 — the rule
// is lib/app-embed.ts). The request is stamped so the layout renders the page
// alone, in English like the rest of the site (#445; an app build that asks
// for the /es URL arrives here through the 308 below, query and all).
// Nothing is written back — no attribution or _fbc, no matio_aid: the page
// loads no tracker and no beacon that could use them, and the app's own
// browser is no audience to measure.
function applyAppEmbed(req: NextRequest): NextResponse {
  const headers = new Headers(req.headers);
  headers.set(APP_EMBED_HEADER, APP_EMBED_VALUE);
  return NextResponse.next({ request: { headers } });
}

// Mints the first-party audience-measurement cookie (matio_aid) when the
// visitor doesn't have one yet. Consent-exempt first-party analytics — the
// cookie itself is just a random UUID; all data lives server-side and is
// written ONLY by the /api/t beacon (JS-executing browsers), never here.
// Set once with a fixed 13-month life and deliberately never refreshed
// (CNIL exempt-measurement guidance). Skips bots (no point minting for
// crawlers), non-GET requests, and API/admin paths — page documents only.
function applyVisitorCookie(
  req: NextRequest,
  res: NextResponse | null,
): NextResponse | null {
  if (req.method !== "GET") return res;
  if (req.cookies.get(VISITOR_COOKIE)) return res;
  const path = req.nextUrl.pathname;
  if (path.startsWith("/api") || path.startsWith("/admin")) return res;
  if (userAgent({ headers: req.headers }).isBot) return res;
  const out = res ?? NextResponse.next();
  out.cookies.set(VISITOR_COOKIE, crypto.randomUUID(), {
    maxAge: VISITOR_COOKIE_MAX_AGE,
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: process.env.NODE_ENV === "production",
  });
  return out;
}

// Which origins may present a session token here (#100): the deployment's own
// stable ones on prod and the bench, nothing at all where the origin cannot
// be enumerated (Vercel previews, localhost) — `undefined` keeps Clerk's
// verification exactly as it was. Bound once at deploy; the per-request
// callback only withholds the list on `/api/v1/*` from the header token Clerk
// itself is about to verify when that token carries no `azp` — the app's
// native session. Both rules, and why the header is read exactly the way
// Clerk reads it, in lib/authorized-parties.
const AUTHORIZED_PARTIES = resolveAuthorizedParties(process.env);

const clerkOptions = AUTHORIZED_PARTIES
  ? (req: NextRequest) => ({
      authorizedParties: authorizedPartiesForRequest(
        AUTHORIZED_PARTIES,
        req.headers.get("authorization"),
        req.nextUrl.pathname,
      ),
    })
  : undefined;

const handleRequest = clerkMiddleware(async (auth, req) => {
  // Consolidate the legacy production alias onto the apex so it isn't indexed
  // as a duplicate origin. Vercel does NOT auto-noindex production
  // *.vercel.app aliases (only preview deploys), and the alias currently
  // returns 200 — a permanent (308) redirect passes its signals to the apex.
  // Exact host match: never touches the apex, www (Vercel-redirected before
  // this runs), or per-deploy preview hostnames.
  // The path is SET on the apex URL, never resolved against it: resolved,
  // `//evil.example/x` is a protocol-relative reference and the 308 would
  // leave the site (#513).
  if (req.headers.get("host") === LEGACY_ALIAS_HOST) {
    const url = new URL(SITE_URL);
    url.pathname = req.nextUrl.pathname;
    url.search = req.nextUrl.search;
    return NextResponse.redirect(url, 308);
  }

  // The app's JSON surface is not a landing: a native client has no banner,
  // no UTM and no fbclid, so the cookie work below has nothing to do there —
  // and Vercel's CDN caches no response that carries a Set-Cookie (in #299
  // it was the consent default, gone since #466), so /v1/catalog and
  // /v1/shows/:slug would miss their 60s edge copy. Clerk has already
  // authenticated the request by now, with the per-request options above
  // (#100), so the routes' auth() is unchanged.
  if (req.nextUrl.pathname.startsWith(NATIVE_API_PREFIX)) return;

  // The retired Spanish URLs (#445): the site is English-only, and /es and
  // /es/* were indexed and linked. A permanent (308) redirect to the bare path
  // hands their signals to the English page and keeps every link working —
  // the query rides along, so an /es ad landing still carries its ?utm_* /
  // ?fbclid to the page that captures them. Every path under /es, not only
  // the pages that had a twin: it is a redirect, not a rewrite, so a crafted
  // /es/admin just lands on /admin and meets the gate below like any request.
  // Nothing is written on the redirect itself — the bare request that follows
  // does the cookie work.
  const { locale, path } = stripLocalePrefix(req.nextUrl.pathname);
  if (locale === "es") {
    const url = req.nextUrl.clone();
    url.pathname = path;
    return NextResponse.redirect(url, 308);
  }

  // A legal document opened by the app (#310).
  if (isAppEmbedRequest(path, req.nextUrl.searchParams)) {
    return applyAppEmbed(req);
  }

  if (isAdminRoute(req)) {
    const { userId, redirectToSignIn } = await auth();
    if (!userId) return redirectToSignIn({ returnBackUrl: req.url });

    const role = await getUserRoleCached(userId);
    if (role !== "admin") {
      return NextResponse.redirect(new URL("/", req.url));
    }
    // The panel renders without the cookie banner and the four third-party
    // loaders (lib/ad-pixels.ts). Stamped only here, past the role check —
    // nothing is written back, as before: no attribution, no matio_aid.
    return buildBaseResponse(req, { [AD_PIXELS_HEADER]: ADMIN_SURFACE });
  }

  if (isAuthRoute(req)) {
    // Payments off → /subscribe just redirects home at the page level, so
    // don't bounce anonymous visitors through Clerk sign-up first. Fall
    // through to the catch-all cookie capture instead of redirecting here:
    // middleware Set-Cookie survives the page's redirect('/'), so an ad
    // landing on /subscribe still gets its UTM/fbclid persisted.
    if (!paymentsEnabled()) {
      return applyVisitorCookie(req, applyMarketingCookies(req)) ?? undefined;
    }
    // Default the subscribe flow to sign-up rather than sign-in: most
    // visitors who reach /subscribe are first-timers about to create an
    // account, not returning users. Clerk's hosted sign-up page still
    // offers a "Already have an account? Sign in" affordance for the
    // minority case.
    const { userId, redirectToSignUp } = await auth();
    if (!userId) return redirectToSignUp({ returnBackUrl: req.url });
    // Attribution still captured for signed-in /subscribe visits — e.g.
    // a remarketing campaign that links a returning user straight here.
    return applyVisitorCookie(req, applyMarketingCookies(req)) ?? undefined;
  }

  // Catch-all: every other passthrough route captures attribution + _fbc. Ad
  // landings are nearly always /, /shows/*, or /watch/* — anything not
  // gated above. /careers (#376) is stamped for a layout without the Meta
  // Pixel and GA4 until #341, /unsubscribe for one without any third-party
  // tracker (its URL carries the subscriber's address) — lib/ad-pixels.ts;
  // the cookie work — attribution and _fbc under consent, matio_aid — is
  // exactly the same. The banner's POST to /api/consent/attribution (#513)
  // lands here too: that route is empty, and this is what persists the
  // campaign of a page the visitor said «Accept all» on.
  const stamp = trackerStampFor(path);
  const extra: Record<string, string> = stamp
    ? { [AD_PIXELS_HEADER]: stamp }
    : {};
  const res = applyVisitorCookie(req, applyMarketingCookies(req, extra));
  // /unsubscribe also tells the browser to name only the origin as the
  // referrer of whatever it loads next: that next document is not
  // tracker-free, and its trackers and the /api/t beacon read
  // `document.referrer` — which would otherwise be this page's whole URL,
  // address and token included (lib/ad-pixels.ts).
  if (stamp === TRACKERS_OFF) {
    res?.headers.set("Referrer-Policy", TRACKER_FREE_REFERRER_POLICY);
  }
  return res ?? undefined;
}, clerkOptions);

// STAGING LOCK — the outermost layer, ahead of everything above.
//
// Set `STAGING_LOCK_PASSWORD` (bench only, NEVER on production) and the whole
// origin asks for HTTP Basic Auth, plus every response is marked
// `noindex, nofollow`. It sits first on purpose: an anonymous hit must not
// reach the marketing machinery below, or a stray crawler would mint visitor
// cookies — and attribution rows — on the bench.
//
// With the variable unset, the cost of all of this is a single environment
// read: no header parsing, no path matching, no extra allocation, on a file
// that runs for every request. Why the lock lives here at all rather than in
// Vercel's panel is explained in lib/staging-lock.ts.
export default function proxy(req: NextRequest, event: NextFetchEvent) {
  const password = process.env.STAGING_LOCK_PASSWORD;
  if (!password) return handleRequest(req, event);
  return lockedRequest(req, event, password);
}

async function lockedRequest(
  req: NextRequest,
  event: NextFetchEvent,
  password: string,
) {
  const verdict = evaluateStagingLock(
    password,
    req.nextUrl.pathname,
    req.headers.get("authorization"),
  );
  if (verdict === "challenge") return stagingLockChallenge();
  // `?? NextResponse.next()` because a middleware handler may answer with
  // "carry on, nothing to add" — and even that response must carry the robots
  // header while the bench is locked.
  const res = (await handleRequest(req, event)) ?? NextResponse.next();
  res.headers.set(NOINDEX_HEADER, NOINDEX_VALUE);
  return res;
}

// `/api/healthz` (with or without a trailing slash, and nothing else that
// merely starts the same) is left out of BOTH entries (#419): clerkMiddleware
// throws on every request it sees when the Clerk keys are absent — every
// Vercel preview, and the #46 incident — so the health check answered 500
// about Clerk instead of about the build. It needs nothing from this file.
// Consequences, both deliberate: the staging lock never sees it (it was on
// the lock's open list anyway — lib/staging-lock.ts), and healthz no longer
// proves the middleware works, so the release smoke asks /api/v1/config for
// that (.github/workflows/deploy-production.yml).
//
// `/api/readyz` stays IN, on purpose: the production uptime monitor polls it,
// and its walk through this file is what lets the monitor see a middleware
// outage between releases, not only a database one. Pinned by proxy.test.ts.
export const config = {
  matcher: [
    "/((?!_next|ingest|api/healthz/?$|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)((?!/healthz/?$).*)",
  ],
};
