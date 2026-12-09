/** @vitest-environment jsdom */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CONSENT_CHANGED_EVENT,
  CONSENT_VERSION,
  type ConsentRecord,
} from "@/lib/cookie-consent";
import { documentLoadedOn } from "@/lib/test-support/navigation-entry";

// next/script would load the real gtag.js; render it as a plain <script> so
// the test reads what WOULD be injected without executing it.
vi.mock("next/script", () => ({
  default: ({ id, src, children }: { id: string; src?: string; children?: string }) => (
    <script id={id} data-src={src} data-src-preview={children} />
  ),
}));

// The route the App Router reports; a case moves it and re-renders to play a
// client-side navigation.
const nav = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));

// The measurement id is a build-time env read; the kill-switch is recorded.
const ga = vi.hoisted(() => ({ setGaDisabled: vi.fn() }));
vi.mock("@/lib/ga-events", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/ga-events")>();
  return {
    ...mod,
    GA_MEASUREMENT_ID: "G-TEST000000",
    setGaDisabled: ga.setGaDisabled,
  };
});

import { GoogleAnalytics } from "./google-analytics";

const consented: ConsentRecord = { necessary: true, marketing: true, ts: 0, v: CONSENT_VERSION };

let undoLoadedOn: (() => void) | null = null;

afterEach(() => {
  cleanup();
  nav.pathname = "/";
  ga.setGaDisabled.mockReset();
  undoLoadedOn?.();
  undoLoadedOn = null;
  delete window.gtag;
});

function injected() {
  return document.getElementById("ga-gtag-js");
}

function consentChange(marketing: boolean) {
  window.dispatchEvent(
    new CustomEvent(CONSENT_CHANGED_EVENT, { detail: { marketing } }),
  );
}

function fakeGtag() {
  const gtag = vi.fn();
  window.gtag = gtag;
  return gtag;
}

function pageViews(gtag: ReturnType<typeof vi.fn>) {
  return gtag.mock.calls.filter((c) => c[0] === "event" && c[1] === "page_view");
}

describe("GoogleAnalytics — consent gate", () => {
  it("injects nothing without marketing consent, and gtag.js after a consent given this session", () => {
    render(<GoogleAnalytics initialConsent={null} />);
    expect(injected()).toBeNull();
    act(() => consentChange(true));
    expect(injected()?.getAttribute("data-src")).toBe(
      "https://www.googletagmanager.com/gtag/js?id=G-TEST000000",
    );
  });
});

// lib/ad-pixels.ts: a document loaded on /unsubscribe (its URL carries the
// subscriber's address) or an admin page keeps no tracker for its life, even
// when a root-layout refresh mounts this loader in it later; elsewhere nothing
// is sent while the current path is a tracker-free one.
describe("GoogleAnalytics — tracker-free pages", () => {
  it("in a document loaded on /unsubscribe: never injected, the kill-switch never lifted, no page_view", () => {
    undoLoadedOn = documentLoadedOn("https://matio.tv/unsubscribe?e=ZXhhbXBsZQ&t=dummy-token");
    const gtag = fakeGtag();
    nav.pathname = "/";
    const view = render(<GoogleAnalytics initialConsent={consented} />);
    expect(injected()).toBeNull();

    act(() => consentChange(true));
    nav.pathname = "/unsubscribe";
    view.rerender(<GoogleAnalytics initialConsent={consented} />);
    nav.pathname = "/shows/some-show";
    view.rerender(<GoogleAnalytics initialConsent={consented} />);

    expect(injected()).toBeNull();
    expect(pageViews(gtag)).toEqual([]);
    expect(ga.setGaDisabled).not.toHaveBeenCalledWith(false);
  });

  it("on an ordinary page: the config's first page_view is not counted twice; a new path is", () => {
    const gtag = fakeGtag();
    const view = render(<GoogleAnalytics initialConsent={consented} />);
    expect(injected()).not.toBeNull();
    expect(pageViews(gtag)).toEqual([]);

    nav.pathname = "/shows/some-show";
    view.rerender(<GoogleAnalytics initialConsent={consented} />);
    expect(pageViews(gtag)).toHaveLength(1);
    expect(pageViews(gtag)[0][2]).toMatchObject({ page_path: "/shows/some-show" });
    expect(ga.setGaDisabled).not.toHaveBeenCalled();
  });

  it("holds the kill-switch for a client-side stay on a tracker-free page, and lifts it before the way out's page_view", () => {
    const gtag = fakeGtag();
    const order: string[] = [];
    ga.setGaDisabled.mockImplementation((d: boolean) => order.push(`disabled:${d}`));
    gtag.mockImplementation((...args: unknown[]) => {
      if (args[1] === "page_view") order.push("page_view");
    });
    const view = render(<GoogleAnalytics initialConsent={consented} />);

    nav.pathname = "/unsubscribe";
    view.rerender(<GoogleAnalytics initialConsent={consented} />);
    // A consent re-grant there leaves the switch on.
    act(() => consentChange(true));
    expect(order).toEqual(["disabled:true"]);

    nav.pathname = "/";
    view.rerender(<GoogleAnalytics initialConsent={consented} />);
    expect(order).toEqual(["disabled:true", "disabled:false", "page_view"]);
  });

  it("consent given on a tracker-free page injects only on the way out", () => {
    nav.pathname = "/admin/analytics";
    const view = render(<GoogleAnalytics initialConsent={null} />);
    act(() => consentChange(true));
    expect(injected()).toBeNull();

    nav.pathname = "/";
    view.rerender(<GoogleAnalytics initialConsent={null} />);
    expect(injected()).not.toBeNull();
  });

  it("withdrawal anywhere still switches GA off", () => {
    render(<GoogleAnalytics initialConsent={consented} />);
    act(() => consentChange(false));
    expect(ga.setGaDisabled).toHaveBeenCalledWith(true);
  });
});
