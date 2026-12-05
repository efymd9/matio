import { describe, expect, it } from "vitest";
import {
  AD_PIXELS_OFF,
  ADMIN_SURFACE,
  isAdminPath,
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
