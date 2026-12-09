/** @vitest-environment jsdom */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CONSENT_CHANGED_EVENT,
  CONSENT_VERSION,
  type ConsentRecord,
} from "@/lib/cookie-consent";
import { documentLoadedOn } from "@/lib/test-support/navigation-entry";

// next/script would load the real fbevents.js; render it as a plain <script>
// so the test reads what WOULD run without executing it.
vi.mock("next/script", () => ({
  default: ({ id, children }: { id: string; children: string }) => (
    <script id={id} data-src-preview={children} />
  ),
}));

// The route the App Router reports; a case moves it and re-renders to play a
// client-side navigation.
const nav = vi.hoisted(() => ({ pathname: "/watch/some-show" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));

// Two pixels — the primary and one extra — like production
// (NEXT_PUBLIC_META_PIXEL_ID + NEXT_PUBLIC_META_PIXEL_IDS).
vi.mock("@/lib/meta-pixel-events", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/meta-pixel-events")>();
  return { ...mod, META_PIXEL_IDS: ["1110000000000001", "2220000000000002"] };
});

import { MetaPixel } from "./meta-pixel";

const consented: ConsentRecord = { necessary: true, marketing: true, ts: 0, v: CONSENT_VERSION };

function snippet(): string {
  return document.getElementById("meta-pixel-base")?.getAttribute("data-src-preview") ?? "";
}

let undoLoadedOn: (() => void) | null = null;

afterEach(() => {
  cleanup();
  nav.pathname = "/watch/some-show";
  undoLoadedOn?.();
  undoLoadedOn = null;
  delete (window as { fbq?: unknown }).fbq;
});

function consentChange(marketing: boolean) {
  window.dispatchEvent(
    new CustomEvent(CONSENT_CHANGED_EVENT, { detail: { marketing } }),
  );
}

function fakeFbq() {
  const fbq = vi.fn();
  (window as { fbq?: unknown }).fbq = fbq;
  return fbq;
}

describe("MetaPixel — consent gate", () => {
  it("injects nothing without marketing consent", () => {
    render(<MetaPixel initialConsent={null} />);
    expect(document.getElementById("meta-pixel-base")).toBeNull();
    render(
      <MetaPixel initialConsent={{ necessary: true, marketing: false, ts: 0, v: CONSENT_VERSION }} />,
    );
    expect(document.getElementById("meta-pixel-base")).toBeNull();
  });
});

// #466 — no ad event names a video. Meta's automatic configuration is on by
// default and sends events our code never builds: SubscribedButtonClick with
// the clicked button's text (an episode title in the /watch episodes overlay,
// a fork option's label) and Microdata with the page's title / OpenGraph /
// JSON-LD (the show on /shows/<slug>). It is switched off in the snippet, for
// every pixel, above that pixel's init.
describe("MetaPixel — automatic configuration off (#466)", () => {
  it("switches autoConfig off for every pixel, before that pixel's init", () => {
    render(<MetaPixel initialConsent={consented} />);
    const src = snippet();
    for (const id of ["1110000000000001", "2220000000000002"]) {
      const off = src.indexOf(`fbq('set', 'autoConfig', false, '${id}');`);
      const init = src.indexOf(`fbq('init', '${id}');`);
      expect(off, id).toBeGreaterThan(-1);
      expect(init, id).toBeGreaterThan(off);
    }
  });

  it("never initialises a pixel that kept automatic configuration", () => {
    render(<MetaPixel initialConsent={consented} />);
    const src = snippet();
    const inits = [...src.matchAll(/fbq\('init', '(\d+)'\);/g)].map((m) => m[1]);
    const offs = [...src.matchAll(/fbq\('set', 'autoConfig', false, '(\d+)'\);/g)].map(
      (m) => m[1],
    );
    expect(inits).toEqual(["1110000000000001", "2220000000000002"]);
    expect(offs).toEqual(inits);
    // The first PageView goes out only after every pixel is configured.
    expect(src.indexOf("fbq('track', 'PageView');")).toBeGreaterThan(
      src.lastIndexOf("fbq('init',"),
    );
  });
});

// lib/ad-pixels.ts: a document loaded on /unsubscribe (its URL carries the
// subscriber's address) or an admin page keeps no tracker for its life, even
// when a root-layout refresh mounts this loader in it later; elsewhere nothing
// is sent while the current path is a tracker-free one.
describe("MetaPixel — tracker-free pages", () => {
  const UNSUBSCRIBE = "https://matio.tv/unsubscribe?e=ZXhhbXBsZQ&t=dummy-token";

  it("in a document loaded on /unsubscribe: never injected, never granted, nothing sent", () => {
    undoLoadedOn = documentLoadedOn(UNSUBSCRIBE);
    const fbq = fakeFbq();
    // Mounted late, on an ordinary page, with consent — the refresh case.
    nav.pathname = "/";
    const view = render(<MetaPixel initialConsent={consented} />);
    expect(document.getElementById("meta-pixel-base")).toBeNull();

    act(() => consentChange(true));
    nav.pathname = "/unsubscribe"; // Back: a client-side navigation
    view.rerender(<MetaPixel initialConsent={consented} />);
    nav.pathname = "/shows/some-show";
    view.rerender(<MetaPixel initialConsent={consented} />);

    expect(document.getElementById("meta-pixel-base")).toBeNull();
    expect(fbq).not.toHaveBeenCalledWith("track", expect.anything());
    expect(fbq).not.toHaveBeenCalledWith("consent", "grant");
  });

  it("on an ordinary page: injected, and the snippet's own PageView is not counted twice", () => {
    const fbq = fakeFbq();
    nav.pathname = "/";
    const view = render(<MetaPixel initialConsent={consented} />);
    expect(snippet()).toContain("fbq('track', 'PageView');");
    expect(fbq).not.toHaveBeenCalled();

    nav.pathname = "/shows/some-show";
    view.rerender(<MetaPixel initialConsent={consented} />);
    expect(fbq.mock.calls).toEqual([["track", "PageView"]]);
  });

  it("revokes for a client-side stay on a tracker-free page, sends no PageView there, grants and counts the way out", () => {
    const fbq = fakeFbq();
    nav.pathname = "/";
    const view = render(<MetaPixel initialConsent={consented} />);

    nav.pathname = "/admin/careers/abc";
    view.rerender(<MetaPixel initialConsent={consented} />);
    nav.pathname = "/unsubscribe";
    view.rerender(<MetaPixel initialConsent={consented} />);
    // A consent re-grant there does not lift the revoke.
    act(() => consentChange(true));
    expect(fbq.mock.calls).toEqual([["consent", "revoke"]]);

    nav.pathname = "/";
    view.rerender(<MetaPixel initialConsent={consented} />);
    expect(fbq.mock.calls).toEqual([
      ["consent", "revoke"],
      ["consent", "grant"],
      ["track", "PageView"],
    ]);
  });

  it("consent given on a tracker-free page injects only on the way out, with the snippet's one PageView", () => {
    const fbq = fakeFbq();
    nav.pathname = "/admin";
    const view = render(<MetaPixel initialConsent={null} />);
    act(() => consentChange(true));
    expect(document.getElementById("meta-pixel-base")).toBeNull();

    nav.pathname = "/";
    view.rerender(<MetaPixel initialConsent={null} />);
    expect(document.getElementById("meta-pixel-base")).not.toBeNull();
    expect(fbq).not.toHaveBeenCalledWith("track", "PageView");
  });
});
