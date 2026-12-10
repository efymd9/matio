import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// #462 — what the watch page hands the player, per viewer. The player locks
// episodes CLIENT-SIDE from the `tier` prop and picks its wall by `mode`, so
// these two props ARE the access decision on the web (the token route is the
// belt-and-braces behind them). The rule itself is the real one
// (lib/episode-access.ts) and so is the kill-switch (lib/free-mode.ts, read
// from the env); everything else the page reaches for is faked, and the
// <Player> element it returns is read instead of rendered.

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  userId: null as string | null,
  subscriber: false,
  // The page's reads, in order: the show, its seasons, the ready episodes
  // (then, signed in only: the email, the watch progress). Each chain
  // resolves to the next queued result, whichever builder methods it walks.
  queue: [] as unknown[][],
  findTrialSession: vi.fn(),
  applyUserAttribution: vi.fn(async () => undefined),
  // #469 — the cached catalog the prefix redirect reads on a miss.
  catalog: ["the-scarlet-oath", "the-heather-oath-two-blades"],
  getPublishedShows: vi.fn(async () => h.catalog.map((slug) => ({ slug }))),
  permanentRedirect: vi.fn((to: string) => {
    throw new Error(`permanentRedirect:${to}`);
  }),
}));

vi.mock("@/db", () => {
  const chain = (result: unknown[]) => {
    const c: Record<string, unknown> = {};
    for (const m of ["from", "innerJoin", "where", "orderBy", "limit"]) c[m] = () => c;
    c.then = (ok: (v: unknown[]) => unknown, ko: (e: unknown) => unknown) =>
      Promise.resolve(result).then(ok, ko);
    return c;
  };
  return { db: { select: () => chain(h.queue.shift() ?? []) } };
});
vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: h.userId }) }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => new Headers({ "user-agent": "Mozilla/5.0 Safari" }),
}));
vi.mock("next/server", () => ({ userAgent: () => ({ isBot: false }) }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound");
  },
  permanentRedirect: h.permanentRedirect,
}));
vi.mock("@/lib/catalog", () => ({ getPublishedShows: h.getPublishedShows }));
vi.mock("@/components/watch/player", () => ({ Player: () => null }));
vi.mock("@/components/watch/watch-shell", () => ({
  WatchShell: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/site/complete-registration-pixel", () => ({
  CompleteRegistrationPixel: () => null,
}));
vi.mock("@/components/site/purchase-beacon", () => ({ PurchaseBeacon: () => null }));
vi.mock("@/components/site/icon", () => ({ Icon: () => null }));
vi.mock("@/lib/checkout-return-verify", () => ({ verifyCheckoutReturn: async () => null }));
vi.mock("@/lib/mux-token", () => ({ muxThumbnailUrl: () => null }));
vi.mock("@/lib/i18n/server", () => ({ getDict: async () => ({ t: {} }) }));
vi.mock("@/lib/admin", () => ({ getOrSyncCurrentUser: async () => null }));
vi.mock("@/lib/attribution", () => ({
  applyUserAttribution: h.applyUserAttribution,
  readAttributionCookies: async () => ({ first: {}, last: {} }),
}));
// #537 — the plans on sale, as getTierOffer builds them from the env; a
// fixed three-tier offer here, so each branch's share of it is what is read.
const OFFER = {
  tiers: [
    { key: "standard", priceCents: 1499, currency: "USD", isDefault: false },
    { key: "premium", priceCents: 2500, currency: "USD", isDefault: true },
    { key: "superfan", priceCents: 4900, currency: "USD", isDefault: false },
  ],
  greetings: false,
};
vi.mock("@/lib/checkout-session", () => ({
  getPublishableKey: () => null,
  getTierOffer: () => structuredClone(OFFER),
}));
vi.mock("@/lib/wallet-checkout", () => ({ walletCheckoutEnabled: () => false }));
vi.mock("@/lib/subscription-access", () => ({
  hasActiveSubscription: async () => h.subscriber,
}));
vi.mock("@/lib/trial", () => ({
  TRIAL_COOKIE: "trial_session",
  findTrialSession: h.findTrialSession,
  linkTrialSessionsToCurrentUser: async () => undefined,
}));
vi.mock("@/lib/visitor", () => ({ linkVisitorToUser: async () => undefined }));

import { Player } from "@/components/watch/player";
import WatchPage from "./page";

type Access = "free" | "member" | "subscriber";

function episodeRow(n: number, access: Access) {
  return {
    id: `ep-${n}`,
    seasonId: "season-1",
    number: n,
    title: `Episode ${n}`,
    description: null,
    durationSeconds: 600,
    muxPlaybackId: `pb-${n}`,
    muxPlaybackPolicy: "signed",
    status: "ready",
    access,
    introStartSeconds: null,
    introEndSeconds: null,
    branchOfEpisodeId: null,
    forkPromptEn: null,
    forkPromptEs: null,
    forkWindowSeconds: 10,
  };
}

type PlayerProps = {
  mode: string;
  autoplay: boolean;
  episodes: Array<{
    id: string;
    tier: Access;
    accountTier?: Access;
    introStartSeconds?: number | null;
    introEndSeconds?: number | null;
  }>;
  accountUnlocks?: number;
  signupGate?: boolean;
  freeMode?: boolean;
  tierOffer?: { tiers: Array<{ key: string }>; greetings: boolean };
};

function findPlayer(node: ReactNode): PlayerProps | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findPlayer(child);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  const el = node as ReactElement<{ children?: ReactNode }>;
  if (el.type === Player) return el.props as unknown as PlayerProps;
  return findPlayer(el.props.children);
}

async function render(
  access: Access[],
  patch: (row: ReturnType<typeof episodeRow>, i: number) => Record<string, unknown> = (r) => r,
): Promise<PlayerProps> {
  h.queue = [
    [{ id: "show-1", slug: "the-scarlet-oath", title: "The Scarlet Oath", orientation: "horizontal" }],
    [{ id: "season-1", number: 1, title: null }],
    access.map((a, i) => patch(episodeRow(i + 1, a), i)),
    // Signed in only: the reminder form's email, then the resume point.
    [{ email: "viewer@example.invalid" }],
    [],
  ];
  const page = await WatchPage({
    params: Promise.resolve({ showSlug: "the-scarlet-oath" }),
    searchParams: Promise.resolve({}),
  });
  const player = findPlayer(page);
  if (!player) throw new Error("the page rendered no <Player>");
  return player;
}

const tiers = (p: PlayerProps) => p.episodes.map((e) => e.tier);
const accountTiers = (p: PlayerProps) => p.episodes.map((e) => e.accountTier);

beforeEach(() => {
  h.userId = null;
  h.subscriber = false;
  h.findTrialSession.mockReset().mockResolvedValue(null);
  h.applyUserAttribution.mockClear();
  h.getPublishedShows.mockClear();
  h.permanentRedirect.mockClear();
  vi.stubEnv("PAYMENTS_ENABLED", "1");
  vi.stubEnv("REQUIRE_SIGNUP", "");
});

// A slug that is not a show: the page's first read comes back empty and the
// rest of the queue is never reached.
async function openMissing(
  showSlug: string,
  query: Record<string, string | string[] | undefined> = {},
): Promise<string> {
  h.queue = [[]];
  try {
    await WatchPage({
      params: Promise.resolve({ showSlug }),
      searchParams: Promise.resolve(query),
    });
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error("the page rendered a show that does not exist");
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/watch — paid mode: registration first, then the paywall (#462)", () => {
  it("an anonymous viewer on an all-subscriber show gets the sign-up wall — not the 60s preview", async () => {
    const player = await render(["subscriber", "subscriber", "subscriber"]);

    // mode="free" + tier "member" = the SignupWall, prop-driven, no token
    // fetch. Before #462 this show rendered mode="trial": the 60s preview.
    expect(player.mode).toBe("free");
    expect(tiers(player)).toEqual(["member", "member", "member"]);
    // A walled start skips the autoplay probe it could never use.
    expect(player.autoplay).toBe(false);
    // An account opens none of these episodes — the wall must not promise any.
    expect(player.accountUnlocks).toBe(0);
    expect(player.freeMode).toBe(false);
    // …and what they ask once signed in: the paywall. The wall's "the
    // membership comes next" copy and the «Subscribe» rows read this.
    expect(accountTiers(player)).toEqual(["subscriber", "subscriber", "subscriber"]);
    expect(h.applyUserAttribution).not.toHaveBeenCalled();
  });

  it("a free first episode still plays anonymously; the rest asks for an account", async () => {
    const player = await render(["free", "member", "subscriber"]);

    expect(player.mode).toBe("free");
    expect(tiers(player)).toEqual(["free", "member", "member"]);
    expect(player.autoplay).toBe(true);
    // Only the member episode is what an account really opens.
    expect(player.accountUnlocks).toBe(1);
    expect(accountTiers(player)).toEqual(["free", "member", "subscriber"]);
  });

  it("a signed-in non-subscriber meets the same episodes as the paywall", async () => {
    h.userId = "user_1";
    const player = await render(["subscriber", "subscriber"]);

    // mode="member" + tier "subscriber" = the Paywall.
    expect(player.mode).toBe("member");
    expect(tiers(player)).toEqual(["subscriber", "subscriber"]);
    expect(accountTiers(player)).toEqual(["subscriber", "subscriber"]);
    // The paywall here sends them straight to /checkout, past /subscribe —
    // so the account's attribution is stamped on this page, in paid mode too.
    expect(h.applyUserAttribution).toHaveBeenCalledWith("user_1");
  });

  it("a subscriber plays", async () => {
    h.userId = "user_1";
    h.subscriber = true;
    const player = await render(["subscriber", "subscriber"]);

    expect(player.mode).toBe("subscriber");
  });
});

describe("/watch — the plans the paywall may offer (#537)", () => {
  const keys = (p: PlayerProps) => p.tierOffer?.tiers.map((t) => t.key);

  it("a signed-in non-subscriber gets the whole offer", async () => {
    h.userId = "user_1";
    const player = await render(["subscriber"]);

    expect(player.mode).toBe("member");
    expect(keys(player)).toEqual(["standard", "premium", "superfan"]);
    expect(player.tierOffer?.greetings).toBe(false);
  });

  it("a subscriber (the wall only if the subscription lapses mid-visit) gets the default plan alone", async () => {
    h.userId = "user_1";
    h.subscriber = true;
    const player = await render(["subscriber"]);

    expect(player.mode).toBe("subscriber");
    expect(keys(player)).toEqual(["premium"]);
  });

  it("an anonymous viewer gets nothing — the sign-up wall comes first", async () => {
    const player = await render(["subscriber"]);

    expect(player.mode).toBe("free");
    expect(player.tierOffer).toBeUndefined();
  });

  it("payments off: no offer on any branch", async () => {
    vi.stubEnv("PAYMENTS_ENABLED", "");
    h.userId = "user_1";
    expect((await render(["subscriber"])).tierOffer).toBeUndefined();
    h.subscriber = true;
    expect((await render(["subscriber"])).tierOffer).toBeUndefined();
  });
});

describe("/watch — a truncated slug is a 308 to the real show (#469)", () => {
  it("`the-scarlet-oa..?ep=…&utm_source=youtube` → 308 /watch/the-scarlet-oath with the query kept", async () => {
    const outcome = await openMissing("the-scarlet-oa..", {
      ep: "ep-2",
      utm_source: "youtube",
    });

    expect(outcome).toBe(
      "permanentRedirect:/watch/the-scarlet-oath?ep=ep-2&utm_source=youtube",
    );
    expect(h.permanentRedirect).toHaveBeenCalledWith(
      "/watch/the-scarlet-oath?ep=ep-2&utm_source=youtube",
    );
    expect(h.getPublishedShows).toHaveBeenCalledTimes(1);
  });

  it("an unknown, ambiguous or short slug is still a 404", async () => {
    expect(await openMissing("nonexistent-show")).toBe("notFound");
    expect(await openMissing("the-s")).toBe("notFound");
    h.catalog = ["the-scarlet-oath", "the-scarlet-oath-season-2"];
    expect(await openMissing("the-scarlet-oa..")).toBe("notFound");
    expect(h.permanentRedirect).not.toHaveBeenCalled();
  });

  it("a show that exists never consults the catalog", async () => {
    await render(["subscriber"]);
    expect(h.getPublishedShows).not.toHaveBeenCalled();
    expect(h.permanentRedirect).not.toHaveBeenCalled();
  });
});

describe("/watch — free mode is unchanged by #462", () => {
  beforeEach(() => {
    vi.stubEnv("PAYMENTS_ENABLED", "");
  });

  it("signup gate, anonymous: free plays, everything above it is the sign-up wall", async () => {
    vi.stubEnv("REQUIRE_SIGNUP", "1");
    const player = await render(["free", "member", "subscriber"]);

    expect(player.mode).toBe("free");
    expect(tiers(player)).toEqual(["free", "member", "member"]);
    expect(player.signupGate).toBe(true);
    // With payments off an account opens both — the wall's count as before.
    expect(player.accountUnlocks).toBe(2);
  });

  it("signup gate, signed in: member mode, where nothing is locked", async () => {
    vi.stubEnv("REQUIRE_SIGNUP", "1");
    h.userId = "user_1";
    const player = await render(["free", "member", "subscriber"]);

    expect(player.mode).toBe("member");
    expect(tiers(player)).toEqual(["free", "member", "member"]);
    expect(h.applyUserAttribution).toHaveBeenCalledWith("user_1");
  });

  it("open free mode: everything is free for an anonymous viewer", async () => {
    const player = await render(["free", "member", "subscriber"]);

    expect(player.mode).toBe("free");
    expect(tiers(player)).toEqual(["free", "free", "free"]);
    expect(player.accountUnlocks).toBe(0);
  });
});

// #542: an episode's video was replaced with a shorter cut and its stored
// intro marks now reach past the end — «Skip intro» would seek there and end
// the episode. The player gets no marks for it; the rows are left alone.
describe("/watch — intro marks that no longer fit are hidden (#542)", () => {
  it("drops marks past the episode's length, keeps the ones inside it", async () => {
    const player = await render(["free", "free", "free"], (row, i) =>
      i === 0
        ? { ...row, durationSeconds: 300, introStartSeconds: 280, introEndSeconds: 320 }
        : i === 1
          ? { ...row, durationSeconds: 600, introStartSeconds: 5, introEndSeconds: 40 }
          : { ...row, durationSeconds: null, introStartSeconds: 5, introEndSeconds: 40 },
    );

    expect(
      player.episodes.map((e) => [e.introStartSeconds, e.introEndSeconds]),
    ).toEqual([
      [null, null],
      [5, 40],
      [5, 40],
    ]);
  });
});
