/** @vitest-environment jsdom */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CONSENT_CHANGED_EVENT,
  CONSENT_VERSION,
  type ConsentRecord,
} from "@/lib/cookie-consent";
import { documentLoadedOn } from "@/lib/test-support/navigation-entry";

// next/script would try to load the real SDK; render it as a plain <script>
// so the test can inspect what WOULD be injected without executing it.
vi.mock("next/script", () => ({
  default: ({ id, children }: { id: string; children: string }) => (
    <script id={id} data-src-preview={children} />
  ),
}));

const nav = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));

vi.mock("@/lib/openai-pixel-events", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/openai-pixel-events")>();
  return { ...mod, OPENAI_PIXEL_ID: "pix_test_123" };
});

import { OpenAIPixel } from "./openai-pixel";

const consented: ConsentRecord = { necessary: true, marketing: true, ts: 0, v: CONSENT_VERSION };
const declined: ConsentRecord = { necessary: true, marketing: false, ts: 0, v: CONSENT_VERSION };

function injected() {
  return document.getElementById("openai-pixel-base");
}

function consentChange(marketing: boolean) {
  window.dispatchEvent(
    new CustomEvent(CONSENT_CHANGED_EVENT, { detail: { marketing } }),
  );
}

beforeEach(() => {
  nav.pathname = "/";
});

let undoLoadedOn: (() => void) | null = null;

afterEach(() => {
  cleanup();
  undoLoadedOn?.();
  undoLoadedOn = null;
  delete window.oaiq;
  delete window.__oaiqReady;
});

describe("OpenAIPixel — consent gate", () => {
  it("injects nothing without marketing consent", () => {
    render(<OpenAIPixel initialConsent={declined} />);
    expect(injected()).toBeNull();
    render(<OpenAIPixel initialConsent={null} />);
    expect(injected()).toBeNull();
  });

  it("injects the SDK snippet with the pixel id for an already-consented visitor", () => {
    render(<OpenAIPixel initialConsent={consented} />);
    const tag = injected();
    expect(tag).not.toBeNull();
    const src = tag!.getAttribute("data-src-preview") ?? "";
    expect(src).toContain("bzrcdn.openai.com/sdk/oaiq.min.js");
    expect(src).toContain('pixelId:"pix_test_123"');
    // debug is decided at build time from NODE_ENV (Vite inlines it, so the
    // value here follows the test runner's mode); what matters is that it is
    // always a boolean literal, never left to the SDK's default.
    expect(src).toMatch(/debug:(true|false)\}/);
  });

  it("re-grants the SDK's persisted consent BEFORE the first measure", () => {
    // The SDK remembers a denial for 30 days and re-reads it on every load.
    // Without an explicit consent(true) between init and measure, a visitor
    // who once withdrew and later re-accepted gets a loaded-but-mute pixel.
    // Order matters: consent after measure loses the first page_viewed.
    render(<OpenAIPixel initialConsent={consented} />);
    const src = injected()!.getAttribute("data-src-preview") ?? "";
    const init = src.indexOf('oaiq("init"');
    const consent = src.indexOf('oaiq("consent",true)');
    const measure = src.indexOf('oaiq("measure"');
    expect(init).toBeGreaterThan(-1);
    expect(consent).toBeGreaterThan(init);
    expect(measure).toBeGreaterThan(consent);
  });

  it("injects after a consent decision made this session", () => {
    render(<OpenAIPixel initialConsent={null} />);
    expect(injected()).toBeNull();
    act(() => consentChange(true));
    expect(injected()).not.toBeNull();
  });

  it("flips the SDK's consent switch off on withdrawal and back on re-grant", () => {
    const oaiq = vi.fn();
    window.oaiq = oaiq as unknown as NonNullable<typeof window.oaiq>;
    render(<OpenAIPixel initialConsent={consented} />);
    act(() => consentChange(false));
    expect(oaiq).toHaveBeenCalledWith("consent", false);
    act(() => consentChange(true));
    expect(oaiq).toHaveBeenCalledWith("consent", true);
  });
});

describe("OpenAIPixel — page_viewed on navigation", () => {
  it("measures a new path once, but not the first page (the snippet did)", () => {
    const oaiq = vi.fn();
    window.oaiq = oaiq as unknown as NonNullable<typeof window.oaiq>;
    const view = render(<OpenAIPixel initialConsent={consented} />);
    expect(oaiq).not.toHaveBeenCalledWith("measure", "page_viewed", {
      type: "contents",
    });

    nav.pathname = "/shows/the-scarlet-oath";
    view.rerender(<OpenAIPixel initialConsent={consented} />);
    expect(oaiq).toHaveBeenCalledWith("measure", "page_viewed", {
      type: "contents",
    });
    expect(oaiq).toHaveBeenCalledTimes(1);

    // Same path re-rendered → no double count.
    view.rerender(<OpenAIPixel initialConsent={consented} />);
    expect(oaiq).toHaveBeenCalledTimes(1);
  });

  it("stops measuring navigations after consent is withdrawn", () => {
    const oaiq = vi.fn();
    window.oaiq = oaiq as unknown as NonNullable<typeof window.oaiq>;
    const view = render(<OpenAIPixel initialConsent={consented} />);
    act(() => consentChange(false));
    oaiq.mockClear();
    nav.pathname = "/about";
    view.rerender(<OpenAIPixel initialConsent={consented} />);
    expect(oaiq).not.toHaveBeenCalledWith(
      "measure",
      "page_viewed",
      expect.anything(),
    );
  });
});

// lib/ad-pixels.ts: a document loaded on /unsubscribe (its URL carries the
// subscriber's address) or an admin page keeps no tracker for its life, even
// when a root-layout refresh mounts this loader in it later; elsewhere nothing
// is sent while the current path is a tracker-free one.
describe("OpenAIPixel — tracker-free pages", () => {
  it("in a document loaded on /unsubscribe: never injected, consent never lifted, nothing measured", () => {
    undoLoadedOn = documentLoadedOn("https://matio.tv/unsubscribe?e=ZXhhbXBsZQ&t=dummy-token");
    const oaiq = vi.fn();
    window.oaiq = oaiq as unknown as NonNullable<typeof window.oaiq>;
    const view = render(<OpenAIPixel initialConsent={consented} />);
    expect(injected()).toBeNull();

    act(() => consentChange(true));
    nav.pathname = "/unsubscribe";
    view.rerender(<OpenAIPixel initialConsent={consented} />);
    nav.pathname = "/about";
    view.rerender(<OpenAIPixel initialConsent={consented} />);

    expect(injected()).toBeNull();
    expect(oaiq).not.toHaveBeenCalled();
  });

  it("switches off for a client-side stay on a tracker-free page and back on before the way out's page_viewed", () => {
    const oaiq = vi.fn();
    window.oaiq = oaiq as unknown as NonNullable<typeof window.oaiq>;
    const view = render(<OpenAIPixel initialConsent={consented} />);

    nav.pathname = "/admin/careers/abc";
    view.rerender(<OpenAIPixel initialConsent={consented} />);
    act(() => consentChange(true));
    expect(oaiq.mock.calls).toEqual([["consent", false]]);

    nav.pathname = "/";
    view.rerender(<OpenAIPixel initialConsent={consented} />);
    expect(oaiq.mock.calls).toEqual([
      ["consent", false],
      ["consent", true],
      ["measure", "page_viewed", { type: "contents" }],
    ]);
  });

  it("consent given on a tracker-free page injects only on the way out, measuring nothing twice", () => {
    const oaiq = vi.fn();
    window.oaiq = oaiq as unknown as NonNullable<typeof window.oaiq>;
    nav.pathname = "/unsubscribe";
    const view = render(<OpenAIPixel initialConsent={null} />);
    act(() => consentChange(true));
    expect(injected()).toBeNull();

    nav.pathname = "/";
    view.rerender(<OpenAIPixel initialConsent={null} />);
    expect(injected()).not.toBeNull();
    expect(oaiq).not.toHaveBeenCalledWith("measure", "page_viewed", expect.anything());
  });
});
