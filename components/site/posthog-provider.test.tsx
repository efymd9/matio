/**
 * @vitest-environment jsdom
 * @vitest-environment-options { "url": "https://matio.tv/" }
 */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CONSENT_VERSION, type ConsentRecord } from "@/lib/cookie-consent";
import { documentLoadedOn } from "@/lib/test-support/navigation-entry";

// The provider dynamic-imports posthog-js after consent; the mock records the
// init call so the suite can read the options the real SDK would receive,
// and counts how many times the provider took the SDK out of the chunk (once
// per import it asked for).
const ph = vi.hoisted(() => ({ init: vi.fn(), imports: 0 }));
vi.mock("posthog-js", () => ({
  get default() {
    ph.imports += 1;
    return ph;
  },
}));

// The route the App Router reports; a case moves it and re-renders to play a
// client-side navigation.
const nav = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));
// Signed out unless a case signs in. The Clerk user always HAS an address —
// what is pinned below is that the provider never hands it to PostHog.
const clerk = vi.hoisted(() => ({
  isSignedIn: false as boolean,
  userId: null as string | null,
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ isSignedIn: clerk.isSignedIn, userId: clerk.userId }),
  useUser: () => ({
    user: { primaryEmailAddress: { emailAddress: "viewer@example.invalid" } },
  }),
}));

// POSTHOG_KEY is a module-level env read — pinned here so the init path runs
// the same way locally (.env.local may hold a key) and in CI (it holds none).
vi.mock("@/lib/posthog-events", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/posthog-events")>();
  return { ...mod, POSTHOG_KEY: "phc_test_dummy" };
});

import { PostHogProvider } from "./posthog-provider";

const consented: ConsentRecord = {
  necessary: true,
  marketing: true,
  ts: 0,
  v: CONSENT_VERSION,
};

afterEach(() => {
  cleanup();
  ph.init.mockReset();
  ph.imports = 0;
  clerk.isSignedIn = false;
  clerk.userId = null;
  nav.pathname = "/";
  window.history.replaceState(null, "", "/");
  delete (window as { posthog?: unknown }).posthog;
});

async function initOptions(): Promise<Record<string, unknown>> {
  render(<PostHogProvider initialConsent={consented} />);
  await waitFor(() => expect(ph.init).toHaveBeenCalledTimes(1));
  const [key, options] = ph.init.mock.calls[0];
  expect(key).toBe("phc_test_dummy");
  return options as Record<string, unknown>;
}

describe("PostHogProvider — init options", () => {
  it("turns feature flags off, so no /flags request carries the visitor's ids (#295)", async () => {
    const options = await initOptions();
    expect(options.advanced_disable_feature_flags).toBe(true);
  });

  it("keeps remote config: neither advanced_disable_flags nor its deprecated alias is set", async () => {
    // Both would also switch off remote config, and with it the session
    // replay and heatmaps enabled below.
    const options = await initOptions();
    expect(options.advanced_disable_flags).toBeUndefined();
    expect(options.advanced_disable_decide).toBeUndefined();
    expect(options.disable_session_recording).toBe(false);
    expect(options.enable_heatmaps).toBe(true);
  });
});

// #445 — the site is English-only, so the language super-properties are gone;
// posthog-js persists super-properties, so the stale ones a returning browser
// still holds are dropped before the first event.
describe("PostHogProvider — no language super-properties", () => {
  it("unregisters locale / locale_source on load, registers nothing, then sends the first $pageview", async () => {
    const options = await initOptions();
    const calls: string[] = [];
    const sdk = {
      unregister: vi.fn((p: string) => calls.push(`unregister:${p}`)),
      register: vi.fn(() => calls.push("register")),
      capture: vi.fn((e: string) => calls.push(`capture:${e}`)),
      opt_out_capturing: vi.fn(),
    };

    await act(async () => {
      (options.loaded as (instance: typeof sdk) => void)(sdk);
    });

    expect(sdk.register).not.toHaveBeenCalled();
    expect(calls).toEqual([
      "unregister:locale",
      "unregister:locale_source",
      "capture:$pageview",
    ]);
  });
});

// #466 — the person PostHog keeps is the Clerk id and nothing else: identify()
// gets no person properties, so no email address reaches the processor.
describe("PostHogProvider — identify sends the id only", () => {
  it("identifies a signed-in viewer by the Clerk id, with no email or other property", async () => {
    clerk.isSignedIn = true;
    clerk.userId = "user_1";
    const options = await initOptions();
    const sdk = {
      identify: vi.fn(),
      unregister: vi.fn(),
      register: vi.fn(),
      capture: vi.fn(),
      reset: vi.fn(),
      opt_out_capturing: vi.fn(),
    };

    await act(async () => {
      (options.loaded as (instance: typeof sdk) => void)(sdk);
    });

    await waitFor(() => expect(sdk.identify).toHaveBeenCalledTimes(1));
    expect(sdk.identify.mock.calls[0]).toEqual(["user_1"]);
    expect(JSON.stringify(sdk.identify.mock.calls)).not.toContain("@");
    expect(sdk.register).not.toHaveBeenCalled();
  });
});

// The admin panel is no audience (lib/ad-pixels.ts). The layout mounts no
// PostHog on an admin document; what is proved here is the second line, for
// a public document that reaches /admin by a client-side navigation: the SDK
// never starts there, sends no $pageview for an admin screen, pauses session
// replay while the visitor is there, and drops whatever an admin screen
// produced from what it sends.

// Moves the App Router (and the address bar) to `path` and re-renders.
function navigate(
  rerender: (ui: React.ReactElement) => void,
  path: string,
) {
  nav.pathname = path;
  window.history.replaceState(null, "", path);
  rerender(<PostHogProvider initialConsent={consented} />);
}

// Long enough for the mocked dynamic import to land and init to run, had the
// provider asked for it.
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });

function fakeSdk() {
  return {
    capture: vi.fn(),
    identify: vi.fn(),
    register: vi.fn(),
    unregister: vi.fn(),
    reset: vi.fn(),
    opt_in_capturing: vi.fn(),
    opt_out_capturing: vi.fn(),
    stopSessionRecording: vi.fn(),
    startSessionRecording: vi.fn(),
  };
}

describe("PostHogProvider — the SDK never starts on an admin screen", () => {
  it("does not even import the SDK while the visitor is on /admin, and starts on the way out", async () => {
    nav.pathname = "/admin/careers/abc";
    window.history.replaceState(null, "", "/admin/careers/abc");
    const { rerender } = render(<PostHogProvider initialConsent={consented} />);

    await settle();
    expect(ph.imports).toBe(0);
    expect(ph.init).not.toHaveBeenCalled();

    navigate(rerender, "/");
    await waitFor(() => expect(ph.init).toHaveBeenCalledTimes(1));
    expect(ph.imports).toBe(1);
  });

  it("an import that lands after a navigation into /admin does not initialise; leaving does", async () => {
    // On a public page the chunk is requested; the navigation lands first.
    const { rerender } = render(<PostHogProvider initialConsent={consented} />);
    navigate(rerender, "/admin");

    await settle();
    expect(ph.init).not.toHaveBeenCalled();

    navigate(rerender, "/");
    await waitFor(() => expect(ph.init).toHaveBeenCalledTimes(1));
  });
});

describe("PostHogProvider — a client-side visit to /admin from a public page", () => {
  async function loadedOnHome() {
    const view = render(<PostHogProvider initialConsent={consented} />);
    await waitFor(() => expect(ph.init).toHaveBeenCalledTimes(1));
    const options = ph.init.mock.calls[0][1] as Record<string, unknown>;
    const sdk = fakeSdk();
    await act(async () => {
      (options.loaded as (instance: typeof sdk) => void)(sdk);
    });
    return { sdk, rerender: view.rerender };
  }

  it("sends no $pageview for an admin screen, and counts the way back out as a new page", async () => {
    const { sdk, rerender } = await loadedOnHome();
    expect(sdk.capture.mock.calls).toEqual([["$pageview"]]);

    navigate(rerender, "/shows/some-show");
    expect(sdk.capture).toHaveBeenCalledTimes(2);

    navigate(rerender, "/admin/careers/abc");
    navigate(rerender, "/admin/ideas/xyz");
    expect(sdk.capture).toHaveBeenCalledTimes(2);

    // Back to the very page the visitor left: it counts only because the
    // admin path was recorded in between — unrecorded, this would look like
    // the same page as before and send nothing.
    navigate(rerender, "/shows/some-show");
    expect(sdk.capture.mock.calls).toEqual([["$pageview"], ["$pageview"], ["$pageview"]]);
  });

  it("pauses session replay for the whole stay and resumes it, with no override, on the way out", async () => {
    const { sdk, rerender } = await loadedOnHome();

    // A public page never touches it.
    navigate(rerender, "/shows/some-show");
    expect(sdk.stopSessionRecording).not.toHaveBeenCalled();

    navigate(rerender, "/admin/careers/abc");
    expect(sdk.stopSessionRecording).toHaveBeenCalledTimes(1);
    expect(sdk.startSessionRecording).not.toHaveBeenCalled();

    // Moving between admin screens keeps it paused — no second stop, no start.
    navigate(rerender, "/admin/analytics");
    expect(sdk.stopSessionRecording).toHaveBeenCalledTimes(1);
    expect(sdk.startSessionRecording).not.toHaveBeenCalled();

    navigate(rerender, "/");
    // No argument: `true` or `{ sampling: true }` would override the
    // project's sampling and triggers.
    expect(sdk.startSessionRecording.mock.calls).toEqual([[]]);
    expect(sdk.stopSessionRecording).toHaveBeenCalledTimes(1);
  });
});

describe("PostHogProvider — before_send drops what an admin screen produced", () => {
  type BeforeSend = (event: unknown) => unknown;
  async function beforeSend(): Promise<BeforeSend> {
    const options = await initOptions();
    return options.before_send as BeforeSend;
  }
  const ADMIN = "https://matio.tv/admin/careers/abc";

  it("drops any event captured on an admin screen", async () => {
    const send = await beforeSend();

    for (const name of ["$pageview", "$pageleave", "$$heatmap", "show_viewed"]) {
      expect(send({ event: name, properties: { $current_url: ADMIN } }), name).toBeNull();
    }
    expect(
      send({ event: "$pageleave", properties: { $current_url: "https://matio.tv/admin" } }),
    ).toBeNull();
  });

  it("lets a $snapshot through — dropping part of a recording corrupts the rest; replay is paused instead", async () => {
    const send = await beforeSend();
    const snapshot = { event: "$snapshot", properties: { $current_url: ADMIN } };

    expect(send(snapshot)).toBe(snapshot);
  });

  it("strips an admin screen's heatmap points from a batch flushed on a public page", async () => {
    const send = await beforeSend();

    const mixed = send({
      event: "$$heatmap",
      properties: {
        $current_url: "https://matio.tv/",
        $heatmap_data: {
          [ADMIN]: [{ x: 1, y: 1 }],
          "https://matio.tv/": [{ x: 2, y: 2 }],
        },
      },
    }) as { properties: { $heatmap_data: Record<string, unknown> } };
    expect(mixed.properties.$heatmap_data).toEqual({
      "https://matio.tv/": [{ x: 2, y: 2 }],
    });

    // Nothing left once the admin points are gone: the event goes too.
    expect(
      send({
        event: "$$heatmap",
        properties: {
          $current_url: "https://matio.tv/",
          $heatmap_data: { [ADMIN]: [{ x: 1, y: 1 }] },
        },
      }),
    ).toBeNull();
  });

  it("keeps every other event — a look-alike path, a URL that does not parse — and still normalises its UTM values", async () => {
    const send = await beforeSend();

    const lookAlike = send({
      event: "$pageview",
      properties: { $current_url: "https://matio.tv/administrator", utm_source: " Facebook " },
    }) as { properties: Record<string, unknown> };
    expect(lookAlike.properties.utm_source).toBe("fb");

    const unparsable = { event: "show_viewed", properties: { $current_url: "not a url" } };
    expect(send(unparsable)).toBe(unparsable);
  });

  it("keeps an event whose /admin URL is ANOTHER site's — a referrer from a CMS admin page is not one of our screens", async () => {
    const send = await beforeSend();

    const fromElsewhere = {
      event: "$pageview",
      properties: {
        $current_url: "https://matio.tv/",
        $referrer: "https://partner.example/admin/campaigns/42",
        $set_once: { $initial_referrer: "https://partner.example/admin/campaigns/42" },
      },
    };
    expect(send(fromElsewhere)).toBe(fromElsewhere);
    // Our own origin's admin URL in the same slot is still dropped.
    expect(
      send({
        event: "$pageview",
        properties: { $current_url: "https://matio.tv/", $referrer: ADMIN },
      }),
    ).toBeNull();
  });
});

// lib/ad-pixels.ts: /unsubscribe's URL carries the subscriber's address. A
// document loaded on it never starts the SDK — not even when a root-layout
// refresh mounts this provider there later, on an ordinary page — and in any
// other document it is treated like an admin screen.
describe("PostHogProvider — /unsubscribe and documents born on a tracker-free page", () => {
  const UNSUBSCRIBE = "https://matio.tv/unsubscribe?e=ZXhhbXBsZQ&t=dummy-token";
  let undo: (() => void) | null = null;
  afterEach(() => {
    undo?.();
    undo = null;
  });

  it("a document loaded on /unsubscribe never imports the SDK, wherever it goes next", async () => {
    undo = documentLoadedOn(UNSUBSCRIBE);
    const { rerender } = render(<PostHogProvider initialConsent={consented} />);
    await settle();
    navigate(rerender, "/unsubscribe");
    navigate(rerender, "/shows/some-show");
    await settle();

    expect(ph.imports).toBe(0);
    expect(ph.init).not.toHaveBeenCalled();
  });

  it("a document loaded on an admin page never imports it either", async () => {
    undo = documentLoadedOn("https://matio.tv/admin/careers/abc");
    render(<PostHogProvider initialConsent={consented} />);
    await settle();
    expect(ph.imports).toBe(0);
  });

  it("a client-side visit to /unsubscribe sends no $pageview and pauses replay; the way out counts", async () => {
    const view = render(<PostHogProvider initialConsent={consented} />);
    await waitFor(() => expect(ph.init).toHaveBeenCalledTimes(1));
    const options = ph.init.mock.calls[0][1] as Record<string, unknown>;
    const sdk = fakeSdk();
    await act(async () => {
      (options.loaded as (instance: typeof sdk) => void)(sdk);
    });

    navigate(view.rerender, "/unsubscribe");
    expect(sdk.capture.mock.calls).toEqual([["$pageview"]]);
    expect(sdk.stopSessionRecording).toHaveBeenCalledTimes(1);

    navigate(view.rerender, "/");
    expect(sdk.capture.mock.calls).toEqual([["$pageview"], ["$pageview"]]);
    expect(sdk.startSessionRecording.mock.calls).toEqual([[]]);
  });

  it("before_send drops an event that carries a tracker-free URL in any property", async () => {
    const options = await initOptions();
    const send = options.before_send as (event: unknown) => unknown;

    for (const properties of [
      { $current_url: UNSUBSCRIBE },
      { $current_url: "https://matio.tv/", $referrer: UNSUBSCRIBE },
      { $current_url: "https://matio.tv/", $session_entry_url: UNSUBSCRIBE },
      { $current_url: "https://matio.tv/", $set_once: { $initial_current_url: UNSUBSCRIBE } },
      { $current_url: "https://matio.tv/", $set: { $referrer: UNSUBSCRIBE } },
    ]) {
      expect(send({ event: "$pageview", properties }), JSON.stringify(properties)).toBeNull();
    }

    const ordinary = {
      event: "$pageview",
      properties: {
        $current_url: "https://matio.tv/shows/some-show",
        $referrer: "https://matio.tv/",
        $session_entry_url: "https://matio.tv/?utm_source=x",
        $set_once: { $initial_current_url: "https://matio.tv/" },
      },
    };
    expect(send(ordinary)).toBe(ordinary);
  });
});
