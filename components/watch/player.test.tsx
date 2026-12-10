/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import {
  CONSENT_VERSION,
  broadcastConsentChange,
  writeConsentToDocument,
} from "@/lib/cookie-consent";
import { en } from "@/lib/i18n/dictionaries";

// Issue #127 asked whether the watch player repeats the hero's #126 failure —
// a consent flip mutating a live Mux element into `unload(); …then(() =>
// play())` with no `.catch`. It does not, and this suite pins down WHY, with
// the real wrapper: @mux/mux-video-react renders a bare <video> and reads the
// Mux Data props only inside playback-core's initialize(), from an effect
// keyed on the src alone (dist/index.mjs, 0.31.2):
//
//   useEffect(() => { … o.current = initialize(t, a, o.current) …
//                     return () => { teardown(a, o.current) … } }, [d])
//
// where `d` is the Mux URL derived from playbackId/src. A prop flip on a
// mounted element therefore touches nothing — no unload, no reload, no
// play() — which is the good news, and also the defect: a WITHDRAWAL leaves
// the running monitor beaconing until the next initialize. The Player's job
// is to stop it on the spot, without touching the stream; the second
// describe holds it to that in both player orientations.

// ---------------------------------------------------------------------------
// Probe standing in for @mux/mux-video-react in the Player tests: a
// miniature of the real wrapper's contract (bare <video>, Mux-only props kept
// off the DOM, initialize/teardown keyed on the src, `el.mux` installed by
// setupMux when tracking is on and destroyed by teardown). It records every
// initialize so the suite can tell "same element, no re-init" from "remount".
const probe = vi.hoisted(() => ({
  inits: [] as Array<{
    el: HTMLVideoElement;
    playbackId: unknown;
    envKey: unknown;
    disableTracking: unknown;
    disableCookies: unknown;
    // Wall clock of the initialize (fake under vi.useFakeTimers) — lets the
    // refresh-hold test read the schedule off the log.
    at: number;
  }>,
  teardowns: 0,
  destroys: 0,
  // Props of the live probe's latest render — what the NEXT initialize reads.
  lastProps: null as Record<string, unknown> | null,
  // Every render's (playbackId, token) pair — a token signed for one id
  // handed over with another would 403 every segment (#542).
  renders: [] as Array<{ playbackId: unknown; token: unknown }>,
}));

vi.mock("@mux/mux-video-react", async () => {
  const React = await import("react");
  // The real wrapper strips its own propTypes off the <video>; same set here.
  const MUX_ONLY = new Set([
    "playbackId",
    "tokens",
    "streamType",
    "envKey",
    "disableTracking",
    "disableCookies",
    "metadata",
  ]);
  const MuxVideoProbe = React.forwardRef<
    HTMLVideoElement,
    Record<string, unknown>
  >(function MuxVideoProbe(props, ref) {
    const { playbackId, envKey, disableTracking, disableCookies } = props;
    probe.lastProps = props;
    probe.renders.push({
      playbackId,
      token: (props.tokens as { playback?: unknown } | undefined)?.playback,
    });
    const native = Object.fromEntries(
      Object.entries(props).filter(([k]) => !MUX_ONLY.has(k)),
    );
    const inner = React.useRef<HTMLVideoElement | null>(null);
    const setRefs = React.useCallback(
      (el: HTMLVideoElement | null) => {
        inner.current = el;
        if (typeof ref === "function") ref(el);
        else if (ref) ref.current = el;
      },
      [ref],
    );
    React.useEffect(() => {
      const el = inner.current;
      if (!el) return;
      probe.inits.push({
        el,
        playbackId,
        envKey,
        disableTracking,
        disableCookies,
        at: Date.now(),
      });
      el.setAttribute("src", `https://stream.mux.com/${String(playbackId)}.m3u8`);
      if (!disableTracking) {
        const handle = {
          deleted: false,
          destroy: () => {
            handle.deleted = true;
            probe.destroys += 1;
          },
        };
        el.mux = handle as unknown as HTMLVideoElement["mux"];
      }
      return () => {
        probe.teardowns += 1;
        if (el.mux && !el.mux.deleted) el.mux.destroy();
        delete el.mux;
      };
      // Keyed on the src alone, exactly like the wrapper: the consent props
      // are deliberately NOT dependencies — that is the contract under test.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [playbackId]);
    return <video ref={setRefs} data-testid="mux-video" {...native} />;
  });
  return { default: MuxVideoProbe };
});

// media-chrome's web components need ResizeObserver & co.; the chrome is not
// the subject here, so every control becomes a tagged <div>.
vi.mock("media-chrome/react", async () => {
  const React = await import("react");
  const stub = (name: string) =>
    function Chrome({ children }: { children?: React.ReactNode }) {
      return React.createElement("div", { "data-chrome": name }, children);
    };
  return {
    MediaAirplayButton: stub("airplay"),
    MediaCaptionsButton: stub("captions"),
    MediaController: stub("controller"),
    MediaFullscreenButton: stub("fullscreen"),
    MediaMuteButton: stub("mute"),
    MediaPlayButton: stub("play"),
    MediaPlaybackRateButton: stub("rate"),
    MediaTimeDisplay: stub("time"),
    MediaTimeRange: stub("range"),
  };
});
vi.mock("media-chrome/react/menu", async () => {
  const React = await import("react");
  const stub = (name: string) =>
    function Menu({ children }: { children?: React.ReactNode }) {
      return React.createElement("div", { "data-chrome": name }, children);
    };
  return {
    MediaRenditionMenu: stub("rendition-menu"),
    MediaRenditionMenuButton: stub("rendition-button"),
  };
});

const nav = vi.hoisted(() => ({
  replace: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => nav,
  usePathname: () => "/watch/the-scarlet-oath",
  useSearchParams: () => new URLSearchParams("ep=ep-1"),
}));

vi.mock("@/lib/i18n/client", async () => {
  const { en } = await import("@/lib/i18n/dictionaries");
  return { useT: () => en };
});

const actions = vi.hoisted(() => ({
  saveWatchProgress: vi.fn(async () => undefined),
  saveTrialPosition: vi.fn(async () => undefined),
  saveWatchSegments: vi.fn(async () => undefined),
  // The SignupWall's impression stamp (the #446 wall test renders it).
  markSignupWallShown: vi.fn(async () => undefined),
}));
vi.mock("@/app/watch/actions", () => actions);
vi.mock("@/lib/posthog-events", () => ({
  capturePostHog: vi.fn(),
  onPostHogReady: vi.fn(() => () => undefined),
}));
// The SignupWall's auth arms; both render — the wall's copy is the subject.
vi.mock("@clerk/nextjs", () => ({
  Show: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SignInButton: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SignUpButton: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/lib/meta-pixel-events", () => ({
  onPixelReady: vi.fn(() => () => undefined),
  trackPixel: vi.fn(),
}));
// The #462 suite computes its tiers with the real server-side rule
// (lib/episode-access.ts) — pure, but its module also holds a db helper.
vi.mock("server-only", () => ({}));
vi.mock("@/db", () => ({ db: {} }));

// Module-level const in the player (read at import, which is hoisted above
// ordinary statements) — same reason the hero suite sets it in vi.hoisted.
vi.hoisted(() => {
  process.env.NEXT_PUBLIC_MUX_DATA_ENV_KEY = "env-key-test";
});

import { resolveEffectiveTier } from "@/lib/episode-access";
import { Player, type PlayerEpisode } from "./player";

// jsdom's HTMLMediaElement has no play()/pause()/load() (they log "not
// implemented" and return undefined — `play().catch` would throw). Stubs that
// resolve, and count: a reload or a library-driven play() would show up here.
const media = {
  play: vi.fn(() => Promise.resolve()),
  pause: vi.fn(),
  load: vi.fn(),
};

function setConsent(marketing: boolean) {
  writeConsentToDocument({
    necessary: true,
    marketing,
    ts: Date.now(),
    v: CONSENT_VERSION,
  });
}

// What the cookie banner does on Accept / Essential-only, minus the UI.
function flipConsent(marketing: boolean) {
  act(() => {
    setConsent(marketing);
    broadcastConsentChange(marketing);
  });
}

function mockViewport(mobile: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: mobile && query === "(max-width: 768px)",
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
}

function episode(
  id: string,
  number: number,
  overrides: Partial<PlayerEpisode> = {},
): PlayerEpisode {
  return {
    id,
    number,
    seasonNumber: 1,
    title: `Episode ${number}`,
    description: null,
    durationSeconds: 600,
    playbackId: `pb-${id.replace(/^ep-/, "")}`,
    introStartSeconds: null,
    introEndSeconds: null,
    thumbnailUrl: null,
    tier: "free",
    branchOfEpisodeId: null,
    forkPrompt: null,
    forkWindowSeconds: 10,
    choices: null,
    ...overrides,
  };
}

const EPISODES: PlayerEpisode[] = [episode("ep-1", 1), episode("ep-2", 2)];

// A branching show (#144), in the order the watch page delivers it — the
// linear run first, branches (900+) after: ep-2 forks into Kiss (901) and
// Hug (902, the default), both reconverge silently into ep-3; 931 is an
// ending hanging off ep-3.
const BRANCHING: PlayerEpisode[] = [
  episode("ep-1", 1),
  episode("ep-2", 2, {
    forkPrompt: "Kiss him or hug him?",
    forkWindowSeconds: 10,
    choices: [
      { toEpisodeId: "b-901", position: 1, label: "Kiss him", isDefault: false },
      { toEpisodeId: "b-902", position: 2, label: "Hug him", isDefault: true },
    ],
  }),
  episode("ep-3", 3),
  episode("b-901", 901, {
    title: "She kisses him",
    playbackId: "pb-901",
    branchOfEpisodeId: "ep-2",
    choices: [{ toEpisodeId: "ep-3", position: 1, label: "", isDefault: false }],
  }),
  episode("b-902", 902, {
    title: "She hugs him",
    playbackId: "pb-902",
    branchOfEpisodeId: "ep-2",
    choices: [{ toEpisodeId: "ep-3", position: 1, label: "", isDefault: false }],
  }),
  episode("b-931", 931, {
    title: "The end",
    playbackId: "pb-931",
    branchOfEpisodeId: "ep-3",
    choices: [],
  }),
];

function renderPlayer(
  orientation: "horizontal" | "vertical" = "horizontal",
  opts: {
    episodes?: PlayerEpisode[];
    initialEpisodeId?: string;
    resumeSeconds?: number;
  } = {},
) {
  return render(
    <Player
      episodes={opts.episodes ?? EPISODES}
      initialEpisodeId={opts.initialEpisodeId ?? "ep-1"}
      mode="member"
      showId="show-1"
      showSlug="the-scarlet-oath"
      showTitle="The Scarlet Oath"
      freeMode
      orientation={orientation}
      resumeSeconds={opts.resumeSeconds}
    />,
  );
}

beforeEach(() => {
  probe.inits = [];
  probe.teardowns = 0;
  probe.destroys = 0;
  probe.lastProps = null;
  probe.renders = [];
  media.play.mockClear();
  media.pause.mockClear();
  media.load.mockClear();
  for (const [name, value] of Object.entries(media)) {
    Object.defineProperty(HTMLMediaElement.prototype, name, {
      configurable: true,
      value,
    });
  }
  // Native HLS "supported": steers playback-core onto the plain <video>
  // path (jsdom has no MediaSource for hls.js), so initialize() really sets
  // a src and really calls setupMux.
  Object.defineProperty(HTMLMediaElement.prototype, "canPlayType", {
    configurable: true,
    value: () => "probably",
  });
  mockViewport(false);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/playback-token")) {
        const ep = new URL(url, "http://localhost").searchParams.get(
          "episode_id",
        );
        return {
          ok: true,
          status: 200,
          json: async () => ({ token: `tok-${ep}`, expiresIn: 3600, mode: "member" }),
        } as unknown as Response;
      }
      // playback-core's playlist probe (native path) — a rejection it handles.
      throw new Error(`offline: ${url}`);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.cookie = "cookie_consent=; max-age=0; path=/";
  document.cookie = "muxData=; max-age=0; path=/";
});

describe("@mux/mux-video-react (real) — a consent flip on a mounted element", () => {
  // The real wrapper, the real playback-core AND the real mux-embed: the
  // monitor it installs on the element (`el.mux`, `deleted` flag) is the
  // witness for "was Mux Data (re)started or stopped". Its beacons are made
  // inert — jsdom has no sendBeacon, and the XHR fallback must not reach the
  // network from a test.
  async function mountReal(tracking: boolean) {
    const { default: RealMuxVideo } =
      await vi.importActual<typeof import("@mux/mux-video-react")>(
        "@mux/mux-video-react",
      );
    Object.defineProperty(navigator, "sendBeacon", {
      configurable: true,
      value: () => true,
    });
    const ref = createRef<HTMLVideoElement>();
    const element = (on: boolean) => (
      <RealMuxVideo
        ref={ref}
        playbackId="pb-real"
        tokens={{ playback: "tok" }}
        streamType="on-demand"
        envKey={on ? "env-key-test" : undefined}
        disableTracking={!on}
        disableCookies={!on}
      />
    );
    const view = render(element(tracking));
    await act(async () => {});
    return { view, ref, element };
  }

  it("withdrawal: the wrapper stops the monitor itself — nothing is unloaded, reloaded or play()ed", async () => {
    const { view, ref, element } = await mountReal(true);
    const el = ref.current!;
    const handle = el.mux;
    expect(handle?.deleted).toBe(false);
    // What a consented view leaves behind — the cookie clearMarketingCookies
    // also takes with it on withdrawal (lib/cookie-consent.test.ts).
    expect(document.cookie).toContain("muxData=");
    const src = el.getAttribute("src");
    expect(src).toContain("pb-real");

    view.rerender(element(false));
    await act(async () => {});

    // The stream is left alone (#127's premise does not hold here)…
    expect(ref.current).toBe(el);
    expect(el.getAttribute("src")).toBe(src);
    expect(media.load).not.toHaveBeenCalled();
    expect(media.play).not.toHaveBeenCalled();
    expect(media.pause).not.toHaveBeenCalled();
    // …and since 0.31.3 (muxinc/elements#1349) the wrapper's own
    // `disableCookies` effect re-attaches Mux Data: the running monitor is
    // destroyed (final beacon flushed), the handle dropped, and the re-init
    // on the microtask sees disableTracking=true and installs nothing.
    expect(handle?.deleted).toBe(true);
    expect(el.mux).toBeUndefined();
    // It expires the muxData cookie too (the banner does the same).
    expect(document.cookie).not.toContain("muxData=");

    // Teardown at unmount finds nothing to stop and does not throw.
    view.unmount();
    expect(handle?.deleted).toBe(true);
  });

  it("grant: the wrapper starts Mux Data mid-stream itself — the element is not remounted", async () => {
    const { view, ref, element } = await mountReal(false);
    const el = ref.current!;
    expect(el.mux).toBeUndefined();
    // A player mounted with cookies disabled writes no muxData cookie…
    expect(document.cookie).not.toContain("muxData=");
    const src = el.getAttribute("src");

    view.rerender(element(true));
    await act(async () => {});

    expect(ref.current).toBe(el);
    expect(el.getAttribute("src")).toBe(src);
    expect(media.load).not.toHaveBeenCalled();
    expect(media.play).not.toHaveBeenCalled();
    // …and since 0.31.3 a `disableCookies` change re-runs setupMux with the
    // CURRENT props (envKey, disableTracking=false) on a microtask: the
    // monitor exists now, not at the next initialize.
    expect(el.mux).toBeDefined();
    expect(el.mux?.deleted).toBe(false);
    expect(document.cookie).toContain("muxData=");
  });
});

describe("Player — Mux Data consent on the live element", () => {
  it.each(["horizontal", "vertical"] as const)(
    "[%s] withdrawal mid-episode stops the monitor on the spot and leaves the stream untouched",
    async (orientation) => {
      mockViewport(orientation === "vertical");
      setConsent(true);
      renderPlayer(orientation);
      const video = (await screen.findByTestId("mux-video")) as HTMLVideoElement;
      await waitFor(() => expect(probe.inits).toHaveLength(1));
      expect(probe.inits[0]).toMatchObject({
        playbackId: "pb-1",
        envKey: "env-key-test",
        disableTracking: false,
        disableCookies: false,
      });
      expect(video.mux?.deleted).toBe(false);
      // The right chrome is on screen — any player edit is checked in both.
      if (orientation === "vertical") {
        // The vertical chrome has no playback-rate control; its presence is
        // what tells the two chromes apart here.
        expect(document.querySelector('[data-chrome="rate"]')).toBeNull();
      } else {
        expect(document.querySelector('[data-chrome="rate"]')).toBeTruthy();
      }

      flipConsent(false);

      // Beacons stop now: mux-embed's own destroy, nothing else.
      expect(probe.destroys).toBe(1);
      expect(video.mux?.deleted).toBe(true);
      // No re-initialize, no teardown, same element, same src, no media call.
      expect(probe.inits).toHaveLength(1);
      expect(probe.teardowns).toBe(0);
      expect(screen.getByTestId("mux-video")).toBe(video);
      expect(video.getAttribute("src")).toBe("https://stream.mux.com/pb-1.m3u8");
      expect(media.load).not.toHaveBeenCalled();
      expect(media.pause).not.toHaveBeenCalled();
      // The next initialize (auto-advance / remount) is armed to stay off.
      expect(probe.lastProps).toMatchObject({
        disableTracking: true,
        disableCookies: true,
        envKey: undefined,
      });

      // A later grant is deferred (no re-init), so a second withdrawal finds
      // the same, already-destroyed handle — and must not destroy it twice.
      flipConsent(true);
      flipConsent(false);
      expect(probe.inits).toHaveLength(1);
      expect(probe.destroys).toBe(1);
    },
  );

  it("grant mid-episode leaves the running element alone and lands at the next initialize", async () => {
    setConsent(false);
    renderPlayer();
    const video = (await screen.findByTestId("mux-video")) as HTMLVideoElement;
    await waitFor(() => expect(probe.inits).toHaveLength(1));
    expect(probe.inits[0]).toMatchObject({
      disableTracking: true,
      disableCookies: true,
      envKey: undefined,
    });
    expect(video.mux).toBeUndefined();

    flipConsent(true);

    // Nothing starts mid-stream; the live props now carry the consent…
    expect(probe.inits).toHaveLength(1);
    expect(video.mux).toBeUndefined();
    expect(probe.destroys).toBe(0);
    expect(probe.lastProps).toMatchObject({
      disableTracking: false,
      disableCookies: false,
      envKey: "env-key-test",
    });

    // …and the gapless auto-advance — a src swap on the SAME element — is
    // the next initialize, which picks it up.
    await act(async () => {
      video.dispatchEvent(new Event("ended"));
    });
    await waitFor(() => expect(probe.inits).toHaveLength(2));
    expect(probe.inits[1]).toMatchObject({
      playbackId: "pb-2",
      disableTracking: false,
      disableCookies: false,
      envKey: "env-key-test",
    });
    expect(probe.inits[1].el).toBe(video);
    expect(screen.getByTestId("mux-video")).toBe(video);
    expect(video.mux?.deleted).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Branching video (#144): the fork prompt and the transition it drives. The
// clock is the <video>'s own — the tests set duration/currentTime on the
// element and fire `timeupdate`, exactly what a playing stream does; the
// transition is asserted on the probe's initialize log: the SAME element,
// a new playbackId, no remount (the invariant that carries WebKit's
// autoplay blessing across the seam).
import { capturePostHog, onPostHogReady } from "@/lib/posthog-events";
import { onPixelReady, trackPixel } from "@/lib/meta-pixel-events";

// The overlays load through next/dynamic — under a full parallel run the
// lazy import can take longer than Testing Library's 1s default.
const LONG = { timeout: 5_000 };

function clock(video: HTMLVideoElement, duration: number) {
  let currentTime = 0;
  let ended = false;
  // jsdom's element reports `paused === true` (play() is a stub); the
  // refresh-hold test flips it to model a playing element.
  let paused = true;
  Object.defineProperty(video, "paused", { configurable: true, get: () => paused });
  Object.defineProperty(video, "duration", { configurable: true, get: () => duration });
  Object.defineProperty(video, "currentTime", {
    configurable: true,
    get: () => currentTime,
    set: (v: number) => {
      currentTime = v;
    },
  });
  Object.defineProperty(video, "ended", { configurable: true, get: () => ended });
  return {
    // Move the playhead and let the player's timeupdate consumers see it.
    seek: (t: number) =>
      act(() => {
        currentTime = t;
        video.dispatchEvent(new Event("timeupdate"));
      }),
    end: () =>
      act(async () => {
        currentTime = duration;
        ended = true;
        video.dispatchEvent(new Event("ended"));
      }),
    setPaused: (v: boolean) => {
      paused = v;
    },
  };
}

// Under fake timers Testing Library's waitFor cannot poll, so: advance the
// clock in small steps until the condition holds (or give up loudly).
async function advanceUntil(cond: () => boolean, stepMs = 50, maxSteps = 200) {
  for (let i = 0; i < maxSteps; i++) {
    if (cond()) return;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(stepMs);
    });
  }
  throw new Error(
    `advanceUntil: condition never held (inits=${probe.inits.map((i) => `${String(i.playbackId)}@${i.at}`).join(",")}, fetches=${tokenFetches().join(",")}, now=${Date.now()})`,
  );
}

const tokenFetches = () =>
  vi
    .mocked(fetch)
    .mock.calls.map(([input]) => String(input))
    .filter((u) => u.startsWith("/api/playback-token"))
    .map((u) => new URL(u, "http://localhost").searchParams.get("episode_id"));

const visibleVideo = () =>
  // The probe tags every MuxVideo (hidden preloaders included); the
  // slotted one is the player's.
  document.querySelector<HTMLVideoElement>('video[slot="media"]')!;

describe("Player — branching video (#144)", () => {
  beforeEach(() => {
    vi.mocked(capturePostHog).mockClear();
    vi.mocked(onPixelReady).mockClear();
    setConsent(false);
  });

  it.each(["horizontal", "vertical"] as const)(
    "[%s] prompt opens inside the window, the pick swaps in on the same element",
    async (orientation) => {
      mockViewport(orientation === "vertical");
      renderPlayer(orientation, { episodes: BRANCHING, initialEpisodeId: "ep-2" });
      const video = (await screen.findByTestId("mux-video")) as HTMLVideoElement;
      await waitFor(() => expect(probe.inits).toHaveLength(1));
      expect(probe.inits[0].playbackId).toBe("pb-2");
      // The parent prints its own position…
      expect(screen.getAllByText(/Ep\. 2/).length).toBeGreaterThan(0);
      const c = clock(video, 600);

      // 50s from the end: nothing yet. 40s: every candidate's token is
      // prefetched, and only the DEFAULT's stream warms (preload=auto).
      // NB: `video[preload=…]` is readable here only because the probe
      // passes the prop through to the DOM; the real @mux/mux-video-react
      // (0.31.2) hands `preload` to playback-core's setPreload and puts no
      // attribute on the element. The assertion is about which candidate
      // the player marks warm, not about the DOM contract.
      c.seek(550);
      expect(tokenFetches()).toEqual(["ep-2"]);
      c.seek(560);
      await waitFor(() =>
        expect(tokenFetches()).toEqual(["ep-2", "b-901", "b-902"]),
      );
      await waitFor(() =>
        expect(document.querySelectorAll('video[preload="auto"]')).toHaveLength(1),
      );
      expect(document.querySelector('video[preload="metadata"]')).toBeNull();
      expect(screen.queryByRole("group", { name: en.forkOverlay.label })).toBeNull();

      // 8s from the end: the prompt is open, the default is focused and
      // tagged, the countdown reads the video clock, and the non-default
      // preloader mounts at preload=metadata.
      c.seek(592);
      const group = await screen.findByRole("group", { name: en.forkOverlay.label }, LONG);
      expect(group.textContent).toContain("Kiss him or hug him?");
      const kiss = screen.getByRole("button", { name: /kiss him/i });
      const hug = screen.getByRole("button", { name: /hug him/i });
      expect(document.activeElement).toBe(hug);
      expect(hug.textContent).toMatch(/auto/i);
      expect(screen.getByText(en.forkOverlay.autoIn(8))).toBeTruthy();
      await waitFor(() =>
        expect(document.querySelector('video[preload="metadata"]')).not.toBeNull(),
      );

      // The pick: pressed, and its preloader is promoted to a full warm-up
      // in place (the default's drops to metadata) — no remount of anything.
      const initsBefore = probe.inits.length;
      await act(async () => {
        kiss.click();
      });
      expect(kiss.getAttribute("aria-pressed")).toBe("true");
      expect(kiss.textContent).toMatch(/chosen/i);
      expect(hug.textContent).not.toMatch(/auto/i);
      expect(probe.inits).toHaveLength(initsBefore);
      const preloaders = [...document.querySelectorAll<HTMLVideoElement>("video")].filter(
        (v) => v !== video,
      );
      expect(preloaders.map((v) => [v.getAttribute("src"), v.getAttribute("preload")])).toEqual(
        expect.arrayContaining([
          ["https://stream.mux.com/pb-901.m3u8", "auto"],
          ["https://stream.mux.com/pb-902.m3u8", "metadata"],
        ]),
      );

      // The end: the branch installs on the SAME element with its
      // prefetched token — no extra token fetch, no remount — the prompt
      // closes, and the chrome keeps printing the parent's number.
      await c.end();
      await waitFor(() =>
        expect(probe.inits.some((i) => i.el === video && i.playbackId === "pb-901")).toBe(true),
      );
      expect(visibleVideo()).toBe(video);
      expect(tokenFetches()).toEqual(["ep-2", "b-901", "b-902"]);
      expect(screen.queryByRole("group", { name: en.forkOverlay.label })).toBeNull();
      expect(screen.getAllByText(/Ep\. 2/).length).toBeGreaterThan(0);
      expect(screen.queryByText(/901/)).toBeNull();
      expect(nav.replace).toHaveBeenCalledWith(
        expect.stringContaining("ep=b-901"),
        expect.anything(),
      );
      expect(capturePostHog).toHaveBeenCalledWith("fork_choice_made", {
        show_slug: "the-scarlet-oath",
        episode_id: "ep-2",
        choice_position: 1,
        is_default: false,
        timed_out: false,
      });
      expect(capturePostHog).toHaveBeenCalledWith("episode_auto_advanced", {
        show_slug: "the-scarlet-oath",
        from_episode: 2,
        to_episode: 0,
      });
    },
  );

  it("nothing tapped: the default plays at the end, never a pause", async () => {
    renderPlayer("horizontal", { episodes: BRANCHING, initialEpisodeId: "ep-2" });
    const video = (await screen.findByTestId("mux-video")) as HTMLVideoElement;
    await waitFor(() => expect(probe.inits).toHaveLength(1));
    const c = clock(video, 600);
    c.seek(560);
    await waitFor(() => expect(tokenFetches()).toHaveLength(3));
    c.seek(595);
    await screen.findByRole("group", { name: en.forkOverlay.label }, LONG);
    expect(screen.getByText(en.forkOverlay.autoIn(5))).toBeTruthy();

    await c.end();
    await waitFor(() =>
      expect(probe.inits.some((i) => i.el === video && i.playbackId === "pb-902")).toBe(true),
    );
    expect(media.pause).not.toHaveBeenCalled();
    expect(capturePostHog).toHaveBeenCalledWith("fork_choice_made", {
      show_slug: "the-scarlet-oath",
      episode_id: "ep-2",
      choice_position: 2,
      is_default: true,
      timed_out: true,
    });
  });

  it("seeking back out of the window closes the prompt; the pick survives", async () => {
    renderPlayer("horizontal", { episodes: BRANCHING, initialEpisodeId: "ep-2" });
    const video = (await screen.findByTestId("mux-video")) as HTMLVideoElement;
    await waitFor(() => expect(probe.inits).toHaveLength(1));
    const c = clock(video, 600);
    c.seek(593);
    const kiss = await screen.findByRole("button", { name: /kiss him/i }, LONG);
    await act(async () => {
      kiss.click();
    });
    c.seek(500);
    await waitFor(() =>
      expect(screen.queryByRole("group", { name: en.forkOverlay.label })).toBeNull(),
    );
    c.seek(594);
    const again = await screen.findByRole("button", { name: /kiss him/i }, LONG);
    expect(again.getAttribute("aria-pressed")).toBe("true");
  });

  it("a branch with one choice reconverges silently — no prompt, same element", async () => {
    renderPlayer("horizontal", { episodes: BRANCHING, initialEpisodeId: "b-901" });
    const video = (await screen.findByTestId("mux-video")) as HTMLVideoElement;
    await waitFor(() => expect(probe.inits).toHaveLength(1));
    expect(probe.inits[0].playbackId).toBe("pb-901");
    // A branch prints its parent's number, and its prev is that parent.
    expect(screen.getAllByText(/Ep\. 2/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/901/)).toBeNull();
    const c = clock(video, 600);
    c.seek(560);
    await waitFor(() => expect(tokenFetches()).toEqual(["b-901", "ep-3"]));
    c.seek(595);
    await act(async () => {});
    expect(screen.queryByRole("group", { name: en.forkOverlay.label })).toBeNull();

    await c.end();
    await waitFor(() =>
      expect(probe.inits.some((i) => i.el === video && i.playbackId === "pb-3")).toBe(true),
    );
    expect(capturePostHog).not.toHaveBeenCalledWith("fork_choice_made", expect.anything());
    expect(capturePostHog).toHaveBeenCalledWith("episode_auto_advanced", {
      show_slug: "the-scarlet-oath",
      from_episode: 0,
      to_episode: 3,
    });
    expect(screen.getAllByText(/Ep\. 3/).length).toBeGreaterThan(0);
  });

  it("a branch that is an ending reaches the series-end sheet and never fires Lead", async () => {
    renderPlayer("horizontal", { episodes: BRANCHING, initialEpisodeId: "b-931" });
    const video = (await screen.findByTestId("mux-video")) as HTMLVideoElement;
    await waitFor(() => expect(probe.inits).toHaveLength(1));
    const c = clock(video, 600);
    c.seek(560);
    await act(async () => {});
    // Nothing follows an ending — no prefetch at all.
    expect(tokenFetches()).toEqual(["b-931"]);
    await c.end();
    await screen.findByText(en.seriesEndOverlay.kicker, {}, LONG);
    expect(probe.inits).toHaveLength(1);
    expect(capturePostHog).not.toHaveBeenCalledWith("episode_auto_advanced", expect.anything());
    // Meta Lead is "finished the FIRST episode" — a branch is position 0.
    expect(onPixelReady).not.toHaveBeenCalled();
  });

  it("the last listed episode ends the show even though branches follow it in the array", async () => {
    renderPlayer("horizontal", { episodes: BRANCHING, initialEpisodeId: "ep-3" });
    const video = (await screen.findByTestId("mux-video")) as HTMLVideoElement;
    await waitFor(() => expect(probe.inits).toHaveLength(1));
    const c = clock(video, 600);
    await c.end();
    await screen.findByText(en.seriesEndOverlay.kicker, {}, LONG);
    expect(probe.inits).toHaveLength(1);
  });

  it("Lead fires at the end of episode 1 only", async () => {
    renderPlayer("horizontal", { episodes: BRANCHING, initialEpisodeId: "ep-1" });
    const video = (await screen.findByTestId("mux-video")) as HTMLVideoElement;
    await waitFor(() => expect(probe.inits).toHaveLength(1));
    const c = clock(video, 600);
    await c.end();
    expect(onPixelReady).toHaveBeenCalledTimes(1);
  });

  it("the token refresh is held on a PLAYING element inside the tail, lifts on pause, and never waits past its bound", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
    });
    try {
      // A 70s token: the refresh timer fires 10s after install (60s lead).
      vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/playback-token")) {
          const ep = new URL(url, "http://localhost").searchParams.get("episode_id");
          return {
            ok: true,
            status: 200,
            json: async () => ({ token: `tok-${ep}-${Date.now()}`, expiresIn: 70, mode: "member" }),
          } as unknown as Response;
        }
        throw new Error(`offline: ${url}`);
      });
      const ep2Fetches = () => tokenFetches().filter((id) => id === "ep-2").length;
      // The visible element's initializes only — inside the tail the hidden
      // preloaders (pb-901 / pb-902) initialize too.
      const ep2Inits = () => probe.inits.filter((i) => i.playbackId === "pb-2");

      renderPlayer("horizontal", { episodes: BRANCHING, initialEpisodeId: "ep-2" });
      await advanceUntil(() => ep2Inits().length === 1);
      const first = ep2Inits()[0].el;
      expect(ep2Fetches()).toBe(1);

      // PAUSED inside the tail (5s from the end): the hold flag is up, but a
      // paused element is not held — the refresh fires on schedule (10s
      // after install) and remounts the element.
      const c1 = clock(first, 600);
      c1.seek(595);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_500);
      });
      await advanceUntil(() => ep2Inits().length === 2);
      expect(ep2Fetches()).toBe(2);
      expect(ep2Inits()[1].el).not.toBe(first);

      // PLAYING inside the tail on the fresh element: the next refresh (10s
      // after the new token) waits — no fetch while the hold is up…
      const second = ep2Inits()[1].el;
      const c2 = clock(second, 600);
      c2.setPaused(false);
      c2.seek(595);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_500);
      });
      expect(ep2Fetches()).toBe(2);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(ep2Fetches()).toBe(2);
      expect(ep2Inits()).toHaveLength(2);

      // …but the flag is only ever rewritten by timeupdate, so a stalled
      // clock would otherwise hold forever: past the bound (35s after the
      // timer fired) the refresh goes ahead regardless.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      await advanceUntil(() => ep2Fetches() === 3);
      await advanceUntil(() => ep2Inits().length === 3);
      expect(ep2Inits()[2].el).not.toBe(second);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the episodes list shows the linear run only, with the parent as now playing during a branch", async () => {
    renderPlayer("horizontal", { episodes: BRANCHING, initialEpisodeId: "b-902" });
    await screen.findByTestId("mux-video");
    await act(async () => {
      screen.getByRole("button", { name: en.player.episodesBtn }).click();
    });
    const dialog = await screen.findByRole("dialog", { name: en.episodesOverlay.title }, LONG);
    expect(dialog.textContent).toContain(en.episodesOverlay.count(3));
    expect(dialog.textContent).not.toContain("902");
    expect(dialog.textContent).not.toContain("hugs him");
    // The "now playing" marker sits on episode 2 — the one the branch continues.
    const rows = [...dialog.querySelectorAll("li")];
    const playing = rows.find((li) => li.textContent?.includes(en.episodesOverlay.nowPlaying));
    expect(playing?.textContent).toContain("2. Episode 2");
  });
});

describe("Player → SignupWall — the payment fine print follows the kill-switch (#446)", () => {
  // A member-tier episode opened anonymously: the player renders the wall
  // from the prop alone (no token fetch). What it says under the CTA is the
  // player's `freeMode` handed down — the wall cannot read the flag itself.
  const LOCKED: PlayerEpisode[] = [
    episode("ep-1", 1, { tier: "member" }),
    episode("ep-2", 2, { tier: "member" }),
  ];

  function renderWall(freeMode: boolean) {
    return render(
      <Player
        episodes={LOCKED}
        initialEpisodeId="ep-1"
        mode="free"
        showId="show-1"
        showSlug="the-scarlet-oath"
        showTitle="The Scarlet Oath"
        autoplay={false}
        freeMode={freeMode}
        signupGate={freeMode}
      />,
    );
  }

  it("free mode (signup gate): the wall says nothing about a card", async () => {
    renderWall(true);
    await screen.findByText(en.signupWall.gateKicker, undefined, LONG);

    expect(screen.queryByText(en.signupWall.noCardNeeded)).toBeNull();
  });

  it("paid mode: the wall keeps 'No card needed'", async () => {
    renderWall(false);
    await screen.findByText(en.signupWall.kicker, undefined, LONG);

    expect(screen.getByText(en.signupWall.noCardNeeded)).toBeTruthy();
  });
});

describe("Player → paid mode: an anonymous viewer on a subscriber episode (#462)", () => {
  // The tiers exactly as the watch page hands them to an anonymous viewer in
  // paid mode — the real rule, not a hand-written "member" — together with
  // what each episode asks once the viewer has an account (`accountTier`).
  const ANON_PAID = { paymentsOn: true, signupGate: false, signedIn: false };
  const asAnonymous = (access: "free" | "member" | "subscriber") => ({
    tier: resolveEffectiveTier(access, ANON_PAID),
    accountTier: resolveEffectiveTier(access, { ...ANON_PAID, signedIn: true }),
  });
  const ALL_SUBSCRIBER: PlayerEpisode[] = [
    episode("ep-1", 1, asAnonymous("subscriber")),
    episode("ep-2", 2, asAnonymous("subscriber")),
  ];
  const MEMBER_THEN_SUBSCRIBER: PlayerEpisode[] = [
    episode("ep-1", 1, asAnonymous("member")),
    episode("ep-2", 2, asAnonymous("subscriber")),
  ];

  function renderAnonymous(
    accountUnlocks: number,
    opts: { episodes?: PlayerEpisode[]; initialEpisodeId?: string; autoplay?: boolean } = {},
  ) {
    return render(
      <Player
        episodes={opts.episodes ?? ALL_SUBSCRIBER}
        initialEpisodeId={opts.initialEpisodeId ?? "ep-1"}
        mode="free"
        showId="show-1"
        showSlug="the-scarlet-oath"
        showTitle="The Scarlet Oath"
        autoplay={opts.autoplay ?? false}
        payFirst
        freeMode={false}
        signupGate={false}
        accountUnlocks={accountUnlocks}
      />,
    );
  }

  beforeEach(() => {
    vi.mocked(capturePostHog).mockClear();
    // Run the wall's PostHog callback at once — the impression is the subject.
    vi.mocked(onPostHogReady).mockImplementation((cb: () => void) => {
      cb();
      return () => undefined;
    });
  });

  afterEach(() => {
    vi.mocked(onPostHogReady).mockImplementation(() => () => undefined);
  });

  it("sees the SignupWall — not the Paywall, not the 60s preview — with no token fetched", async () => {
    renderAnonymous(0);
    await screen.findByText(en.signupWall.headline, undefined, LONG);

    // Not the paywall: neither its pay-first CTA (the flag is on) nor the
    // trial-end variant that used to follow a spent preview.
    expect(screen.queryByText(en.paywall.payFirstCta)).toBeNull();
    expect(screen.queryByText(en.paywall.previewComplete)).toBeNull();
    // Not the preview: no player element, no token asked for.
    expect(screen.queryByTestId("mux-video")).toBeNull();
    expect(tokenFetches()).toEqual([]);
    // The wall's CTA (both Clerk arms render under the test's <Show> stub).
    expect(screen.getAllByText(en.signupWall.thenPaywallCta).length).toBeGreaterThan(0);
  });

  it("says the membership comes next — no 'free' kicker, no episode count, no 'No card needed'", async () => {
    renderAnonymous(0);
    await screen.findByText(en.signupWall.headline, undefined, LONG);

    expect(screen.getByText(en.signupWall.thenPaywallBody)).toBeTruthy();
    // No "free" kicker; the headline alone says "Create your account".
    expect(screen.getAllByText(en.signupWall.headline)).toHaveLength(1);
    expect(screen.queryByText(en.signupWall.kicker)).toBeNull();
    expect(screen.queryByText(en.signupWall.bodyNoCount)).toBeNull();
    expect(screen.queryByText(en.signupWall.body(2))).toBeNull();
    expect(screen.queryByText(en.signupWall.noCardNeeded)).toBeNull();
    // The CTA drops "free" too: «Create account», never «Create free account».
    expect(screen.getAllByText("Create account").length).toBeGreaterThan(0);
    expect(screen.queryByText(en.signupWall.signUpCta)).toBeNull();
  });

  it("a member episode's wall — which the account really opens — keeps its wording and its count", async () => {
    renderAnonymous(1, { episodes: MEMBER_THEN_SUBSCRIBER });
    await screen.findByText(en.signupWall.headline, undefined, LONG);

    expect(screen.getByText(en.signupWall.kicker)).toBeTruthy();
    expect(screen.getByText(en.signupWall.body(1))).toBeTruthy();
    expect(screen.getByText(en.signupWall.noCardNeeded)).toBeTruthy();
    expect(screen.queryByText(en.signupWall.thenPaywallBody)).toBeNull();
    expect(screen.getAllByText(en.signupWall.signUpCta).length).toBeGreaterThan(0);
    expect(screen.queryByText(en.signupWall.thenPaywallCta)).toBeNull();
  });

  it("deep-linked to the subscriber episode behind a member one, the wall says the paywall follows", async () => {
    renderAnonymous(1, { episodes: MEMBER_THEN_SUBSCRIBER, initialEpisodeId: "ep-2" });
    await screen.findByText(en.signupWall.headline, undefined, LONG);

    expect(screen.getByText(en.signupWall.thenPaywallBody)).toBeTruthy();
    expect(screen.queryByText(en.signupWall.body(1))).toBeNull();
  });

  it("a wall before any playback reports trigger 'land', whatever its copy", async () => {
    renderAnonymous(0);
    await screen.findByText(en.signupWall.headline, undefined, LONG);

    expect(capturePostHog).toHaveBeenCalledWith("signup_wall_shown", {
      show_slug: "the-scarlet-oath",
      episode_number: 1,
      gate: false,
      trigger: "land",
    });
  });

  it("a wall reached after watching a free episode reports trigger 'end_of_tier'", async () => {
    renderAnonymous(0, {
      episodes: [episode("ep-1", 1, asAnonymous("free")), episode("ep-2", 2, asAnonymous("subscriber"))],
      autoplay: true,
    });
    const video = (await screen.findByTestId("mux-video", undefined, LONG)) as HTMLVideoElement;
    const c = clock(video, 600);
    act(() => {
      video.dispatchEvent(new Event("playing"));
    });
    await c.end();
    await screen.findByText(en.signupWall.headline, undefined, LONG);

    expect(capturePostHog).toHaveBeenCalledWith("signup_wall_shown", {
      show_slug: "the-scarlet-oath",
      episode_number: 2,
      gate: false,
      trigger: "end_of_tier",
    });
    expect(screen.getByText(en.signupWall.thenPaywallBody)).toBeTruthy();
  });

  it("the episodes list names what a locked row really asks for: «Subscribe» for a subscriber episode", async () => {
    renderAnonymous(1, {
      episodes: [
        episode("ep-1", 1, asAnonymous("free")),
        episode("ep-2", 2, asAnonymous("member")),
        episode("ep-3", 3, asAnonymous("subscriber")),
      ],
      autoplay: true,
    });
    await screen.findByTestId("mux-video", undefined, LONG);
    await act(async () => {
      screen.getByRole("button", { name: en.player.episodesBtn }).click();
    });
    const dialog = await screen.findByRole("dialog", { name: en.episodesOverlay.title }, LONG);
    const rows = [...dialog.querySelectorAll("li")];
    const row = (n: number) => rows.find((li) => li.textContent?.includes(`${n}. Episode ${n}`));

    expect(row(2)?.textContent).toContain(en.episodesOverlay.lockedSignup);
    expect(row(3)?.textContent).toContain(en.episodesOverlay.lockedSubscribe);
    expect(row(3)?.textContent).not.toContain(en.episodesOverlay.lockedSignup);
  });
});

describe("Player → paid mode: a signed-in non-subscriber at the Paywall (#462)", () => {
  const SIGNED_IN_PAID = { paymentsOn: true, signupGate: false, signedIn: true };
  const asMember = (access: "free" | "member" | "subscriber") => {
    const tier = resolveEffectiveTier(access, SIGNED_IN_PAID);
    return { tier, accountTier: tier };
  };

  function renderMember(episodes: PlayerEpisode[], initialEpisodeId: string) {
    return render(
      <Player
        episodes={episodes}
        initialEpisodeId={initialEpisodeId}
        mode="member"
        showId="show-1"
        showSlug="the-scarlet-oath"
        showTitle="The Scarlet Oath"
        freeMode={false}
      />,
    );
  }

  it("goes straight to /checkout — no /subscribe card in between", async () => {
    renderMember([episode("ep-1", 1, asMember("subscriber"))], "ep-1");
    const cta = await screen.findByText(en.paywall.continueSubscribe, undefined, LONG);

    const href = cta.closest("a")?.getAttribute("href") ?? "";
    expect(href.startsWith("/checkout?")).toBe(true);
    const qs = new URLSearchParams(href.split("?")[1]);
    expect(qs.get("show")).toBe("the-scarlet-oath");
    expect(qs.get("ep")).toBe("ep-1");
    expect(tokenFetches()).toEqual([]);
  });

  it("with several plans on sale the wall is the plan chooser (#537) — still no token fetched", async () => {
    const tier = (key: "standard" | "premium" | "superfan", priceCents: number) => ({
      key,
      priceCents,
      currency: "USD" as const,
      isDefault: key === "premium",
    });
    render(
      <Player
        episodes={[episode("ep-1", 1, asMember("subscriber"))]}
        initialEpisodeId="ep-1"
        mode="member"
        showId="show-1"
        showSlug="the-scarlet-oath"
        showTitle="The Scarlet Oath"
        freeMode={false}
        tierOffer={{
          tiers: [tier("standard", 1499), tier("premium", 2500), tier("superfan", 4900)],
          greetings: false,
        }}
      />,
    );

    const group = await screen.findByRole("radiogroup", undefined, LONG);
    expect(group.querySelectorAll('input[type="radio"]')).toHaveLength(3);
    expect(screen.queryByText(en.paywall.continueSubscribe)).toBeNull();
    expect(tokenFetches()).toEqual([]);
  });

  it("nothing was free: no 'Free episodes complete' badge, the kicker asks for the membership", async () => {
    renderMember(
      [episode("ep-1", 1, asMember("subscriber")), episode("ep-2", 2, asMember("subscriber"))],
      "ep-2",
    );
    await screen.findByText(en.paywall.continueSubscribe, undefined, LONG);

    expect(screen.queryByText(en.paywall.allFreeWatched)).toBeNull();
    expect(screen.queryByText(en.paywall.continueWatching)).toBeNull();
    expect(screen.getByText(en.paywall.becomeMemberKicker)).toBeTruthy();
  });

  it("after a free episode the badge and the kicker stay as they were", async () => {
    renderMember(
      [episode("ep-1", 1, asMember("free")), episode("ep-2", 2, asMember("subscriber"))],
      "ep-2",
    );
    await screen.findByText(en.paywall.continueSubscribe, undefined, LONG);

    expect(screen.getByText(en.paywall.allFreeWatched)).toBeTruthy();
    expect(screen.getByText(en.paywall.continueWatching)).toBeTruthy();
    expect(screen.queryByText(en.paywall.becomeMemberKicker)).toBeNull();
  });

  it("the series-end paywall over an episode the member just watched keeps «Free episodes complete»", async () => {
    // One member episode, played to its end: the member's series-end
    // paywall. Nothing PRECEDES the episode, but the episode itself was open
    // to the account — "nothing was free" would be untrue here.
    render(
      <Player
        episodes={[episode("ep-1", 1, asMember("member"))]}
        initialEpisodeId="ep-1"
        mode="member"
        showId="show-1"
        showSlug="the-scarlet-oath"
        showTitle="The Scarlet Oath"
        autoplay
        freeMode={false}
      />,
    );
    const video = (await screen.findByTestId("mux-video", undefined, LONG)) as HTMLVideoElement;
    const c = clock(video, 600);
    act(() => {
      video.dispatchEvent(new Event("playing"));
    });
    await c.end();
    await screen.findByText(en.paywall.continueSubscribe, undefined, LONG);

    expect(screen.getByText(en.paywall.allFreeWatched)).toBeTruthy();
    expect(screen.getByText(en.paywall.continueWatching)).toBeTruthy();
    expect(screen.queryByText(en.paywall.becomeMemberKicker)).toBeNull();
  });
});

describe("Player → a subscriber's 403 subscribe_required (#462)", () => {
  it("shows the tier paywall — no «Preview complete», no «Create a free account»", async () => {
    // The subscription lapsed mid-visit: the page rendered mode="subscriber",
    // the token route now answers the paywall's 403.
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/playback-token")) {
          return {
            ok: false,
            status: 403,
            json: async () => ({ error: "Not authorized", reason: "subscribe_required" }),
          } as unknown as Response;
        }
        throw new Error(`offline: ${url}`);
      }),
    );
    render(
      <Player
        episodes={[episode("ep-1", 1, { tier: "subscriber", accountTier: "subscriber" })]}
        initialEpisodeId="ep-1"
        mode="subscriber"
        showId="show-1"
        showSlug="the-scarlet-oath"
        showTitle="The Scarlet Oath"
        freeMode={false}
      />,
    );
    await screen.findByText(en.paywall.subscribeBody, undefined, LONG);

    expect(screen.queryByText(en.paywall.previewComplete)).toBeNull();
    expect(screen.queryByText(en.paywall.signUpToContinue)).toBeNull();
    expect(screen.queryByText(/Create a free account/)).toBeNull();
    // Nothing on this show was open without a subscription: no badge, the
    // kicker asks for the membership — the episode in view does not count.
    expect(screen.queryByText(en.paywall.allFreeWatched)).toBeNull();
    expect(screen.getByText(en.paywall.becomeMemberKicker)).toBeTruthy();
  });
});

// #466 (VPPA) — the Meta events the player sends name no video: no show or
// episode title, slug or id goes to the ad network, only what kind of event
// it is. The pixel-ready deferral runs its callback here, so what is read is
// the REAL argument list trackPixel receives.
describe("Player → Meta events name no video (#466)", () => {
  const LEAD_KEY = "matio:fb:lead";
  // Everything in this render that identifies the show or the episode.
  const IDENTIFIERS = [
    "the-scarlet-oath",
    "The Scarlet Oath",
    "show-1",
    "ep-1",
    "pb-1",
    "Episode 1",
  ];

  beforeEach(() => {
    vi.mocked(trackPixel).mockClear();
    vi.mocked(onPixelReady).mockImplementation((cb: () => void) => {
      cb();
      return () => undefined;
    });
    localStorage.removeItem(LEAD_KEY);
  });

  afterEach(() => {
    vi.mocked(onPixelReady).mockImplementation(() => () => undefined);
    localStorage.removeItem(LEAD_KEY);
  });

  const sent = (event: string) =>
    vi.mocked(trackPixel).mock.calls.filter(([name]) => name === event);

  function expectNoVideo(calls: unknown[]) {
    const wire = JSON.stringify(calls);
    for (const id of IDENTIFIERS) expect(wire, id).not.toContain(id);
  }

  it("ViewContent on the first playing frame carries the content type only", async () => {
    renderPlayer("horizontal");
    const video = await screen.findByTestId("mux-video");

    fireEvent.playing(video);

    const calls = sent("ViewContent");
    expect(calls).toEqual([["ViewContent", { content_type: "product" }]]);
    expectNoVideo(calls);
  });

  it("Lead at the end of episode 1 carries its category and type only", async () => {
    renderPlayer("horizontal");
    const video = (await screen.findByTestId("mux-video")) as HTMLVideoElement;
    await waitFor(() => expect(probe.inits).toHaveLength(1));
    const c = clock(video, 600);

    await c.end();

    const calls = sent("Lead");
    expect(calls).toEqual([
      [
        "Lead",
        { content_category: "first_episode_finished", content_type: "product" },
      ],
    ]);
    expectNoVideo(calls);
  });
});

// #542: an episode's video can be replaced while a viewer watches. The token
// route signs for whatever asset is live at that moment and names its id in
// the body; the player must hand <MuxVideo> that id TOGETHER with the token,
// at every site that installs a token — and never remount the element to do
// it (the refresh's own nonce remount aside). A shorter new cut must not end
// the episode on a resume or a refresh restore.
describe("Player — a replaced video swaps in with its token (#542)", () => {
  // Token responses: `ids[episodeId]` is a list of playback ids handed out in
  // turn (the last one repeats); undefined = an older deploy without the field.
  function serveTokens(
    ids: Record<string, Array<string | undefined>>,
    expiresIn = 3600,
  ) {
    const calls: Record<string, number> = {};
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/playback-token")) {
        const ep = new URL(url, "http://localhost").searchParams.get("episode_id")!;
        const n = (calls[ep] = (calls[ep] ?? 0) + 1);
        const list = ids[ep] ?? [undefined];
        const playbackId = list[Math.min(n, list.length) - 1];
        return {
          ok: true,
          status: 200,
          json: async () => ({
            token: `tok-${ep}-${n}`,
            expiresIn,
            mode: "member",
            ...(playbackId === undefined ? {} : { playbackId }),
          }),
        } as unknown as Response;
      }
      throw new Error(`offline: ${url}`);
    });
  }

  // Every render of every <MuxVideo> carried a pair the route actually
  // issued — never a token beside another asset's id.
  function expectPairsIssuedTogether(issued: Record<string, string>) {
    for (const r of probe.renders) {
      if (r.token === undefined) continue;
      expect(issued[String(r.token)], `token ${String(r.token)}`).toBe(r.playbackId);
    }
  }

  beforeEach(() => {
    vi.mocked(capturePostHog).mockClear();
    actions.saveWatchProgress.mockClear();
    nav.replace.mockClear();
    setConsent(false);
  });

  it.each(["horizontal", "vertical"] as const)(
    "[%s] T-P1: a refresh that names a new id installs it together with its token",
    async (orientation) => {
      mockViewport(orientation === "vertical");
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
      });
      try {
        // A 70s token: the refresh fires 10s after install (60s lead).
        serveTokens({ "ep-1": [undefined, "pb-new"] }, 70);
        renderPlayer(orientation);
        await advanceUntil(() => probe.inits.length === 1);
        expect(probe.inits[0].playbackId).toBe("pb-1");
        const first = probe.inits[0].el;
        clock(first, 600).seek(120);

        await act(async () => {
          await vi.advanceTimersByTimeAsync(10_500);
        });
        await advanceUntil(() => probe.inits.length === 2);
        expect(tokenFetches()).toEqual(["ep-1", "ep-1"]);
        expect(probe.inits[1].playbackId).toBe("pb-new");
        expect(probe.lastProps).toMatchObject({
          playbackId: "pb-new",
          tokens: { playback: "tok-ep-1-2" },
        });
        expectPairsIssuedTogether({ "tok-ep-1-1": "pb-1", "tok-ep-1-2": "pb-new" });
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("T-P2: a response without the field keeps the page's id — initial fetch and refresh", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
    });
    try {
      serveTokens({ "ep-1": [undefined] }, 70);
      renderPlayer("horizontal");
      await advanceUntil(() => probe.inits.length === 1);
      clock(probe.inits[0].el, 600).seek(120);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_500);
      });
      await advanceUntil(() => probe.inits.length === 2);
      expect(probe.inits.map((i) => i.playbackId)).toEqual(["pb-1", "pb-1"]);
      expect(probe.lastProps).toMatchObject({
        playbackId: "pb-1",
        tokens: { playback: "tok-ep-1-2" },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["horizontal", "vertical"] as const)(
    "[%s] T-P3: initial fetch, prefetch, preloader and the gapless advance all use the id the route named",
    async (orientation) => {
      mockViewport(orientation === "vertical");
      serveTokens({ "ep-1": ["pb-new-1"], "ep-2": ["pb-new-2"] });
      renderPlayer(orientation);
      const video = (await screen.findByTestId("mux-video")) as HTMLVideoElement;
      await waitFor(() => expect(probe.inits).toHaveLength(1));
      // The initial fetch: the named id, not the page's pb-1.
      expect(probe.inits[0].playbackId).toBe("pb-new-1");
      const c = clock(video, 600);

      // The prefetch 40s from the end warms the NEW id in the preloader.
      c.seek(560);
      await waitFor(() => expect(tokenFetches()).toEqual(["ep-1", "ep-2"]));
      await waitFor(() =>
        expect(
          [...document.querySelectorAll("video")]
            .filter((v) => v !== video)
            .map((v) => v.getAttribute("src")),
        ).toEqual(["https://stream.mux.com/pb-new-2.m3u8"]),
      );

      // The gapless advance installs it on the SAME element, with the
      // prefetched token — no further fetch, no remount.
      await c.end();
      await waitFor(() =>
        expect(
          probe.inits.some((i) => i.el === video && i.playbackId === "pb-new-2"),
        ).toBe(true),
      );
      expect(visibleVideo()).toBe(video);
      expect(tokenFetches()).toEqual(["ep-1", "ep-2"]);
      expect(probe.inits.some((i) => i.playbackId === "pb-2")).toBe(false);
      expectPairsIssuedTogether({ "tok-ep-1-1": "pb-new-1", "tok-ep-2-1": "pb-new-2" });
    },
  );

  it.each(["horizontal", "vertical"] as const)(
    "[%s] T-P4: a refresh onto a shorter cut restores before its end — no ended, no advance, no completed",
    async (orientation) => {
      mockViewport(orientation === "vertical");
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
      });
      try {
        serveTokens({ "ep-1": [undefined, "pb-short"] }, 70);
        renderPlayer(orientation);
        await advanceUntil(() => probe.inits.length === 1);
        // 500s into a 600s cut, playing.
        const c1 = clock(probe.inits[0].el, 600);
        c1.setPaused(false);
        c1.seek(500);

        await act(async () => {
          await vi.advanceTimersByTimeAsync(10_500);
        });
        await advanceUntil(() => probe.inits.length === 2);
        const fresh = probe.inits[1].el;
        expect(probe.inits[1].playbackId).toBe("pb-short");

        // The new asset is 400s long: the saved 500 lies past its end.
        const c2 = clock(fresh, 400);
        await act(async () => {
          fresh.dispatchEvent(new Event("loadedmetadata"));
        });
        expect(fresh.currentTime).toBe(395);
        c2.seek(395);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1_000);
        });

        // Still on episode 1, on the same element: nothing ended, nothing
        // advanced (the next episode's prefetch inside the last 45s is the
        // ordinary warm-up, not an advance).
        expect(fresh.ended).toBe(false);
        expect(visibleVideo()).toBe(fresh);
        expect(probe.inits.filter((i) => i.el === fresh).map((i) => i.playbackId)).toEqual([
          "pb-short",
        ]);
        expect(nav.replace).not.toHaveBeenCalledWith(
          expect.stringContaining("ep=ep-2"),
          expect.anything(),
        );
        expect(capturePostHog).not.toHaveBeenCalledWith(
          "episode_auto_advanced",
          expect.anything(),
        );
        expect(
          actions.saveWatchProgress.mock.calls.some((args) =>
            (args as unknown[])[2] === true,
          ),
        ).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each(["horizontal", "vertical"] as const)(
    "[%s] T-P5: an initial resume past the end of a shorter cut lands before its end",
    async (orientation) => {
      mockViewport(orientation === "vertical");
      serveTokens({ "ep-1": ["pb-short"] });
      renderPlayer(orientation, { resumeSeconds: 590 });
      const video = (await screen.findByTestId("mux-video")) as HTMLVideoElement;
      await waitFor(() => expect(probe.inits).toHaveLength(1));
      clock(video, 300);
      await act(async () => {
        video.dispatchEvent(new Event("loadedmetadata"));
      });
      expect(video.currentTime).toBe(295);
      expect(video.ended).toBe(false);
      expect(tokenFetches()).toEqual(["ep-1"]);
      expect(
        actions.saveWatchProgress.mock.calls.some((args) =>
          (args as unknown[])[2] === true,
        ),
      ).toBe(false);
    },
  );

  it("an ordinary resume inside the cut still seeks exactly there", async () => {
    renderPlayer("horizontal", { resumeSeconds: 120 });
    const video = (await screen.findByTestId("mux-video")) as HTMLVideoElement;
    await waitFor(() => expect(probe.inits).toHaveLength(1));
    clock(video, 600);
    await act(async () => {
      video.dispatchEvent(new Event("loadedmetadata"));
    });
    expect(video.currentTime).toBe(120);
  });
});
