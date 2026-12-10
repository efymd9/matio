import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const sentry = vi.hoisted(() => ({ captureMessage: vi.fn() }));
vi.mock("@sentry/nextjs", () => ({ captureMessage: sentry.captureMessage }));

import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "@/db/schema";
import { fakePostgresClient, type FakeEpisodeDb } from "@/lib/test-support/fake-episode-db";
import {
  adoptReplacementModel,
  adoptReplacementQuery,
  applyAssetEvent,
  applyAssetEventModel,
  applyLegacyErroredModel,
  applyLegacyErroredQuery,
  applyLegacyReady,
  applyLegacyReadyModel,
  applyLegacyReadyQuery,
  assetEventSteps,
  clearAbandonedUploadModel,
  clearAbandonedUploadQuery,
  discardPendingModel,
  discardPendingQuery,
  failReplacementModel,
  failReplacementQuery,
  fillCreatedAssetModel,
  fillCreatedAssetQuery,
  isPlayable,
  loadEpisodeForPassthrough,
  markLegacyErroredModel,
  markLegacyErroredQuery,
  markLegacyProcessingModel,
  markLegacyProcessingQuery,
  markLegacyReadyModel,
  markLegacyReadyQuery,
  matchFromLookup,
  matchReplacement,
  matchWithoutLookup,
  promoteReadyAssetModel,
  promoteReadyAssetQuery,
  promoteReplacement,
  promoteReplacementModel,
  recordReplacementAssetModel,
  recordReplacementAssetQuery,
  settleKnownAsset,
  settleKnownAssetModel,
  stampReleaseModel,
  stampReleaseQuery,
  stampsRelease,
  startReplacementModel,
  startReplacementQuery,
  toAssetEvent,
  type AssetEvent,
  type AssetEventType,
  type Db,
  type EpisodeAssetRow,
  type MatchResult,
  type ModelResult,
  type MuxAssetLike,
  type MuxAssetsClient,
} from "./episode-asset";

// The replacement model of #542. Three layers are checked here:
//   · every write's SQL text is pinned (a drift between a model and its SQL
//     shows in the diff — the models are what the timelines below run);
//   · the event × state table of the plan, run step by step through the
//     pure models, with the invariant checked after EVERY step;
//   · the executors' own decisions (which write follows which, what is
//     logged), against a fake database.

const E = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-10T12:00:00Z");

function row(over: Partial<EpisodeAssetRow> = {}): EpisodeAssetRow {
  return {
    id: E,
    status: "processing",
    muxAssetId: null,
    muxPlaybackId: null,
    muxPlaybackPolicy: null,
    durationSeconds: null,
    muxResolutionTier: null,
    muxPendingUploadId: null,
    muxPendingAssetId: null,
    releasedAt: null,
    ...over,
  };
}

/** A playable episode on its first asset a0 — released_at NULL on purpose
 *  (the back catalogue has NULL by design), so any stamp shows. */
const R = row({
  status: "ready",
  muxAssetId: "a0",
  muxPlaybackId: "pb-a0",
  muxPlaybackPolicy: "signed",
  durationSeconds: 600,
});
const RU = (u = "u1") => ({ ...R, muxPendingUploadId: u });
const RP = (u = "u1", b = "b1") => ({ ...R, muxPendingUploadId: u, muxPendingAssetId: b });
const RF = (b = "b1") => ({ ...R, muxPendingAssetId: b });

function readyEv(assetId: string, over: Partial<AssetEvent> = {}): AssetEvent {
  return {
    assetId,
    playbackId: `pb-${assetId}`,
    policy: "signed",
    duration: 601.4,
    tier: "2160p",
    ...over,
  };
}

// ─── SQL pins ───────────────────────────────────────────────────────────

describe("the SQL of every write (pinned — the models mirror these)", () => {
  // postgres-js connects on the first query only; .toSQL() runs none.
  const db = drizzle(postgres("postgres://dummy@127.0.0.1:1/dummy"), {
    schema,
  }) as unknown as Db;
  const PLAYABLE = `("episodes"."status" = $S and "episodes"."mux_playback_id" is not null)`;
  const pin = (q: { toSQL(): { sql: string } }) =>
    q.toSQL().sql.replace(/\("episodes"\."status" = \$\d+ and "episodes"\."mux_playback_id" is not null\)/g, PLAYABLE);

  it("W1 startReplacement — only on a playable row, never over R·P", () => {
    expect(pin(startReplacementQuery(db, E, "u"))).toBe(
      `update "episodes" set "mux_pending_upload_id" = $1, "mux_pending_asset_id" = $2 where ("episodes"."id" = $3 and ${PLAYABLE} and not ("episodes"."mux_pending_upload_id" is not null and "episodes"."mux_pending_asset_id" is not null)) returning "id"`,
    );
  });

  it("W2 recordReplacementAsset", () => {
    expect(pin(recordReplacementAssetQuery(db, E, "u", "b"))).toBe(
      `update "episodes" set "mux_pending_asset_id" = $1 where ("episodes"."id" = $2 and "episodes"."mux_pending_upload_id" = $3 and "episodes"."mux_asset_id" IS DISTINCT FROM $4 and ("episodes"."mux_pending_asset_id" is null or "episodes"."mux_pending_asset_id" = $5)) returning "id"`,
    );
  });

  it("W3a promoteReadyAsset — live fields, tier and cleared pending in one UPDATE, no released_at", () => {
    const q = promoteReadyAssetQuery(db, E, readyEv("b1"), "u");
    expect(pin(q)).toBe(
      `update "episodes" set "duration_seconds" = $1, "mux_asset_id" = $2, "mux_playback_id" = $3, "mux_playback_policy" = $4, "mux_pending_upload_id" = $5, "mux_pending_asset_id" = $6, "mux_resolution_tier" = $7, "status" = $8 where ("episodes"."id" = $9 and ${PLAYABLE} and "episodes"."mux_asset_id" IS DISTINCT FROM $11 and "episodes"."mux_pending_upload_id" is not null and ("episodes"."mux_pending_upload_id" = $12 or "episodes"."mux_pending_asset_id" = $13)) returning "id"`,
    );
    expect(q.toSQL().params.slice(0, 8)).toEqual([601, "b1", "pb-b1", "signed", null, null, "2160p", "ready"]);
    // Matched by the pending asset alone: no `PU = NULL` comparison.
    expect(pin(promoteReadyAssetQuery(db, E, readyEv("b1"), null))).toContain(
      `"episodes"."mux_pending_upload_id" is not null and "episodes"."mux_pending_asset_id" = $12)`,
    );
  });

  it("W3a writes NULL for an absent tier", () => {
    const q = promoteReadyAssetQuery(db, E, readyEv("b1", { tier: undefined }), "u");
    expect(q.toSQL().params[6]).toBeNull();
  });

  it("W4 failReplacement — the live fields are not in the SET", () => {
    expect(pin(failReplacementQuery(db, E, "u", "b"))).toBe(
      `update "episodes" set "mux_pending_upload_id" = $1, "mux_pending_asset_id" = $2 where ("episodes"."id" = $3 and "episodes"."mux_pending_upload_id" is not null and ("episodes"."mux_pending_upload_id" = $4 or "episodes"."mux_pending_asset_id" = $5) and "episodes"."mux_asset_id" IS DISTINCT FROM $6) returning "id"`,
    );
  });

  it("W3c applyLegacyReady — never writes the pending columns", () => {
    const sqlText = pin(applyLegacyReadyQuery(db, E, readyEv("b1")));
    expect(sqlText).toBe(
      `update "episodes" set "duration_seconds" = $1, "mux_asset_id" = $2, "mux_playback_id" = $3, "mux_playback_policy" = $4, "mux_resolution_tier" = $5, "status" = $6 where ("episodes"."id" = $7 and ("episodes"."mux_asset_id" = $8 or ("episodes"."mux_asset_id" is null and not ("episodes"."status" = $S and "episodes"."mux_playback_id" is not null)))) returning "id"`,
    );
    expect(sqlText).not.toContain("mux_pending");
  });

  it("the release stamp (moved from the route, unchanged)", () => {
    expect(stampReleaseQuery(db, E).toSQL().sql).toBe(
      `update "episodes" set "released_at" = $1 where ("episodes"."id" = $2 and "episodes"."released_at" is null and "episodes"."branch_of_episode_id" is null and "episodes"."season_id" in (select "seasons"."id" from "seasons" inner join "shows" on "seasons"."show_id" = "shows"."id" where ("shows"."status" = $3 and "shows"."deleted_at" is null)))`,
    );
  });

  it("applyLegacyErrored — never onto a playable row", () => {
    expect(pin(applyLegacyErroredQuery(db, E, "b"))).toBe(
      `update "episodes" set "mux_asset_id" = $1, "status" = $2 where ("episodes"."id" = $3 and ("episodes"."mux_asset_id" is null or "episodes"."mux_asset_id" = $4) and not ${PLAYABLE}) returning "id"`,
    );
  });

  it("fillCreatedAsset — the #512 empty-fill, unchanged", () => {
    expect(pin(fillCreatedAssetQuery(db, E, "b"))).toBe(
      `update "episodes" set "mux_asset_id" = $1 where ("episodes"."id" = $2 and "episodes"."mux_asset_id" is null and "episodes"."status" = $3) returning "id"`,
    );
  });

  it("markLegacyErrored", () => {
    expect(pin(markLegacyErroredQuery(db, E, "b"))).toBe(
      `update "episodes" set "mux_asset_id" = $1, "status" = $2 where ("episodes"."id" = $3 and not ${PLAYABLE} and "episodes"."mux_asset_id" IS DISTINCT FROM $5) returning "id"`,
    );
  });

  it("markLegacyReady — a legacy write: clears the pending columns, never onto a playable row", () => {
    expect(pin(markLegacyReadyQuery(db, E, readyEv("b1")))).toBe(
      `update "episodes" set "duration_seconds" = $1, "mux_asset_id" = $2, "mux_playback_id" = $3, "mux_playback_policy" = $4, "mux_pending_upload_id" = $5, "mux_pending_asset_id" = $6, "mux_resolution_tier" = $7, "status" = $8 where ("episodes"."id" = $9 and not ${PLAYABLE}) returning "id"`,
    );
  });

  it("markLegacyProcessing — with and without a known asset", () => {
    const set = `set "duration_seconds" = $1, "mux_asset_id" = $2, "mux_playback_id" = $3, "mux_playback_policy" = $4, "mux_pending_upload_id" = $5, "mux_pending_asset_id" = $6, "mux_resolution_tier" = $7, "status" = $8`;
    expect(pin(markLegacyProcessingQuery(db, E, "b"))).toBe(
      `update "episodes" ${set} where ("episodes"."id" = $9 and not ${PLAYABLE} and "episodes"."mux_asset_id" IS DISTINCT FROM $11) returning "id"`,
    );
    expect(pin(markLegacyProcessingQuery(db, E, null))).toBe(
      `update "episodes" ${set} where ("episodes"."id" = $9 and not ${PLAYABLE}) returning "id"`,
    );
  });

  it("adoptReplacement / discardPending / clearAbandonedUpload", () => {
    expect(pin(adoptReplacementQuery(db, E, "u"))).toBe(
      `update "episodes" set "mux_pending_upload_id" = $1, "mux_pending_asset_id" = $2 where ("episodes"."id" = $3 and ${PLAYABLE} and "episodes"."mux_pending_upload_id" is null and "episodes"."mux_pending_asset_id" is null) returning "id"`,
    );
    expect(pin(discardPendingQuery(db, E, "b"))).toBe(
      `update "episodes" set "mux_pending_upload_id" = $1, "mux_pending_asset_id" = $2 where ("episodes"."id" = $3 and "episodes"."mux_pending_asset_id" = $4) returning "id"`,
    );
    expect(pin(clearAbandonedUploadQuery(db, E, "u"))).toBe(
      `update "episodes" set "mux_pending_upload_id" = $1 where ("episodes"."id" = $2 and "episodes"."mux_pending_upload_id" = $3 and "episodes"."mux_pending_asset_id" is null) returning "id"`,
    );
  });
});

// ─── The models, one by one ─────────────────────────────────────────────

describe("the write models", () => {
  it("W1: R → R·U, R·U → R·U(new), R·F → R·U; refused on R·P and on a row that is not playable", () => {
    expect(startReplacementModel(R, "u1").row).toEqual(RU("u1"));
    expect(startReplacementModel(RU("u1"), "u2").row).toEqual(RU("u2"));
    expect(startReplacementModel(RF("b1"), "u2").row).toEqual(RU("u2"));
    expect(startReplacementModel(RP(), "u2").updated).toBe(false);
    expect(startReplacementModel(row(), "u1").updated).toBe(false);
    expect(startReplacementModel(row({ status: "ready" }), "u1").updated).toBe(false);
  });

  it("W2: only for the pending upload, never the live asset, never over another pending asset", () => {
    expect(recordReplacementAssetModel(RU("u1"), "u1", "b1").row).toEqual(RP("u1", "b1"));
    expect(recordReplacementAssetModel(RP("u1", "b1"), "u1", "b1").updated).toBe(true); // same value
    expect(recordReplacementAssetModel(RP("u1", "b1"), "u1", "b2").updated).toBe(false);
    expect(recordReplacementAssetModel(RU("u2"), "u1", "b1").updated).toBe(false);
    expect(recordReplacementAssetModel(RU("u1"), "u1", "a0").updated).toBe(false);
  });

  it("W3a: switches everything together and leaves released_at alone", () => {
    const r = promoteReadyAssetModel(RP(), readyEv("b1"), "u1");
    expect(r.row).toEqual({
      ...R,
      muxAssetId: "b1",
      muxPlaybackId: "pb-b1",
      durationSeconds: 601,
      muxResolutionTier: "2160p",
    });
    expect(r.row.releasedAt).toBeNull();
  });

  it("W3a: an absent tier is written as NULL, not kept", () => {
    const start = { ...RP(), muxResolutionTier: "1080p" };
    expect(promoteReadyAssetModel(start, readyEv("b1", { tier: undefined }), "u1").row.muxResolutionTier).toBeNull();
  });

  it("W3a: refused on R (nothing pending), on R·F, on the live asset, on a row that is not playable", () => {
    expect(promoteReadyAssetModel(R, readyEv("b1"), "u1").updated).toBe(false);
    expect(promoteReadyAssetModel(RF("b1"), readyEv("b1"), null).updated).toBe(false);
    expect(promoteReadyAssetModel({ ...RP("u1", "a0") }, readyEv("a0"), "u1").updated).toBe(false);
    expect(promoteReadyAssetModel(row({ muxPendingUploadId: "u1" }), readyEv("b1"), "u1").updated).toBe(false);
  });

  it("W3a with a public playback policy takes the fail path (R·P → R·F)", () => {
    const r = promoteReplacementModel(RP(), readyEv("b1", { policy: "public" }), "u1");
    expect(r.outcome).toBe("failed");
    expect(r.row).toEqual(RF("b1"));
    const none = promoteReplacementModel(RP(), readyEv("b1", { playbackId: undefined }), "u1");
    expect(none.row).toEqual(RF("b1"));
  });

  it("W4: R·P / R·U → R·F; the live fields untouched", () => {
    expect(failReplacementModel(RP(), "u1", "b1").row).toEqual(RF("b1"));
    expect(failReplacementModel(RU(), "u1", "b1").row).toEqual(RF("b1"));
    expect(failReplacementModel(RF("b1"), null, "b1").updated).toBe(false);
    expect(failReplacementModel(RU("u2"), "u1", "b1").updated).toBe(false);
  });

  it("W3c never writes PU or PA", () => {
    const start = { ...RP("u1", "b1") };
    const r = applyLegacyReadyModel(start, readyEv("a0"));
    expect(r.updated).toBe(true);
    expect(r.row.muxPendingUploadId).toBe("u1");
    expect(r.row.muxPendingAssetId).toBe("b1");
  });

  it("W3c refuses an event without a playback id (a ready row must have one)", () => {
    expect(applyLegacyReadyModel(row(), readyEv("a1", { playbackId: undefined })).updated).toBe(false);
  });

  it("W3c stamps only when it updated AND the pre-read status was not ready", () => {
    expect(stampsRelease({ status: "processing" }, true)).toBe(true);
    expect(stampsRelease({ status: "errored" }, true)).toBe(true);
    expect(stampsRelease({ status: "ready" }, true)).toBe(false);
    expect(stampsRelease({ status: "processing" }, false)).toBe(false);
    expect(stampReleaseModel(row(), true, NOW).releasedAt).toBe(NOW);
    expect(stampReleaseModel(row(), false, NOW).releasedAt).toBeNull();
    const earlier = new Date("2026-01-01T00:00:00Z");
    expect(stampReleaseModel(row({ releasedAt: earlier }), true, NOW).releasedAt).toBe(earlier);
  });

  it("the legacy errored / created writes never reach a playable row", () => {
    expect(applyLegacyErroredModel(R, "a0").updated).toBe(false);
    expect(applyLegacyErroredModel(row({ muxAssetId: "a1" }), "a1").row.status).toBe("errored");
    expect(fillCreatedAssetModel(R, "b1").updated).toBe(false);
    expect(markLegacyErroredModel(R, "b1").updated).toBe(false);
    expect(markLegacyReadyModel(R, readyEv("b1")).updated).toBe(false);
    expect(markLegacyProcessingModel(R, "b1").updated).toBe(false);
    expect(markLegacyProcessingModel(R, null).updated).toBe(false);
  });

  it("markLegacyProcessing: (processing, asset) or (processing, nothing); clears the rest", () => {
    const e = row({ status: "errored", muxAssetId: "a_old", muxResolutionTier: "1080p" });
    expect(markLegacyProcessingModel(e, "b1").row).toEqual(row({ muxAssetId: "b1" }));
    expect(markLegacyProcessingModel(e, null).row).toEqual(row());
    // The asset is already this row's (its ready could land first): no write.
    expect(markLegacyProcessingModel(row({ muxAssetId: "b1" }), "b1").updated).toBe(false);
  });

  it("adopt / discard / clear", () => {
    expect(adoptReplacementModel(R, "u1").row).toEqual(RU("u1"));
    expect(adoptReplacementModel(RU("u0"), "u1").updated).toBe(false);
    expect(adoptReplacementModel(row(), "u1").updated).toBe(false);
    expect(discardPendingModel(RP(), "b1").row).toEqual(R);
    expect(discardPendingModel(RF("b1"), "b1").row).toEqual(R);
    expect(discardPendingModel(RP("u1", "b2"), "b1").updated).toBe(false);
    expect(discardPendingModel(RU(), "b1").updated).toBe(false);
    expect(clearAbandonedUploadModel(RU("u1"), "u1").row).toEqual(R);
    expect(clearAbandonedUploadModel(RU("u2"), "u1").updated).toBe(false);
    expect(clearAbandonedUploadModel(RP(), "u1").updated).toBe(false);
  });
});

// ─── Model and SQL, case by case ────────────────────────────────────────
// The pins above fix each statement's TEXT; these run a statement over the
// in-memory row of lib/test-support/fake-episode-db.ts and demand that it
// leaves exactly what its model leaves. Each case is a guard that no other
// test exercises — dropping it from the model OR from the SQL fails here.

const SNAKE: Record<keyof EpisodeAssetRow, string> = {
  id: "id",
  status: "status",
  muxAssetId: "mux_asset_id",
  muxPlaybackId: "mux_playback_id",
  muxPlaybackPolicy: "mux_playback_policy",
  durationSeconds: "duration_seconds",
  muxResolutionTier: "mux_resolution_tier",
  muxPendingUploadId: "mux_pending_upload_id",
  muxPendingAssetId: "mux_pending_asset_id",
  releasedAt: "released_at",
};

/** Runs `query` over a copy of `start` and answers what the SQL did. */
async function runSql(
  start: EpisodeAssetRow,
  query: (db: Db) => PromiseLike<unknown[]>,
): Promise<ModelResult> {
  const state: FakeEpisodeDb = {
    row: Object.fromEntries(
      (Object.keys(SNAKE) as Array<keyof EpisodeAssetRow>).map((k) => [SNAKE[k], start[k] as string | number | null]),
    ),
    published: true,
    statements: [],
    selectBarrier: 0,
    heldSelects: [],
  };
  const db = drizzle(fakePostgresClient(state) as never, { schema }) as unknown as Db;
  const updated = (await query(db)).length > 0;
  const after = Object.fromEntries(
    (Object.keys(SNAKE) as Array<keyof EpisodeAssetRow>).map((k) => [k, state.row![SNAKE[k]]]),
  ) as unknown as EpisodeAssetRow;
  return { row: after, updated };
}

async function expectTwins(model: ModelResult, start: EpisodeAssetRow, query: (db: Db) => PromiseLike<unknown[]>) {
  expect(await runSql(start, query)).toEqual(model);
}

describe("model and SQL agree on the guards nothing else reaches", () => {
  it("W3a / W4 match by the pending ASSET even when the pending upload is another one", async () => {
    // Not reachable through matchReplacement today (W1 refuses R·P, W4
    // clears PU), but the plan's guard is `PU = matchedU OR PA = asset` and
    // both halves hold it.
    const start = RP("u2", "b1");
    const promoted = promoteReadyAssetModel(start, readyEv("b1"), "u1");
    expect(promoted.updated).toBe(true);
    expect(promoted.row.muxAssetId).toBe("b1");
    await expectTwins(promoted, start, (db) => promoteReadyAssetQuery(db, E, readyEv("b1"), "u1"));

    const failed = failReplacementModel(start, "u1", "b1");
    expect(failed.row).toEqual(RF("b1"));
    await expectTwins(failed, start, (db) => failReplacementQuery(db, E, "u1", "b1"));
  });

  it("W4 refuses an errored event for the LIVE asset — PA never becomes the live id", async () => {
    const start = RU("u2");
    const r = failReplacementModel(start, "u2", "a0");
    expect(r.updated).toBe(false);
    expect(r.row.muxPendingAssetId).toBeNull();
    await expectTwins(r, start, (db) => failReplacementQuery(db, E, "u2", "a0"));
  });

  it("fillCreatedAsset: never over another asset (T(a2) + created a1)", async () => {
    const start = row({ muxAssetId: "a2" });
    const r = fillCreatedAssetModel(start, "a1");
    expect(r.updated).toBe(false);
    expect(r.row.muxAssetId).toBe("a2");
    await expectTwins(r, start, (db) => fillCreatedAssetQuery(db, E, "a1"));
  });

  it("fillCreatedAsset: only on a processing row (an errored row with no asset stays as it is)", async () => {
    const start = row({ status: "errored" });
    const r = fillCreatedAssetModel(start, "b1");
    expect(r).toEqual({ row: start, updated: false });
    await expectTwins(r, start, (db) => fillCreatedAssetQuery(db, E, "b1"));
  });

  it("markLegacyErrored: E(b) for asset b is no write", async () => {
    const start = row({ status: "errored", muxAssetId: "b1" });
    const r = markLegacyErroredModel(start, "b1");
    expect(r.updated).toBe(false);
    await expectTwins(r, start, (db) => markLegacyErroredQuery(db, E, "b1"));
  });

  it("W3c never re-points a PLAYABLE row whose asset id was never recorded", async () => {
    // A seeded or hand-entered row: ready, a playback id, no asset id. An
    // event that matched no replacement (a superseded upload's asset, a
    // stray) must not go live on it.
    const start = row({ status: "ready", muxPlaybackId: "pb-seed", muxPlaybackPolicy: "signed" });
    const r = applyLegacyReadyModel(start, readyEv("b1"));
    expect(r).toEqual({ row: start, updated: false });
    await expectTwins(r, start, (db) => applyLegacyReadyQuery(db, E, readyEv("b1")));
  });

  it("W3c still attaches a first asset to a row with none that is not playable", async () => {
    for (const status of ["processing", "errored"] as const) {
      const start = row({ status });
      const r = applyLegacyReadyModel(start, readyEv("a1"));
      expect(r.updated).toBe(true);
      expect(r.row).toMatchObject({ status: "ready", muxAssetId: "a1" });
      await expectTwins(r, start, (db) => applyLegacyReadyQuery(db, E, readyEv("a1")));
    }
  });

  it("adoptReplacement refuses R·F — a failed replacement is not turned into R·U", async () => {
    const start = RF("b_failed");
    const r = adoptReplacementModel(start, "u1");
    expect(r).toEqual({ row: start, updated: false });
    await expectTwins(r, start, (db) => adoptReplacementQuery(db, E, "u1"));
  });
});

// ─── matchReplacement ───────────────────────────────────────────────────

function stubMux(retrieve: (id: string) => Promise<MuxAssetLike>) {
  const fn = vi.fn((id: string) => retrieve(id));
  const mux: MuxAssetsClient = { video: { assets: { retrieve: fn } } };
  return { mux, retrieve: fn };
}

describe("matchReplacement — is this event the pending replacement?", () => {
  let error: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    error = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => error.mockRestore());

  const never = () => stubMux(() => Promise.reject(new Error("must not be called")));

  it("nothing pending → no, and Mux is not asked", async () => {
    const { mux, retrieve } = never();
    expect(await matchReplacement(R, { assetId: "b1" }, mux)).toEqual({ kind: "no" });
    expect(retrieve).not.toHaveBeenCalled();
  });

  it("the pending asset → match, with the pending upload", async () => {
    const { mux } = never();
    expect(await matchReplacement(RP(), { assetId: "b1" }, mux)).toEqual({ kind: "match", matchedU: "u1" });
    expect(await matchReplacement(RF("b1"), { assetId: "b1" }, mux)).toEqual({ kind: "match", matchedU: null });
  });

  it("the payload's upload_id decides when present", async () => {
    const { mux, retrieve } = never();
    expect(await matchReplacement(RU("u1"), { assetId: "b1", uploadId: "u1" }, mux)).toEqual({
      kind: "match",
      matchedU: "u1",
    });
    expect(await matchReplacement(RU("u2"), { assetId: "b1", uploadId: "u1" }, mux)).toEqual({ kind: "no" });
    expect(retrieve).not.toHaveBeenCalled();
  });

  it("no upload_id on an R·U row → the asset's own GET, bounded", async () => {
    const { mux, retrieve } = stubMux(async (id) => ({ id, upload_id: "u1", passthrough: E }));
    expect(await matchReplacement(RU("u1"), { assetId: "b1" }, mux)).toEqual({ kind: "match", matchedU: "u1" });
    expect(retrieve).toHaveBeenCalledWith("b1", { timeout: 3_000, maxRetries: 0 });
  });

  it("the GET shows another episode's passthrough → no", async () => {
    const { mux } = stubMux(async (id) => ({ id, upload_id: "u1", passthrough: "someone-else" }));
    expect(await matchReplacement(RU("u1"), { assetId: "b1" }, mux)).toEqual({ kind: "no" });
  });

  it("the GET shows a superseded upload → no", async () => {
    const { mux } = stubMux(async (id) => ({ id, upload_id: "u1", passthrough: E }));
    expect(await matchReplacement(RU("u2"), { assetId: "b1" }, mux)).toEqual({ kind: "no" });
  });

  it("the GET throws → retry, logged by ids and class only", async () => {
    const { mux } = stubMux(() =>
      Promise.reject(Object.assign(new Error("secret body"), { name: "InternalServerError", status: 500 })),
    );
    expect(await matchReplacement(RU("u1"), { assetId: "b1" }, mux)).toEqual({ kind: "retry" });
    expect(error).toHaveBeenCalledWith("mux: asset lookup failed", {
      episodeId: E,
      assetId: "b1",
      error: "InternalServerError",
      status: 500,
    });
  });

  it("R·P and an event for some other asset without upload_id → no, no GET", async () => {
    const { mux, retrieve } = never();
    expect(await matchReplacement(RP(), { assetId: "c9" }, mux)).toEqual({ kind: "no" });
    expect(retrieve).not.toHaveBeenCalled();
  });
});

// ─── The event × state table ────────────────────────────────────────────

/** An event about `assetId`, made from `upload`; `inPayload` = whether the
 *  payload carries `upload_id`. The asset's own GET (when the decision asks
 *  for it) reports the upload and our passthrough unless `lookup` says
 *  otherwise. */
type EventSpec = {
  type: AssetEventType;
  ev: AssetEvent;
  upload: string | null;
  inPayload?: boolean;
  lookup?: MuxAssetLike | "throws";
};

function timeline(start: EpisodeAssetRow) {
  let current = start;
  const steps: EpisodeAssetRow[] = [start];

  function commit(next: EpisodeAssetRow) {
    const prev = current;
    // THE invariant (acceptance criterion 2): a ready row always has a
    // playback id, and nothing a step does takes a playable row off the
    // site.
    if (next.status === "ready") expect(next.muxPlaybackId).not.toBeNull();
    if (isPlayable(prev)) expect(isPlayable(next)).toBe(true);
    current = next;
    steps.push(next);
  }

  function match(spec: EventSpec, snapshot: EpisodeAssetRow): MatchResult {
    const ev = { ...spec.ev, uploadId: spec.inPayload === false || spec.upload === null ? undefined : spec.upload };
    const quick = matchWithoutLookup(snapshot, ev);
    if (quick.kind !== "lookup") return quick;
    const lookup = spec.lookup ?? { id: ev.assetId, upload_id: spec.upload ?? undefined, passthrough: E };
    return lookup === "throws" ? { kind: "retry" } : matchFromLookup(snapshot, lookup);
  }

  return {
    get row() {
      return current;
    },
    steps,
    /** Deliver an event. `preRead` = the row the handler read (stale under
     *  parallel delivery); the write itself runs against the current row. */
    event(spec: EventSpec, preRead: EpisodeAssetRow = current) {
      const m = match(spec, preRead);
      const r = applyAssetEventModel(current, spec.type, spec.ev, m, {
        releaseEligible: true,
        now: NOW,
        preRead,
      });
      commit(r.row);
      return r.outcome;
    },
    /** Compute the match now, apply later — parallel delivery. */
    prepare(spec: EventSpec) {
      const preRead = current;
      return () => this.event(spec, preRead);
    },
    write(fn: (r: EpisodeAssetRow) => ModelResult | { row: EpisodeAssetRow }) {
      const r = fn(current);
      commit(r.row);
      return "updated" in r ? r.updated : true;
    },
  };
}

const created = (b: string, upload: string | null, more: Partial<EventSpec> = {}): EventSpec => ({
  type: "created",
  ev: { assetId: b },
  upload,
  ...more,
});
const ready = (b: string, upload: string | null, more: Partial<EventSpec> = {}): EventSpec => ({
  type: "ready",
  ev: readyEv(b),
  upload,
  ...more,
});
const errored = (b: string, upload: string | null, more: Partial<EventSpec> = {}): EventSpec => ({
  type: "errored",
  ev: { assetId: b },
  upload,
  ...more,
});

const promotedTo = (b: string) => ({
  ...R,
  muxAssetId: b,
  muxPlaybackId: `pb-${b}`,
  durationSeconds: 601,
  muxResolutionTier: "2160p",
});

describe("never nulls a playable row", () => {
  describe("the replacement path (R, R·U, R·P, R·F)", () => {
    it("R —W1(u1)→ R·U —created b1→ R·P —ready b1→ R(b1); released_at untouched", () => {
      const t = timeline(R);
      expect(t.write((r) => startReplacementModel(r, "u1"))).toBe(true);
      expect(t.row).toEqual(RU("u1"));
      t.event(created("b1", "u1"));
      expect(t.row).toEqual(RP("u1", "b1"));
      expect(t.event(ready("b1", "u1"))).toEqual({ kind: "applied", step: "promoteReplacement" });
      expect(t.row).toEqual(promotedTo("b1"));
      expect(t.row.releasedAt).toBeNull();
    });

    it("payload without upload_id: created and ready are matched through the asset's GET", () => {
      const t = timeline(RU("u1"));
      t.event(created("b1", "u1", { inPayload: false }));
      expect(t.row).toEqual(RP("u1", "b1"));
      t.event(ready("b1", "u1", { inPayload: false }));
      expect(t.row).toEqual(promotedTo("b1"));
    });

    it("a ready without a tier promotes with the quality NULL", () => {
      const t = timeline({ ...RP(), muxResolutionTier: "1080p" });
      t.event({ ...ready("b1", "u1"), ev: readyEv("b1", { tier: null }) });
      expect(t.row.muxAssetId).toBe("b1");
      expect(t.row.muxResolutionTier).toBeNull();
    });

    it("redelivery of ready b1 on R(b1): the same values, no stamp — fresh or stale pre-read", () => {
      const t = timeline(RP());
      const stale = t.prepare(ready("b1", "u1"));
      t.event(ready("b1", "u1"));
      const after = t.row;
      expect(t.event(ready("b1", "u1"))).toEqual({ kind: "applied", step: "applyLegacyReady" });
      expect(t.row).toEqual(after);
      // The duplicate read R·P before the first one committed: W3a matches
      // 0 rows, W3c writes the same values, the pre-read was 'ready'.
      stale();
      expect(t.row).toEqual(after);
      expect(t.row.releasedAt).toBeNull();
    });

    it("ready before created (a short clip): R·U → R(b1); the later created is a no-op", () => {
      const t = timeline(RU("u1"));
      const lateCreated = t.prepare(created("b1", "u1"));
      t.event(ready("b1", "u1"));
      expect(t.row).toEqual(promotedTo("b1"));
      expect(t.event(created("b1", "u1"))).toEqual({ kind: "applied", step: null });
      expect(lateCreated()).toEqual({ kind: "applied", step: null }); // matched, W2 0 rows
      expect(t.row).toEqual(promotedTo("b1"));
    });

    it("a short clip ready before the browser reports the end of the upload is promoted by the webhook alone", () => {
      // The pending upload is recorded at CREATE, so the clip's ready is
      // recognised without the mark. The mark then finds A = its asset and
      // writes nothing (app/admin/actions.ts, stage 3).
      const t = timeline(R);
      t.write((r) => startReplacementModel(r, "u1"));
      t.event(ready("b1", "u1", { inPayload: false }));
      expect(t.row).toEqual(promotedTo("b1"));
    });

    it("created b1 ‖ ready b1 in parallel — either commit order ends at R(b1), PA never dangles", () => {
      for (const order of ["created-first", "ready-first"] as const) {
        const t = timeline(RU("u1"));
        const c = t.prepare(created("b1", "u1"));
        const r = t.prepare(ready("b1", "u1"));
        if (order === "created-first") {
          c();
          r();
        } else {
          r();
          c();
        }
        expect(t.row).toEqual(promotedTo("b1"));
        expect(t.row.muxPendingAssetId).toBeNull();
      }
    });

    it("ready b1 without upload_id and the asset GET throws → retry, row unchanged; the redelivery promotes", () => {
      const t = timeline(RU("u1"));
      expect(t.event(ready("b1", "u1", { inPayload: false, lookup: "throws" }))).toEqual({ kind: "retry" });
      expect(t.row).toEqual(RU("u1"));
      t.event(ready("b1", "u1", { inPayload: false }));
      expect(t.row).toEqual(promotedTo("b1"));
    });

    it("errored b1 on R·P or R·U → R·F; the old asset stays live", () => {
      for (const start of [RP("u1", "b1"), RU("u1")]) {
        const t = timeline(start);
        expect(t.event(errored("b1", "u1"))).toEqual({ kind: "applied", step: "failReplacement" });
        expect(t.row).toEqual(RF("b1"));
        expect(t.row.muxPlaybackId).toBe("pb-a0");
      }
    });

    it("errored arrives before the mark: R·U → R·F, and the mark has nothing to write", () => {
      const t = timeline(RU("u1"));
      t.event(errored("b1", "u1", { inPayload: false }));
      expect(t.row).toEqual(RF("b1"));
      // The mark's own lookup returns b1 = PA → no write (stage 3).
    });

    it("R·F: a redelivered errored — and a late ready of the failed asset — change nothing", () => {
      const t = timeline(RF("b1"));
      expect(t.event(errored("b1", "u1"))).toEqual({ kind: "applied", step: null });
      expect(t.event(ready("b1", "u1"))).toEqual({ kind: "applied", step: null });
      expect(t.row).toEqual(RF("b1"));
    });

    it("a second upload while the new version is processing is refused (no Mux upload is minted)", () => {
      const t = timeline(RP());
      expect(t.write((r) => startReplacementModel(r, "u2"))).toBe(false);
      expect(t.row).toEqual(RP());
    });

    it("discarding the processing version → R; its later ready is refused (an orphan)", () => {
      const t = timeline(RP());
      expect(t.write((r) => discardPendingModel(r, "b1"))).toBe(true);
      expect(t.row).toEqual(R);
      t.event(ready("b1", "u1"));
      expect(t.row).toEqual(R);
    });

    it("dismissing a failed version → R", () => {
      const t = timeline(RF("b1"));
      t.write((r) => discardPendingModel(r, "b1"));
      expect(t.row).toEqual(R);
    });

    it("discard ‖ ready b1 — exactly one wins", () => {
      // Discard first: the ready (matched on its stale read) is refused.
      const a = timeline(RP());
      const r1 = a.prepare(ready("b1", "u1"));
      expect(a.write((r) => discardPendingModel(r, "b1"))).toBe(true);
      r1();
      expect(a.row).toEqual(R);
      // Promotion first: the discard matches 0 rows, and the re-read shows
      // the shown asset live — the action answers `promoted`.
      const b = timeline(RP());
      b.event(ready("b1", "u1"));
      expect(b.write((r) => discardPendingModel(r, "b1"))).toBe(false);
      expect(b.row).toEqual(promotedTo("b1"));
      expect(b.row.muxAssetId).toBe("b1");
    });

    it("R·U(u1) —W1(u2)→ R·U(u2): u1's events are refused, by payload and by the GET", () => {
      for (const inPayload of [true, false]) {
        const t = timeline(RU("u1"));
        t.write((r) => startReplacementModel(r, "u2"));
        expect(t.row).toEqual(RU("u2"));
        t.event(created("b1", "u1", { inPayload }));
        t.event(ready("b1", "u1", { inPayload }));
        t.event(errored("b1", "u1", { inPayload }));
        expect(t.row).toEqual(RU("u2"));
      }
    });

    it("events matched against R·U(u1) and written after W1(u2) are refused by the write itself", () => {
      // The handler read R·U(u1) and matched u1; the admin started u2 before
      // its UPDATE ran. Only the WHERE (pendingMatches) stands between b1 —
      // the upload the admin replaced — and the live slot.
      for (const inPayload of [true, false]) {
        const t = timeline(RU("u1"));
        const lateCreated = t.prepare(created("b1", "u1", { inPayload }));
        const lateReady = t.prepare(ready("b1", "u1", { inPayload }));
        const lateErrored = t.prepare(errored("b1", "u1", { inPayload }));
        t.write((r) => startReplacementModel(r, "u2"));
        lateCreated();
        lateReady();
        lateErrored();
        expect(t.row).toEqual(RU("u2"));
        expect(t.row.muxAssetId).toBe("a0");
      }
    });

    it("a foreign asset with our episode's passthrough is refused on R", () => {
      const t = timeline(R);
      t.event(ready("c1", "u-foreign"));
      t.event(errored("c1", "u-foreign"));
      t.event(created("c1", "u-foreign"));
      expect(t.row).toEqual(R);
    });

    it("a foreign asset during a replacement is refused too (its GET names another upload)", () => {
      const t = timeline(RU("u1"));
      t.event(ready("c1", "u-foreign", { inPayload: false }));
      expect(t.row).toEqual(RU("u1"));
    });

    it("a manual rollback to the old asset is not undone by a redelivered ready of the new one", () => {
      const t = timeline(RP());
      t.event(ready("b1", "u1"));
      // The runbook's statement («4K-мастера» step 5.7): asset, signed
      // playback id, length and quality back together.
      t.write((r) => ({
        row: { ...r, muxAssetId: "a0", muxPlaybackId: "pb-a0", durationSeconds: 600, muxResolutionTier: null },
      }));
      t.event(ready("b1", "u1"));
      expect(t.row).toEqual(R);
    });
  });

  describe("the legacy path (N, T, E) — today's semantics, atomic", () => {
    it("N —created a1→ T(a1) —ready a1→ R(a1), released_at stamped (a first video)", () => {
      const t = timeline(row());
      t.event(created("a1", "u1"));
      expect(t.row).toEqual(row({ muxAssetId: "a1" }));
      expect(t.event(ready("a1", "u1"))).toEqual({ kind: "applied", step: "applyLegacyReady" });
      expect(t.row).toMatchObject({ status: "ready", muxAssetId: "a1", muxPlaybackId: "pb-a1", releasedAt: NOW });
    });

    it("N —ready a1 (no created)→ R(a1), stamped", () => {
      const t = timeline(row());
      t.event(ready("a1", "u1"));
      expect(t.row).toMatchObject({ status: "ready", muxAssetId: "a1", releasedAt: NOW });
    });

    it("T(a2) —ready a1 (late, first upload)→ refused; released_at stays NULL", () => {
      const t = timeline(row({ muxAssetId: "a2" }));
      t.event(ready("a1", "u1"));
      expect(t.row).toEqual(row({ muxAssetId: "a2" }));
      expect(t.row.releasedAt).toBeNull();
    });

    it("errored on N and T → E", () => {
      const n = timeline(row());
      n.event(errored("a1", "u1"));
      expect(n.row).toEqual(row({ status: "errored", muxAssetId: "a1" }));
      const tr = timeline(row({ muxAssetId: "a1" }));
      tr.event(errored("a1", "u1"));
      expect(tr.row.status).toBe("errored");
    });

    it("errored never hits a playable row — not even for its own live asset", () => {
      const t = timeline(R);
      t.event(errored("a0", "u0"));
      expect(t.row).toEqual(R);
    });

    it("a legacy ready with no playback id writes nothing", () => {
      const t = timeline(row({ muxAssetId: "a1" }));
      t.event({ ...ready("a1", "u1"), ev: readyEv("a1", { playbackId: undefined }) });
      expect(t.row).toEqual(row({ muxAssetId: "a1" }));
    });

    it("E(a_old): clip C ready before the mark — the webhook refuses, the mark's belt makes it R(C)", () => {
      const t = timeline(row({ status: "errored", muxAssetId: "a_old" }));
      t.event(ready("C", "u1"));
      expect(t.row.status).toBe("errored");
      // The mark (stage 3) knows C is its upload's asset and C is ready.
      const pre = t.row;
      const updated = t.write((r) => markLegacyReadyModel(r, readyEv("C")));
      expect(updated).toBe(true);
      if (stampsRelease(pre, updated)) t.write((r) => ({ row: stampReleaseModel(r, true, NOW) }));
      expect(t.row).toMatchObject({ status: "ready", muxAssetId: "C", muxPlaybackId: "pb-C", releasedAt: NOW });
    });

    it("E(a_old): clip C errored before the mark — the webhook refuses, the mark's belt makes it E(C)", () => {
      const t = timeline(row({ status: "errored", muxAssetId: "a_old" }));
      t.event(errored("C", "u1"));
      expect(t.row.muxAssetId).toBe("a_old");
      t.write((r) => markLegacyErroredModel(r, "C"));
      expect(t.row).toEqual(row({ status: "errored", muxAssetId: "C" }));
    });
  });

  describe("reconcile («Проверить в Mux»)", () => {
    it("R·P with its events lost: asset ready → R(b1); errored → R·F; preparing → unchanged; Mux down → unchanged", () => {
      const ok = timeline(RP());
      ok.write((r) => {
        const s = settleKnownAssetModel(r, "u1", "b1", {
          id: "b1",
          status: "ready",
          playback_ids: [{ id: "pb-b1", policy: "signed" }],
          duration: 601.4,
          resolution_tier: "2160p",
        });
        expect(s.outcome).toBe("promoted");
        return s;
      });
      expect(ok.row).toEqual(promotedTo("b1"));

      const bad = timeline(RP());
      bad.write((r) => {
        const s = settleKnownAssetModel(r, "u1", "b1", { id: "b1", status: "errored" });
        expect(s.outcome).toBe("failed");
        return s;
      });
      expect(bad.row).toEqual(RF("b1"));

      for (const asset of [{ id: "b1", status: "preparing" }, "unavailable"] as const) {
        const wait = timeline(RP());
        wait.write((r) => settleKnownAssetModel(r, "u1", "b1", asset));
        expect(wait.row).toEqual(RP());
      }
    });

    it("R·U whose created was lost: settling records the asset first", () => {
      const t = timeline(RU("u1"));
      t.write((r) => settleKnownAssetModel(r, "u1", "b1", { id: "b1", status: "preparing" }));
      expect(t.row).toEqual(RP("u1", "b1"));
    });

    it("R·U whose upload timed out / was cancelled / errored → R", () => {
      const t = timeline(RU("u1"));
      t.write((r) => clearAbandonedUploadModel(r, "u1"));
      expect(t.row).toEqual(R);
    });

    it("settling an asset the webhook already promoted answers promoted", () => {
      const s = settleKnownAssetModel(promotedTo("b1"), "u1", "b1", {
        id: "b1",
        status: "ready",
        playback_ids: [{ id: "pb-b1", policy: "signed" }],
      });
      expect(s.outcome).toBe("promoted");
    });
  });
});

describe("assetEventSteps — the dispatch table", () => {
  it("is what the plan specifies", () => {
    const match = { kind: "match", matchedU: "u" } as const;
    const no = { kind: "no" } as const;
    expect(assetEventSteps("created", match)).toEqual(["recordReplacementAsset"]);
    expect(assetEventSteps("created", no)).toEqual(["fillCreatedAsset"]);
    expect(assetEventSteps("ready", match)).toEqual(["promoteReplacement", "applyLegacyReady"]);
    expect(assetEventSteps("ready", no)).toEqual(["applyLegacyReady"]);
    expect(assetEventSteps("errored", match)).toEqual(["failReplacement", "applyLegacyErrored"]);
    expect(assetEventSteps("errored", no)).toEqual(["applyLegacyErrored"]);
  });
});

describe("toAssetEvent", () => {
  it("takes the first playback id, the upload and the tier", () => {
    expect(
      toAssetEvent({
        id: "b1",
        upload_id: "u1",
        playback_ids: [
          { id: "p1", policy: "signed" },
          { id: "p2", policy: "public" },
        ],
        duration: 12.5,
        resolution_tier: "1440p",
      }),
    ).toEqual({ assetId: "b1", uploadId: "u1", playbackId: "p1", policy: "signed", duration: 12.5, tier: "1440p" });
    expect(toAssetEvent({ id: "b1" }).tier).toBeNull();
  });
});

// ─── The executors against a fake database ──────────────────────────────

type Write = { set: Record<string, unknown> };

/** update().set().where() records the SET; `.returning()` answers what
 *  `rowsFor` says for that SET (an empty array = 0 rows). select() answers
 *  `selectRows` (the re-read). */
function fakeDb(rowsFor: (set: Record<string, unknown>) => Array<{ id: string }>, selectRows: EpisodeAssetRow[] = []) {
  const writes: Write[] = [];
  const db = {
    transaction: async <T,>(fn: (tx: unknown) => Promise<T>) => fn(db),
    update: () => ({
      set: (set: Record<string, unknown>) => ({
        where: () => {
          writes.push({ set });
          const rows = rowsFor(set);
          return Object.assign(Promise.resolve(rows), { returning: async () => rows });
        },
      }),
    }),
    select: () => ({
      from: () => ({
        innerJoin: () => ({ where: () => ({}) }),
        where: () => ({ limit: async () => selectRows }),
      }),
    }),
  };
  return { db: db as unknown as Db, writes };
}
const one = [{ id: E }];
const isStamp = (w: Write) => "releasedAt" in w.set;

describe("the executors", () => {
  let log: ReturnType<typeof vi.spyOn>;
  let warn: ReturnType<typeof vi.spyOn>;
  let error: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    sentry.captureMessage.mockReset();
    log = vi.spyOn(console, "log").mockImplementation(() => {});
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    error = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    log.mockRestore();
    warn.mockRestore();
    error.mockRestore();
  });

  describe("applyLegacyReady", () => {
    it("stamps the release after a first video (updated, pre-read not ready)", async () => {
      const { db, writes } = fakeDb(() => one);
      expect(await applyLegacyReady(db, row({ muxAssetId: "a1" }), readyEv("a1"))).toBe(true);
      expect(writes.filter(isStamp)).toHaveLength(1);
    });

    it("does not stamp a redelivery (pre-read ready)", async () => {
      const { db, writes } = fakeDb(() => one);
      await applyLegacyReady(db, R, readyEv("a0"));
      expect(writes.filter(isStamp)).toHaveLength(0);
    });

    it("does not stamp, and warns by ids, when refused for another asset", async () => {
      const { db, writes } = fakeDb(() => []);
      expect(await applyLegacyReady(db, row({ muxAssetId: "a2" }), readyEv("a1"))).toBe(false);
      expect(writes.filter(isStamp)).toHaveLength(0);
      expect(warn).toHaveBeenCalledWith("video.asset.ready would re-point episode to a different asset", {
        assetId: "a1",
        passthrough: E,
        existingMuxAssetId: "a2",
      });
    });

    it("writes nothing for an event without a playback id", async () => {
      const { db, writes } = fakeDb(() => one);
      expect(await applyLegacyReady(db, row(), readyEv("a1", { playbackId: undefined }))).toBe(false);
      expect(writes).toHaveLength(0);
    });
  });

  describe("promoteReplacement", () => {
    it("logs the switch by ids and seconds; a duration change over 2s also warns Sentry", async () => {
      const { db, writes } = fakeDb(() => one);
      expect(await promoteReplacement(db, RP(), readyEv("b1", { duration: 590 }), "u1")).toBe("promoted");
      expect(writes).toHaveLength(1);
      expect(writes[0].set).not.toHaveProperty("releasedAt");
      expect(log).toHaveBeenCalledWith("mux: episode video replaced", {
        episodeId: E,
        assetId: "b1",
        supersededAssetId: "a0",
        durationDeltaSeconds: -10,
      });
      expect(sentry.captureMessage).toHaveBeenCalledWith("mux: replacement changed duration", {
        level: "warning",
        tags: { episodeId: E },
        extra: { assetId: "b1", durationDeltaSeconds: -10 },
      });
    });

    it("a same-cut re-encode (|Δ| ≤ 2s) does not reach Sentry", async () => {
      const { db } = fakeDb(() => one);
      await promoteReplacement(db, RP(), readyEv("b1", { duration: 601.4 }), "u1");
      expect(sentry.captureMessage).not.toHaveBeenCalled();
    });

    it("refused → no log", async () => {
      const { db } = fakeDb(() => []);
      expect(await promoteReplacement(db, RP(), readyEv("b1"), "u1")).toBe("refused");
      expect(log).not.toHaveBeenCalled();
    });

    it("a public policy fails the replacement instead (W4), with a warn", async () => {
      const { db, writes } = fakeDb(() => one);
      expect(await promoteReplacement(db, RP(), readyEv("b1", { policy: "public" }), "u1")).toBe("failed");
      expect(writes[0].set).toEqual({ muxPendingUploadId: null, muxPendingAssetId: "b1" });
      expect(warn).toHaveBeenCalledWith("mux: replacement asset not playable", {
        episodeId: E,
        assetId: "b1",
        policy: "public",
      });
      expect(warn).toHaveBeenCalledWith("mux: replacement asset errored", { episodeId: E, assetId: "b1" });
    });
  });

  describe("applyAssetEvent", () => {
    it("retry writes nothing", async () => {
      const { db, writes } = fakeDb(() => one);
      expect(await applyAssetEvent(db, RU(), "ready", readyEv("b1"), { kind: "retry" })).toEqual({ kind: "retry" });
      expect(writes).toHaveLength(0);
    });

    it("a matched ready whose promotion matched 0 rows falls back to W3c (redelivery)", async () => {
      const { db, writes } = fakeDb((set) => ("muxPendingUploadId" in set ? [] : one));
      expect(await applyAssetEvent(db, RP(), "ready", readyEv("b1"), { kind: "match", matchedU: "u1" })).toEqual({
        kind: "applied",
        step: "applyLegacyReady",
      });
      expect(writes.filter(isStamp)).toHaveLength(0); // pre-read was ready
    });

    it("an unmatched created on a row that names another asset warns and writes nothing", async () => {
      const { db, writes } = fakeDb(() => one);
      expect(await applyAssetEvent(db, R, "created", { assetId: "c1" }, { kind: "no" })).toEqual({
        kind: "applied",
        step: null,
      });
      expect(writes).toHaveLength(0);
      expect(warn).toHaveBeenCalledWith("video.asset.created would re-point episode to a different asset", {
        assetId: "c1",
        passthrough: E,
        existingMuxAssetId: "a0",
      });
    });

    it("a matched created on R·F (no pending upload) writes nothing", async () => {
      const { db, writes } = fakeDb(() => one);
      await applyAssetEvent(db, RF("b1"), "created", { assetId: "b1" }, { kind: "match", matchedU: null });
      expect(writes).toHaveLength(0);
    });

    it("an unmatched errored that is refused warns by ids", async () => {
      const { db } = fakeDb(() => []);
      await applyAssetEvent(db, R, "errored", { assetId: "c1" }, { kind: "no" });
      expect(warn).toHaveBeenCalledWith("video.asset.errored refused", {
        assetId: "c1",
        passthrough: E,
        existingMuxAssetId: "a0",
      });
    });
  });

  describe("settleKnownAsset", () => {
    const readyAsset: MuxAssetLike = {
      id: "b1",
      status: "ready",
      playback_ids: [{ id: "pb-b1", policy: "signed" }],
      duration: 601,
    };

    it("records the asset, asks Mux (bounded) and promotes a ready one", async () => {
      const { db, writes } = fakeDb(() => one);
      const { mux, retrieve } = stubMux(async () => readyAsset);
      expect(await settleKnownAsset(db, mux, RU(), "u1", "b1")).toBe("promoted");
      expect(writes[0].set).toEqual({ muxPendingAssetId: "b1" });
      expect(retrieve).toHaveBeenCalledWith("b1", { timeout: 5_000, maxRetries: 0 });
    });

    it("errored → failed; preparing → processing; Mux down → unavailable", async () => {
      const { db } = fakeDb(() => one);
      expect(await settleKnownAsset(db, stubMux(async () => ({ id: "b1", status: "errored" })).mux, RP(), "u1", "b1")).toBe(
        "failed",
      );
      expect(await settleKnownAsset(db, stubMux(async () => ({ id: "b1", status: "preparing" })).mux, RP(), "u1", "b1")).toBe(
        "processing",
      );
      expect(await settleKnownAsset(db, stubMux(() => Promise.reject(new Error("x"))).mux, RP(), "u1", "b1")).toBe(
        "unavailable",
      );
    });

    it("a promotion that matched 0 rows is answered from a fresh read", async () => {
      const promoted = fakeDb((set) => ("muxPlaybackId" in set ? [] : one), [promotedTo("b1")]);
      expect(await settleKnownAsset(promoted.db, stubMux(async () => readyAsset).mux, RP(), "u1", "b1")).toBe("promoted");
      const discarded = fakeDb((set) => ("muxPlaybackId" in set ? [] : one), [R]);
      expect(await settleKnownAsset(discarded.db, stubMux(async () => readyAsset).mux, RP(), "u1", "b1")).toBe(
        "processing",
      );
    });
  });

  describe("loadEpisodeForPassthrough", () => {
    it("refuses a passthrough that is not an episode id, and one that matches no row", async () => {
      const { db } = fakeDb(() => [], []);
      expect(await loadEpisodeForPassthrough(db, "course-lesson-12", "c1", "video.asset.ready")).toBeNull();
      expect(warn).toHaveBeenCalledWith("video.asset.ready with invalid passthrough", {
        assetId: "c1",
        passthrough: "course-lesson-12",
      });
      expect(await loadEpisodeForPassthrough(db, E, "c1", "video.asset.ready")).toBeNull();
      expect(warn).toHaveBeenCalledWith("video.asset.ready passthrough matches no episode", {
        assetId: "c1",
        passthrough: E,
      });
    });

    it("returns the row", async () => {
      const { db } = fakeDb(() => [], [R]);
      expect(await loadEpisodeForPassthrough(db, E, "a0", "video.asset.ready")).toEqual(R);
    });
  });
});
