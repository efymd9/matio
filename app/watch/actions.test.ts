import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// The web's progress action after its core moved to lib/watch-progress.ts.
// What must not have changed: an anonymous call is a silent no-op, a
// signed-in call hands the SAME arguments to the shared write, and the
// action's return stays void whatever the write decides — the player fires
// it every 10s and never reads an answer.
const h = vi.hoisted(() => ({
  userId: null as string | null,
  cookie: undefined as string | undefined,
  save: vi.fn(),
  // The REAL shared progress write, for the one case that must prove what
  // it decides (#476) — set by the module mock below.
  realSave: undefined as unknown as (...args: unknown[]) => Promise<unknown>,
  saveSegments: vi.fn(),
  select: vi.fn(),
  insert: vi.fn(),
  update: vi.fn(() => ({ set: () => ({ where: async () => undefined }) })),
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: h.userId }),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => (h.cookie ? { value: h.cookie } : undefined) }),
  headers: async () => new Headers(),
}));
vi.mock("@/db", () => ({
  db: {
    select: h.select,
    insert: h.insert,
    update: () => h.update(),
  },
}));
vi.mock("@/db/schema", () => ({
  episodes: {},
  seasons: {},
  showReminders: {},
  shows: {},
  trialSessions: {},
  watchDays: {},
  watchProgress: {},
  watchSegments: {},
}));
vi.mock("drizzle-orm", () => ({
  and: () => undefined,
  eq: () => undefined,
  gt: () => undefined,
  isNull: () => undefined,
  sql: () => undefined,
}));
vi.mock("@/lib/visitor", () => ({ stampVisitorWallSeen: vi.fn() }));
vi.mock("@/lib/i18n/server", () => ({ getLocale: async () => "en" }));
vi.mock("@/lib/subscription-access", () => ({ hasActiveSubscription: vi.fn() }));
vi.mock("@/lib/episode-access", async (importOriginal) => {
  // resolveEffectiveTier is pure and IS the subject of the gate cases —
  // stubbing it would test the stub.
  const actual = await importOriginal<typeof import("@/lib/episode-access")>();
  return {
    resolveEffectiveTier: actual.resolveEffectiveTier,
    getOrderedReadyEpisodeIds: vi.fn(),
  };
});
vi.mock("@/lib/trial", () => ({
  TRIAL_COOKIE: "trial_session",
  getClientIp: () => "unknown",
  hashClientIp: () => "hashed",
  stampSignupWall: vi.fn(),
}));
vi.mock("@/lib/watch-progress", async (importOriginal) => {
  // The clamp is the real one — saveTrialPosition must keep sharing it.
  const actual = await importOriginal<typeof import("@/lib/watch-progress")>();
  h.realSave = actual.saveWatchProgressForUser as typeof h.realSave;
  return { ...actual, saveWatchProgressForUser: h.save };
});
vi.mock("@/lib/watch-segments-write", () => ({
  saveWatchSegmentsFor: h.saveSegments,
}));

import {
  markSignupWallShown,
  saveTrialPosition,
  saveWatchProgress,
  saveWatchSegments,
  subscribeToShowReminder,
} from "./actions";

const EPISODE = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";


beforeEach(() => {
  h.userId = null;
  h.cookie = undefined;
  h.save.mockReset().mockResolvedValue("saved");
  h.saveSegments.mockReset().mockResolvedValue({ outcome: "saved", accepted: 1 });
  h.select.mockReset();
  h.insert.mockReset();
  h.update = vi.fn(() => ({ set: () => ({ where: async () => undefined }) }));
  vi.stubEnv("PAYMENTS_ENABLED", "");
  vi.stubEnv("REQUIRE_SIGNUP", "");
  vi.stubEnv("APP_FREE_WITH_ACCOUNT", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("saveWatchProgress (web server action)", () => {
  it("is a silent no-op for an anonymous caller", async () => {
    await expect(saveWatchProgress(EPISODE, 12, false)).resolves.toBeUndefined();
    expect(h.save).not.toHaveBeenCalled();
  });

  it("hands the signed-in user's save to the shared write, arguments untouched", async () => {
    h.userId = "user_1";
    await expect(saveWatchProgress(EPISODE, 12.7, true)).resolves.toBeUndefined();
    expect(h.save).toHaveBeenCalledTimes(1);
    expect(h.save).toHaveBeenCalledWith("user_1", EPISODE, 12.7, true, { paymentsOn: false });
  });

  it("stays void when the write refuses — the player never reads an answer", async () => {
    h.userId = "user_1";
    for (const outcome of ["invalid_position", "not_found", "forbidden"]) {
      h.save.mockResolvedValueOnce(outcome);
      await expect(saveWatchProgress(EPISODE, 12, false)).resolves.toBeUndefined();
    }
  });
});

// #476: APP_FREE_WITH_ACCOUNT=1 makes the APP free for any account while the
// site charges. The web's save must not hear of it — it hands the write the
// SITE's view of payments, so a non-subscriber's save on a subscriber
// episode stays refused. Through the real shared write, down to the fake
// database: the refusal is what the write itself answers, not a stub's.
describe("saveWatchProgress — the app's lever never reaches the web (#476)", () => {
  it("still refuses a non-subscriber on a subscriber episode with payments AND APP_FREE_WITH_ACCOUNT on", async () => {
    vi.stubEnv("PAYMENTS_ENABLED", "1");
    vi.stubEnv("APP_FREE_WITH_ACCOUNT", "1");
    h.userId = "user_1";
    h.save.mockImplementation(h.realSave);
    h.select.mockReturnValueOnce(
      episodeRow([{ id: EPISODE, showId: "show-1", access: "subscriber", durationSeconds: 600 }]),
    );
    const { hasActiveSubscription } = await import("@/lib/subscription-access");
    vi.mocked(hasActiveSubscription).mockResolvedValueOnce(false);

    await expect(saveWatchProgress(EPISODE, 12, false)).resolves.toBeUndefined();

    expect(h.save).toHaveBeenCalledWith("user_1", EPISODE, 12, false, { paymentsOn: true });
    await expect(h.save.mock.results[0].value).resolves.toBe("forbidden");
    expect(hasActiveSubscription).toHaveBeenCalledWith("user_1");
    expect(h.insert).not.toHaveBeenCalled();
  });
});

// The retention flush after its core moved to lib/watch-segments-write.ts.
// The action keeps exactly ONE decision — who may flush from the web — and
// the contract the player relies on: void, never a throw.
describe("saveWatchSegments (web server action)", () => {
  it("hands a signed-in flush to the shared write as the user, arguments untouched", async () => {
    h.userId = "user_1";
    await expect(saveWatchSegments(EPISODE, [1, 2])).resolves.toBeUndefined();
    expect(h.saveSegments).toHaveBeenCalledTimes(1);
    expect(h.saveSegments).toHaveBeenCalledWith(
      { kind: "user", userId: "user_1", paymentsOn: false },
      EPISODE,
      [1, 2],
    );
  });

  it("hands the write the SITE's view of payments — the app's lever does not leak in (#476)", async () => {
    vi.stubEnv("PAYMENTS_ENABLED", "1");
    vi.stubEnv("APP_FREE_WITH_ACCOUNT", "1");
    h.userId = "user_1";
    await saveWatchSegments(EPISODE, [1]);
    expect(h.saveSegments).toHaveBeenCalledWith(
      { kind: "user", userId: "user_1", paymentsOn: true },
      EPISODE,
      [1],
    );
  });

  it("flushes an anonymous viewer by trial cookie in open free mode, with no positional gate", async () => {
    h.cookie = "trial-token";
    await expect(saveWatchSegments(EPISODE, [3])).resolves.toBeUndefined();
    expect(h.saveSegments).toHaveBeenCalledWith(
      {
        kind: "anonymous",
        sessionToken: "trial-token",
        maxPosition: null,
        freeTierOnly: false,
      },
      EPISODE,
      [3],
    );
  });

  it("asks the write to accept only a free episode under the signup gate (#198)", async () => {
    vi.stubEnv("REQUIRE_SIGNUP", "1");
    h.cookie = "trial-token";

    await expect(saveWatchSegments(EPISODE, [3])).resolves.toBeUndefined();

    // The tier itself is checked inside the write, on the episode row it
    // already reads — the action only states which rule applies, so the two
    // surfaces cannot disagree about what "playable" means.
    expect(h.saveSegments).toHaveBeenCalledWith(
      {
        kind: "anonymous",
        sessionToken: "trial-token",
        maxPosition: null,
        freeTierOnly: true,
      },
      EPISODE,
      [3],
    );
  });

  it("keeps paid-mode anonymous previews off the retention curve", async () => {
    vi.stubEnv("PAYMENTS_ENABLED", "1");
    h.cookie = "trial-token";
    await expect(saveWatchSegments(EPISODE, [3])).resolves.toBeUndefined();
    expect(h.saveSegments).not.toHaveBeenCalled();
  });

  it("is a silent no-op with neither a session nor a cookie", async () => {
    await expect(saveWatchSegments(EPISODE, [3])).resolves.toBeUndefined();
    expect(h.saveSegments).not.toHaveBeenCalled();
  });

  it("stays void whatever the write decides — the player never reads an answer", async () => {
    h.userId = "user_1";
    for (const outcome of ["invalid_input", "not_found", "forbidden", "no_session"]) {
      h.saveSegments.mockResolvedValueOnce({ outcome });
      await expect(saveWatchSegments(EPISODE, [3])).resolves.toBeUndefined();
    }
  });
});

describe("saveTrialPosition still shares the position clamp", () => {
  it("drops an out-of-range position before any query", async () => {
    h.cookie = "trial-token";
    await expect(saveTrialPosition(EPISODE, -1)).resolves.toBeUndefined();
    expect(h.select).not.toHaveBeenCalled();
  });
});

// db.select(...).from(episodes).innerJoin(...).innerJoin(...).where(...).limit(1)
function episodeRow(rows: unknown[]) {
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    where: () => chain,
    limit: async () => rows,
  };
  return chain;
}

// The anonymous resume/depth write under the signup gate (#198): the same
// tier rule the token route mints from decides whether it may write at all.
describe("saveTrialPosition — the episode's tier decides for an anonymous save", () => {
  beforeEach(() => {
    h.cookie = "trial-token";
    vi.stubEnv("REQUIRE_SIGNUP", "1");
  });

  it("writes for a free episode — the one an anonymous viewer could play", async () => {
    h.select.mockReturnValueOnce(
      episodeRow([{ showId: "show-1", access: "free" }]),
    );
    const ordered = vi.mocked(
      (await import("@/lib/episode-access")).getOrderedReadyEpisodeIds,
    );
    ordered.mockResolvedValueOnce([EPISODE]);
    const update = vi.fn(() => ({ set: () => ({ where: async () => undefined }) }));
    h.update = update;

    await expect(saveTrialPosition(EPISODE, 30)).resolves.toBeUndefined();

    expect(update).toHaveBeenCalledTimes(1);
  });

  it.each([["member"], ["subscriber"]])(
    "writes nothing for a %s episode — it was walled for this viewer",
    async (access) => {
      h.select.mockReturnValueOnce(episodeRow([{ showId: "show-1", access }]));
      const update = vi.fn();
      h.update = update;

      await expect(saveTrialPosition(EPISODE, 30)).resolves.toBeUndefined();

      expect(update).not.toHaveBeenCalled();
    },
  );
});

// #462: in paid mode a subscriber episode is the sign-up wall for an
// anonymous viewer — there is no 60s preview whose capped position used to be
// written here. Only a free episode was playable, so only it may write.
describe("saveTrialPosition — paid mode, no preview (#462)", () => {
  beforeEach(() => {
    h.cookie = "trial-token";
    vi.stubEnv("PAYMENTS_ENABLED", "1");
  });

  it.each([["member"], ["subscriber"]])(
    "writes nothing for a %s episode — not even a capped preview position",
    async (access) => {
      h.select.mockReturnValueOnce(episodeRow([{ showId: "show-1", access }]));
      const update = vi.fn();
      h.update = update;

      await expect(saveTrialPosition(EPISODE, 30)).resolves.toBeUndefined();

      expect(update).not.toHaveBeenCalled();
    },
  );

  it("still writes for a free episode", async () => {
    h.select.mockReturnValueOnce(
      episodeRow([{ showId: "show-1", access: "free" }]),
    );
    vi.mocked(
      (await import("@/lib/episode-access")).getOrderedReadyEpisodeIds,
    ).mockResolvedValueOnce([EPISODE]);
    const update = vi.fn(() => ({ set: () => ({ where: async () => undefined }) }));
    h.update = update;

    await saveTrialPosition(EPISODE, 30);

    expect(update).toHaveBeenCalledTimes(1);
  });
});

describe("saveTrialPosition — open free mode, unchanged by #462", () => {
  it("writes for a subscriber episode — every episode plays anonymously", async () => {
    h.cookie = "trial-token";
    h.select.mockReturnValueOnce(
      episodeRow([{ showId: "show-1", access: "subscriber" }]),
    );
    vi.mocked(
      (await import("@/lib/episode-access")).getOrderedReadyEpisodeIds,
    ).mockResolvedValueOnce([EPISODE]);
    const update = vi.fn(() => ({ set: () => ({ where: async () => undefined }) }));
    h.update = update;

    await saveTrialPosition(EPISODE, 30);

    expect(update).toHaveBeenCalledTimes(1);
  });
});

// A server action is a public POST endpoint: anyone can call it with any
// arguments. The checks the app's /api/v1 twins answer a 400 for are shared
// here (lib/watch-progress.ts:parseWatchProgressInput, lib/is-uuid.ts,
// lib/email-address.ts), and a malformed argument ends as the action's quiet
// answer — before the database, where a non-uuid id is a 22P02 throw.
describe("the watch actions refuse malformed arguments quietly, before any query", () => {
  const forgedProgress: Array<[string, unknown[]]> = [
    ["a non-uuid episode id", ["not-a-uuid", 12, false]],
    ["an id that is not a string", [{ id: EPISODE }, 12, false]],
    ["a position that is not a number", [EPISODE, "12", false]],
    ["a completed flag that is not a boolean", [EPISODE, 12, "true"]],
    ["no arguments at all", []],
  ];

  it.each(forgedProgress)(
    "saveWatchProgress, signed in, with %s: no write, no throw",
    async (_label, args) => {
      h.userId = "user_1";
      const call = saveWatchProgress as (...a: unknown[]) => Promise<unknown>;
      await expect(call(...args)).resolves.toBeUndefined();
      expect(h.save).not.toHaveBeenCalled();
    },
  );

  it("saveWatchProgress still hands a well-formed call to the write", async () => {
    h.userId = "user_1";
    await saveWatchProgress(EPISODE, 0, false);
    expect(h.save).toHaveBeenCalledWith("user_1", EPISODE, 0, false, { paymentsOn: false });
  });

  it.each([["not-a-uuid"], [""], [undefined], [42]])(
    "saveTrialPosition with episode id %j: no query, no throw",
    async (episodeId) => {
      h.cookie = "trial-token";
      const call = saveTrialPosition as (...a: unknown[]) => Promise<unknown>;
      await expect(call(episodeId, 30)).resolves.toBeUndefined();
      expect(h.select).not.toHaveBeenCalled();
    },
  );

  it.each([["not-a-uuid"], [""], [undefined]])(
    "markSignupWallShown with show id %j: the session stamp is skipped, the visit stamp still runs",
    async (showId) => {
      h.cookie = "trial-token";
      const { stampSignupWall } = await import("@/lib/trial");
      const { stampVisitorWallSeen } = await import("@/lib/visitor");
      vi.mocked(stampSignupWall).mockClear();
      vi.mocked(stampVisitorWallSeen).mockClear();
      const call = markSignupWallShown as (...a: unknown[]) => Promise<unknown>;

      await expect(call(showId)).resolves.toBeUndefined();

      expect(stampSignupWall).not.toHaveBeenCalled();
      expect(stampVisitorWallSeen).toHaveBeenCalledTimes(1);
    },
  );

  it("markSignupWallShown with a uuid stamps the caller's session row", async () => {
    h.cookie = "trial-token";
    const { stampSignupWall } = await import("@/lib/trial");
    vi.mocked(stampSignupWall).mockClear();
    const SHOW = "5b0e7d1c-4a2f-4c3e-8d9b-0a1b2c3d4e5f";
    await markSignupWallShown(SHOW);
    expect(stampSignupWall).toHaveBeenCalledWith("trial-token", SHOW);
  });

  it.each([["not-a-uuid"], [""], [undefined], [7]])(
    "subscribeToShowReminder with show id %j answers invalid_show before any query",
    async (showId) => {
      const call = subscribeToShowReminder as (i: unknown) => Promise<unknown>;
      await expect(call({ showId, email: "fan@example.com" })).resolves.toEqual({
        ok: false,
        reason: "invalid_show",
      });
      expect(h.select).not.toHaveBeenCalled();
    },
  );

  it.each([[null], [undefined], ["a string"]])(
    "subscribeToShowReminder with input %j answers invalid_email, never throws",
    async (input) => {
      const call = subscribeToShowReminder as (i: unknown) => Promise<unknown>;
      await expect(call(input)).resolves.toEqual({ ok: false, reason: "invalid_email" });
      expect(h.select).not.toHaveBeenCalled();
    },
  );
});
