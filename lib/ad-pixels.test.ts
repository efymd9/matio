import { afterEach, describe, expect, it } from "vitest";

import { documentLoadedOn } from "@/lib/test-support/navigation-entry";
import {
  AD_PIXELS_OFF,
  ADMIN_SURFACE,
  documentBornTrackerFree,
  isAdminPath,
  isTrackerFreePath,
  isTrackerFreeUrl,
  layoutLoadersFor,
  TRACKERS_OFF,
  trackerStampFor,
} from "./ad-pixels";

// Which pages go without which of the root layout's loaders. The wiring —
// proxy.ts stamping the request, the layout reading it — is proved in
// proxy.test.ts and app/layout.test.tsx; this is the rule itself.

describe("trackerStampFor — the stamp proxy.ts puts on a public page", () => {
  it("/careers: the Meta Pixel and GA4 off (#376, until #341)", () => {
    expect(trackerStampFor("/careers")).toBe(AD_PIXELS_OFF);
  });

  it("/unsubscribe: every third-party tracker off — its URL carries the subscriber's address", () => {
    expect(trackerStampFor("/unsubscribe")).toBe(TRACKERS_OFF);
  });

  it("treats one trailing slash as the same page — the site serves /careers/ without a redirect", () => {
    expect(trackerStampFor("/careers/")).toBe(AD_PIXELS_OFF);
    expect(trackerStampFor("/unsubscribe/")).toBe(TRACKERS_OFF);
  });

  it("stamps nothing else — not a deeper path, a look-alike or a second slash", () => {
    for (const path of [
      "/",
      "/ideas",
      "/careers/ai-creator",
      "/careersx",
      "/careers//",
      "/unsubscribe/x",
      "/api/email/unsubscribe",
      "/admin",
    ]) {
      expect(trackerStampFor(path), path).toBeNull();
    }
  });
});

describe("layoutLoadersFor — what the root layout mounts", () => {
  it("mounts everything without a stamp, or with a value it does not know", () => {
    for (const stamp of [null, "", "1", "OFF", "Admin"]) {
      expect(layoutLoadersFor(stamp), String(stamp)).toEqual({
        cookieBanner: true,
        metaPixel: true,
        googleAnalytics: true,
        posthog: true,
        openaiPixel: true,
      });
    }
  });

  it("off: no Meta Pixel and no GA4 — consent, PostHog and the ChatGPT Ads pixel stay", () => {
    expect(layoutLoadersFor(AD_PIXELS_OFF)).toEqual({
      cookieBanner: true,
      metaPixel: false,
      googleAnalytics: false,
      posthog: true,
      openaiPixel: true,
    });
  });

  it("trackers-off: none of the four trackers — the banner stays", () => {
    expect(layoutLoadersFor(TRACKERS_OFF)).toEqual({
      cookieBanner: true,
      metaPixel: false,
      googleAnalytics: false,
      posthog: false,
      openaiPixel: false,
    });
  });

  it("admin: none of the four and no banner", () => {
    expect(layoutLoadersFor(ADMIN_SURFACE)).toEqual({
      cookieBanner: false,
      metaPixel: false,
      googleAnalytics: false,
      posthog: false,
      openaiPixel: false,
    });
  });
});

describe("isAdminPath", () => {
  it("is /admin and everything under it", () => {
    for (const path of ["/admin", "/admin/", "/admin/careers/abc", "/admin/analytics/sessions"]) {
      expect(isAdminPath(path), path).toBe(true);
    }
  });

  it("is not a path that merely starts with the same letters, nor no path at all", () => {
    for (const path of ["/", "/administrator", "/adminx", "/careers", "/es/admin", null, undefined]) {
      expect(isAdminPath(path), String(path)).toBe(false);
    }
  });
});

describe("isTrackerFreePath — the one rule the stamp and the loaders share", () => {
  it("is every public page stamped trackers-off, and the admin panel", () => {
    for (const path of ["/unsubscribe", "/unsubscribe/", "/admin", "/admin/careers/abc"]) {
      expect(isTrackerFreePath(path), path).toBe(true);
    }
  });

  it("agrees with trackerStampFor on every public path", () => {
    for (const path of [
      "/",
      "/unsubscribe",
      "/unsubscribe/",
      "/unsubscribe/x",
      "/careers",
      "/ideas",
      "/api/email/unsubscribe",
    ]) {
      expect(isTrackerFreePath(path), path).toBe(trackerStampFor(path) === TRACKERS_OFF);
    }
  });

  it("is false for no path, a look-alike, and a page that only drops the ad pixels", () => {
    for (const path of [null, undefined, "", "/administrator", "/unsubscribed", "/careers"]) {
      expect(isTrackerFreePath(path), String(path)).toBe(false);
    }
  });
});

describe("isTrackerFreeUrl", () => {
  it("reads the path of an absolute URL, whatever its query", () => {
    expect(isTrackerFreeUrl("https://matio.tv/unsubscribe?e=ZXhhbXBsZQ&t=dummy")).toBe(true);
    expect(isTrackerFreeUrl("https://matio.tv/admin/ideas/1")).toBe(true);
    expect(isTrackerFreeUrl("https://matio.tv/?next=/unsubscribe")).toBe(false);
  });

  it("is false for anything that is not an absolute URL", () => {
    for (const value of [undefined, null, 42, "", "/unsubscribe", "not a url"]) {
      expect(isTrackerFreeUrl(value), String(value)).toBe(false);
    }
  });
  it("with an origin, only a URL on that origin can be tracker-free", () => {
    const origin = "https://matio.tv";
    expect(isTrackerFreeUrl("https://matio.tv/admin/ideas/1", origin)).toBe(true);
    expect(isTrackerFreeUrl("https://partner.example/admin/campaigns/42", origin)).toBe(false);
    expect(isTrackerFreeUrl("https://www.matio.tv/unsubscribe?e=x", origin)).toBe(false);
    expect(isTrackerFreeUrl("not a url", origin)).toBe(false);
  });
});

describe("documentBornTrackerFree — the URL the document was loaded on", () => {
  let undo: (() => void) | null = null;
  afterEach(() => {
    undo?.();
    undo = null;
  });

  it("is true for a document loaded on /unsubscribe or an admin page", () => {
    undo = documentLoadedOn("https://matio.tv/unsubscribe?e=ZXhhbXBsZQ&t=dummy");
    expect(documentBornTrackerFree()).toBe(true);
    undo();
    undo = documentLoadedOn("https://matio.tv/admin");
    expect(documentBornTrackerFree()).toBe(true);
  });

  it("is false for a document loaded on an ordinary page, or with no navigation entry", () => {
    undo = documentLoadedOn("https://matio.tv/shows/some-show");
    expect(documentBornTrackerFree()).toBe(false);
    undo();
    Object.defineProperty(performance, "getEntriesByType", {
      configurable: true,
      value: () => [],
    });
    expect(documentBornTrackerFree()).toBe(false);
  });

  it("is false where the Navigation Timing API is missing", () => {
    Object.defineProperty(performance, "getEntriesByType", {
      configurable: true,
      value: undefined,
    });
    undo = () => {
      delete (performance as { getEntriesByType?: unknown }).getEntriesByType;
    };
    expect(documentBornTrackerFree()).toBe(false);
  });
});
