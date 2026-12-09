import { readdirSync, readFileSync } from "node:fs";

import { buildCustomRoute } from "next/dist/lib/build-custom-route";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { describe, expect, it } from "vitest";

import nextConfig from "../next.config";
import { TRACKER_FREE_REFERRER_POLICY } from "./ad-pixels";
import {
  DEFAULT_REFERRER_POLICY,
  FRAME_ANCESTORS_CSP,
  PERMISSIONS_POLICY,
  POSTHOG_APP_ORIGIN,
  securityHeaderRoutes,
  type HeaderRoute,
} from "./security-headers";

// #524 — the baseline security headers. The rules are matched here the way
// Next matches them: through its own `buildCustomRoute`, the compiler that
// turns next.config.ts → headers() into the routes manifest Vercel serves.

function matches(route: HeaderRoute, path: string): boolean {
  const { regex } = buildCustomRoute("header", route);
  return new RegExp(regex).test(path);
}

// What a response on `path` gets from the config, key → value, later rules
// overriding earlier ones (Next's documented "last header key wins").
function headersFor(routes: HeaderRoute[], path: string) {
  const out: Record<string, string> = {};
  for (const route of routes) {
    if (!matches(route, path)) continue;
    for (const { key, value } of route.headers) out[key.toLowerCase()] = value;
  }
  return out;
}

// Pages, the API (in and outside proxy.ts's matcher), public/ files, Next's
// own assets, the PostHog rewrite, the OG image route.
const EVERY_KIND_OF_PATH = [
  "/",
  "/shows/the-scarlet-oath",
  "/shows/the-scarlet-oath/opengraph-image",
  "/watch/the-scarlet-oath",
  "/checkout",
  "/welcome",
  "/admin",
  "/admin/shows/7d0c2f1e-0000-4000-8000-000000000000",
  "/terms",
  "/api/healthz",
  "/api/playback-token",
  "/api/v1/config",
  "/api/webhooks/stripe",
  "/shows/quedate-conmigo-poster.jpg",
  "/press/matio-press-kit.zip",
  "/llms.txt",
  "/_next/static/chunks/main.js",
  "/ingest/static/array.js",
];

describe("next.config.ts serves the security headers", () => {
  it("drops X-Powered-By", () => {
    expect(nextConfig.poweredByHeader).toBe(false);
  });

  it("headers() returns exactly the shared list", async () => {
    expect(nextConfig.headers).toBeTypeOf("function");
    expect(await nextConfig.headers!()).toEqual(securityHeaderRoutes());
  });

  it("every rule compiles under Next's route compiler", () => {
    for (const route of securityHeaderRoutes()) {
      expect(() => buildCustomRoute("header", route)).not.toThrow();
    }
  });
});

describe("every response carries the baseline", () => {
  it.each(EVERY_KIND_OF_PATH)("%s", (path) => {
    expect(headersFor(securityHeaderRoutes(), path)).toEqual({
      "content-security-policy": FRAME_ANCESTORS_CSP,
      "x-content-type-options": "nosniff",
      "permissions-policy": PERMISSIONS_POLICY,
      "referrer-policy": DEFAULT_REFERRER_POLICY,
    });
  });
});

describe("framing", () => {
  it("only our own origin and the PostHog EU app may frame the site", () => {
    expect(FRAME_ANCESTORS_CSP).toBe(
      "frame-ancestors 'self' https://eu.posthog.com",
    );
    expect(POSTHOG_APP_ORIGIN).toBe("https://eu.posthog.com");
  });

  it("the CSP holds frame-ancestors and nothing else", () => {
    const directives = FRAME_ANCESTORS_CSP.split(";")
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => d.split(/\s+/)[0]);
    expect(directives).toEqual(["frame-ancestors"]);
  });

  it("no X-Frame-Options, which cannot allow the PostHog viewer", () => {
    for (const path of EVERY_KIND_OF_PATH) {
      expect(headersFor(securityHeaderRoutes(), path)).not.toHaveProperty(
        "x-frame-options",
      );
    }
  });
});

describe("Permissions-Policy", () => {
  it("denies the features the site never uses", () => {
    expect(PERMISSIONS_POLICY).toBe(
      "camera=(), microphone=(), geolocation=(), usb=(), serial=(), hid=(), midi=()",
    );
  });

  // The watch player and the hero (fullscreen, PiP, autoplay, EME), Stripe's
  // Embedded Checkout and wallet button (payment), Clerk passkeys.
  it.each([
    "payment",
    "fullscreen",
    "picture-in-picture",
    "autoplay",
    "encrypted-media",
    "publickey-credentials-get",
    "publickey-credentials-create",
    "screen-wake-lock",
  ])("never touches %s", (feature) => {
    const named = PERMISSIONS_POLICY.split(",").map(
      (entry) => entry.trim().split("=")[0],
    );
    expect(named).not.toContain(feature);
  });
});

describe("Referrer-Policy leaves /unsubscribe to proxy.ts", () => {
  it.each(["/unsubscribe", "/unsubscribe/"])(
    "%s gets no Referrer-Policy from the config",
    (path) => {
      const headers = headersFor(securityHeaderRoutes(), path);
      expect(headers).not.toHaveProperty("referrer-policy");
      // …but everything else of the baseline.
      expect(headers["content-security-policy"]).toBe(FRAME_ANCESTORS_CSP);
      expect(headers["x-content-type-options"]).toBe("nosniff");
      expect(headers["permissions-policy"]).toBe(PERMISSIONS_POLICY);
    },
  );

  it.each([
    "/unsubscribex",
    "/unsubscribe/extra",
    "/api/email/unsubscribe",
    "/x/unsubscribe",
  ])("%s keeps the site-wide policy", (path) => {
    expect(headersFor(securityHeaderRoutes(), path)["referrer-policy"]).toBe(
      DEFAULT_REFERRER_POLICY,
    );
  });

  it("the site-wide value is the browser default and differs from the page's own", () => {
    expect(DEFAULT_REFERRER_POLICY).toBe("strict-origin-when-cross-origin");
    expect(TRACKER_FREE_REFERRER_POLICY).toBe("strict-origin");
  });
});

// vercel.json's one-year cache rule is meant for the image files in
// public/shows. Vercel compiles `source` with path-to-regexp 6 (strict,
// case-sensitive, `/` delimiter) — Next ships the same compiler.
describe("vercel.json long-caches the /shows artwork files only", () => {
  const vercel = JSON.parse(readFileSync("vercel.json", "utf8")) as {
    headers: { source: string; headers: HeaderRoute["headers"] }[];
  };
  const cacheRules = vercel.headers.filter((rule) =>
    rule.headers.some((h) => h.key.toLowerCase() === "cache-control"),
  );
  const cached = (path: string) =>
    cacheRules.some((rule) =>
      Boolean(getPathMatch(rule.source, { strict: true, sensitive: true })(path)),
    );

  it("has exactly one cache rule, a year long", () => {
    expect(cacheRules).toHaveLength(1);
    expect(cacheRules[0].headers).toEqual([
      { key: "Cache-Control", value: "public, max-age=31536000" },
    ]);
  });

  it.each(readdirSync("public/shows"))("covers public/shows/%s", (file) => {
    expect(cached(`/shows/${file}`)).toBe(true);
  });

  it.each([
    "/shows/the-scarlet-oath",
    "/shows/the-scarlet-oa..",
    "/shows/the-scarlet-oath/opengraph-image",
    "/shows/x/opengraph-image.png",
    "/shows",
    "/watch/quedate-conmigo-poster.jpg",
  ])("leaves %s to the response's own Cache-Control", (path) => {
    expect(cached(path)).toBe(false);
  });
});
