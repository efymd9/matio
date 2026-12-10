import "server-only";
import * as Sentry from "@sentry/nextjs";
import { and, eq, inArray, isNotNull, isNull, not, or, sql } from "drizzle-orm";
import type { db as appDb } from "@/db";
import { episodes, seasons, shows } from "@/db/schema";
import { isUuid } from "@/lib/is-uuid";

// Which Mux asset an episode plays, and how that changes (#542).
//
// Replacing the video of a PLAYABLE episode (status 'ready' with a playback
// id) must never take it off the site: the old asset keeps serving while
// the new one transcodes, and the row switches in ONE write — asset,
// playback id, duration and quality together. Two columns carry the
// replacement in flight (db/schema/episodes.ts):
//
//   state  PU (pending upload)  PA (pending asset)
//   R      null                 null      playable, nothing pending
//   R·U    u                    null      upload created, no asset yet
//   R·P    u                    b         Mux is transcoding b
//   R·F    null                 b         b errored; the old video stays live
//
// A row that is NOT playable (no video, transcoding, errored) keeps the
// pre-#542 ("legacy") semantics: it has nothing to protect.
//
// Every write below is ONE statement by primary key whose WHERE makes it
// safe against a stale pre-read and against a parallel delivery of another
// event: under READ COMMITTED a blocked UPDATE re-checks its WHERE against
// the committed row. Each write comes in three parts that must agree — the
// pure model (`…Model`, the predicate and SET in TypeScript, which the
// event × state tests run), the Drizzle builder (`…Query`) and the executor
// — and episode-asset.test.ts pins every builder's SQL text, so a drift
// between a model and its SQL shows in the diff.
//
// Mux is reached only by an id from our own row or from an event whose
// passthrough is our episode — the account is shared with another project,
// so nothing here lists or sweeps it — and nothing here deletes or cancels
// anything at Mux: a superseded asset may still be playing in an open tab,
// an app cache or a reminder email (docs/registry.md).
//
// Logs carry ids, statuses and seconds only.

export type Db = typeof appDb;
/** A write that may run inside `db.transaction` as well as on `db`. */
export type DbOrTx = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

type EpisodeStatus = "processing" | "ready" | "errored";

/** The columns this module reads and writes — the pre-read of every
 *  decision, and the state the pure models transform. */
export type EpisodeAssetRow = {
  id: string;
  status: EpisodeStatus;
  muxAssetId: string | null;
  muxPlaybackId: string | null;
  muxPlaybackPolicy: string | null;
  durationSeconds: number | null;
  muxResolutionTier: string | null;
  muxPendingUploadId: string | null;
  muxPendingAssetId: string | null;
  releasedAt: Date | null;
};

/** What an event (or the asset's own GET) says about one Mux asset. */
export type AssetEvent = {
  assetId: string;
  /** The direct upload the asset was made from — absent when the payload
   *  does not carry it (the field is optional in the SDK's types). */
  uploadId?: string;
  playbackId?: string;
  policy?: string;
  /** Seconds, as Mux reports them (fractional). */
  duration?: number;
  tier?: string | null;
};

/** A Mux asset as a webhook payload or `assets.retrieve` presents it. */
export type MuxAssetLike = {
  id: string;
  upload_id?: string;
  passthrough?: string;
  playback_ids?: Array<{ id: string; policy: string }>;
  duration?: number;
  resolution_tier?: string;
  status?: string;
};

/** The one Mux call this module makes — injected, so tests pass a stub. */
export type MuxAssetsClient = {
  video: {
    assets: {
      retrieve(
        assetId: string,
        options?: { timeout?: number; maxRetries?: number },
      ): Promise<MuxAssetLike>;
    };
  };
};

export type ModelResult = { row: EpisodeAssetRow; updated: boolean };

// ─── Pure facts ─────────────────────────────────────────────────────────

/** status 'ready' AND a playback id — the state a viewer can watch. */
export function isPlayable(row: Pick<EpisodeAssetRow, "status" | "muxPlaybackId">): boolean {
  return row.status === "ready" && row.muxPlaybackId !== null;
}

/** The payload's or the GET's asset, in the shape the writes take. The
 *  FIRST playback id, as the ready handler has always read it. */
export function toAssetEvent(asset: MuxAssetLike): AssetEvent {
  const first = asset.playback_ids?.[0];
  return {
    assetId: asset.id,
    uploadId: asset.upload_id,
    playbackId: first?.id,
    policy: first?.policy,
    duration: asset.duration,
    tier: asset.resolution_tier ?? null,
  };
}

/** A replacement may go live only with a SIGNED playback id: every asset
 *  this app creates is signed, and the token route mints only for those. */
export function isPlayableEvent(ev: AssetEvent): boolean {
  return typeof ev.playbackId === "string" && ev.policy === "signed";
}

function roundedDuration(ev: AssetEvent): number | null {
  return typeof ev.duration === "number" ? Math.round(ev.duration) : null;
}

const same = (a: string | null, b: string | null) => a !== null && a === b;
const distinct = (a: string | null, b: string | null) => a !== b; // IS DISTINCT FROM

// ─── SQL pieces ─────────────────────────────────────────────────────────

const playableSql = () =>
  and(eq(episodes.status, "ready"), isNotNull(episodes.muxPlaybackId))!;
const assetDistinctFrom = (assetId: string) =>
  sql`${episodes.muxAssetId} IS DISTINCT FROM ${assetId}`;
const returningId = { id: episodes.id };

// ─── W1 startReplacement ────────────────────────────────────────────────
// Record the replacement's upload when it is CREATED, before a byte is
// sent — a short clip can be ready before the browser reports the end of
// its upload. The last upload started wins, except while a replacement is
// processing (R·P): a second upload is refused there.

export function startReplacementModel(row: EpisodeAssetRow, uploadId: string): ModelResult {
  const ok =
    isPlayable(row) &&
    !(row.muxPendingUploadId !== null && row.muxPendingAssetId !== null);
  if (!ok) return { row, updated: false };
  return {
    row: { ...row, muxPendingUploadId: uploadId, muxPendingAssetId: null },
    updated: true,
  };
}

export function startReplacementQuery(db: Db, episodeId: string, uploadId: string) {
  return db
    .update(episodes)
    .set({ muxPendingUploadId: uploadId, muxPendingAssetId: null })
    .where(
      and(
        eq(episodes.id, episodeId),
        playableSql(),
        not(
          and(
            isNotNull(episodes.muxPendingUploadId),
            isNotNull(episodes.muxPendingAssetId),
          )!,
        ),
      ),
    )
    .returning(returningId);
}

export async function startReplacement(db: Db, episodeId: string, uploadId: string) {
  return (await startReplacementQuery(db, episodeId, uploadId)).length > 0;
}

// ─── W2 recordReplacementAsset ──────────────────────────────────────────
// Mux made asset b out of the pending upload u: R·U → R·P.

export function recordReplacementAssetModel(
  row: EpisodeAssetRow,
  uploadId: string,
  assetId: string,
): ModelResult {
  const ok =
    same(row.muxPendingUploadId, uploadId) &&
    distinct(row.muxAssetId, assetId) &&
    (row.muxPendingAssetId === null || row.muxPendingAssetId === assetId);
  if (!ok) return { row, updated: false };
  return { row: { ...row, muxPendingAssetId: assetId }, updated: true };
}

export function recordReplacementAssetQuery(
  db: Db,
  episodeId: string,
  uploadId: string,
  assetId: string,
) {
  return db
    .update(episodes)
    .set({ muxPendingAssetId: assetId })
    .where(
      and(
        eq(episodes.id, episodeId),
        eq(episodes.muxPendingUploadId, uploadId),
        assetDistinctFrom(assetId),
        or(isNull(episodes.muxPendingAssetId), eq(episodes.muxPendingAssetId, assetId)),
      ),
    )
    .returning(returningId);
}

export async function recordReplacementAsset(
  db: Db,
  episodeId: string,
  uploadId: string,
  assetId: string,
) {
  return (await recordReplacementAssetQuery(db, episodeId, uploadId, assetId)).length > 0;
}

// ─── W3a promoteReadyAsset ──────────────────────────────────────────────
// The replacement is ready: the live fields, the quality and the cleared
// pending columns in one UPDATE. Never touches released_at — a replacement
// is not a release. Precondition (checked by `promoteReplacement`, not in
// SQL): the event carries a signed playback id.

/** `matchedU` null = matched by the pending ASSET alone. */
function pendingMatches(row: EpisodeAssetRow, matchedU: string | null, assetId: string) {
  return (
    (matchedU !== null && same(row.muxPendingUploadId, matchedU)) ||
    same(row.muxPendingAssetId, assetId)
  );
}

function pendingMatchesSql(matchedU: string | null, assetId: string) {
  return matchedU === null
    ? eq(episodes.muxPendingAssetId, assetId)
    : or(
        eq(episodes.muxPendingUploadId, matchedU),
        eq(episodes.muxPendingAssetId, assetId),
      )!;
}

export function promoteReadyAssetModel(
  row: EpisodeAssetRow,
  ev: AssetEvent,
  matchedU: string | null,
): ModelResult {
  const ok =
    isPlayable(row) &&
    distinct(row.muxAssetId, ev.assetId) &&
    row.muxPendingUploadId !== null &&
    pendingMatches(row, matchedU, ev.assetId);
  if (!ok) return { row, updated: false };
  return {
    row: {
      ...row,
      muxAssetId: ev.assetId,
      muxPlaybackId: ev.playbackId ?? null,
      muxPlaybackPolicy: "signed",
      durationSeconds: roundedDuration(ev),
      muxResolutionTier: ev.tier ?? null,
      status: "ready",
      muxPendingUploadId: null,
      muxPendingAssetId: null,
    },
    updated: true,
  };
}

export function promoteReadyAssetQuery(
  db: Db,
  episodeId: string,
  ev: AssetEvent,
  matchedU: string | null,
) {
  return db
    .update(episodes)
    .set({
      muxAssetId: ev.assetId,
      muxPlaybackId: ev.playbackId ?? null,
      muxPlaybackPolicy: "signed",
      durationSeconds: roundedDuration(ev),
      muxResolutionTier: ev.tier ?? null,
      status: "ready",
      muxPendingUploadId: null,
      muxPendingAssetId: null,
    })
    .where(
      and(
        eq(episodes.id, episodeId),
        playableSql(),
        assetDistinctFrom(ev.assetId),
        isNotNull(episodes.muxPendingUploadId),
        pendingMatchesSql(matchedU, ev.assetId),
      ),
    )
    .returning(returningId);
}

// ─── W4 failReplacement ─────────────────────────────────────────────────
// The replacement errored (or is not playable): R·U / R·P → R·F. The live
// fields are not touched — the old video stays on the site.

export function failReplacementModel(
  row: EpisodeAssetRow,
  uploadId: string | null,
  assetId: string,
): ModelResult {
  const ok =
    row.muxPendingUploadId !== null &&
    pendingMatches(row, uploadId, assetId) &&
    distinct(row.muxAssetId, assetId);
  if (!ok) return { row, updated: false };
  return {
    row: { ...row, muxPendingUploadId: null, muxPendingAssetId: assetId },
    updated: true,
  };
}

export function failReplacementQuery(
  db: Db,
  episodeId: string,
  uploadId: string | null,
  assetId: string,
) {
  return db
    .update(episodes)
    .set({ muxPendingUploadId: null, muxPendingAssetId: assetId })
    .where(
      and(
        eq(episodes.id, episodeId),
        isNotNull(episodes.muxPendingUploadId),
        pendingMatchesSql(uploadId, assetId),
        assetDistinctFrom(assetId),
      ),
    )
    .returning(returningId);
}

async function failReplacement(
  db: Db,
  episodeId: string,
  uploadId: string | null,
  assetId: string,
): Promise<boolean> {
  const updated = (await failReplacementQuery(db, episodeId, uploadId, assetId)).length > 0;
  if (updated) console.warn("mux: replacement asset errored", { episodeId, assetId });
  return updated;
}

// ─── promoteReplacement — the precondition + W3a, or W4 ─────────────────

export type PromoteOutcome = "promoted" | "failed" | "refused";

export function promoteReplacementModel(
  row: EpisodeAssetRow,
  ev: AssetEvent,
  matchedU: string | null,
): ModelResult & { outcome: PromoteOutcome } {
  if (!isPlayableEvent(ev)) {
    const r = failReplacementModel(row, matchedU, ev.assetId);
    return { ...r, outcome: r.updated ? "failed" : "refused" };
  }
  const r = promoteReadyAssetModel(row, ev, matchedU);
  return { ...r, outcome: r.updated ? "promoted" : "refused" };
}

/** Durations differing by more than this read as a different cut — worth
 *  a look at the intro marks and the fork window. */
export const DURATION_CHANGE_SECONDS = 2;

export async function promoteReplacement(
  db: Db,
  row: EpisodeAssetRow,
  ev: AssetEvent,
  matchedU: string | null,
): Promise<PromoteOutcome> {
  if (!isPlayableEvent(ev)) {
    console.warn("mux: replacement asset not playable", {
      episodeId: row.id,
      assetId: ev.assetId,
      policy: ev.policy ?? null,
    });
    return (await failReplacement(db, row.id, matchedU, ev.assetId)) ? "failed" : "refused";
  }
  const updated = (await promoteReadyAssetQuery(db, row.id, ev, matchedU)).length > 0;
  if (!updated) return "refused";
  const next = roundedDuration(ev);
  const durationDeltaSeconds =
    next !== null && row.durationSeconds !== null ? next - row.durationSeconds : null;
  console.log("mux: episode video replaced", {
    episodeId: row.id,
    assetId: ev.assetId,
    supersededAssetId: row.muxAssetId,
    durationDeltaSeconds,
  });
  if (durationDeltaSeconds !== null && Math.abs(durationDeltaSeconds) > DURATION_CHANGE_SECONDS) {
    Sentry.captureMessage("mux: replacement changed duration", {
      level: "warning",
      tags: { episodeId: row.id },
      extra: { assetId: ev.assetId, durationDeltaSeconds },
    });
  }
  return "promoted";
}

// ─── W3c applyLegacyReady ───────────────────────────────────────────────
// The pre-#542 ready write, made atomic: only onto a row with THIS asset (a
// redelivery) or onto a row with no asset that is NOT playable — a playable
// row whose asset id was never recorded (a seeded or hand-entered row) is
// not re-pointed by an event that matched no replacement. Never touches the
// pending columns. An
// event with no playback id writes nothing — a 'ready' row without one is
// the state no viewer path can serve.

export function applyLegacyReadyModel(row: EpisodeAssetRow, ev: AssetEvent): ModelResult {
  const ok =
    typeof ev.playbackId === "string" &&
    (row.muxAssetId === ev.assetId || (row.muxAssetId === null && !isPlayable(row)));
  if (!ok) return { row, updated: false };
  return {
    row: {
      ...row,
      muxAssetId: ev.assetId,
      muxPlaybackId: ev.playbackId!,
      muxPlaybackPolicy: ev.policy ?? null,
      durationSeconds: roundedDuration(ev),
      muxResolutionTier: ev.tier ?? null,
      status: "ready",
    },
    updated: true,
  };
}

export function applyLegacyReadyQuery(db: DbOrTx, episodeId: string, ev: AssetEvent) {
  return db
    .update(episodes)
    .set({
      muxAssetId: ev.assetId,
      muxPlaybackId: ev.playbackId ?? null,
      muxPlaybackPolicy: ev.policy ?? null,
      durationSeconds: roundedDuration(ev),
      muxResolutionTier: ev.tier ?? null,
      status: "ready",
    })
    .where(
      and(
        eq(episodes.id, episodeId),
        or(
          eq(episodes.muxAssetId, ev.assetId),
          and(isNull(episodes.muxAssetId), not(playableSql())),
        ),
      ),
    )
    .returning(returningId);
}

/** The release stamp follows a FIRST video, never a re-delivery or a
 *  replacement: only when the write landed and the pre-read was not
 *  already ready. */
export function stampsRelease(preRead: Pick<EpisodeAssetRow, "status">, updated: boolean) {
  return updated && preRead.status !== "ready";
}

// Release stamp (write-if-null): an episode landing ready on an
// already-published show is public from this moment — the analytics
// release-retention window keys on it. Uploads to draft shows get stamped
// later by the publish action instead. Separate targeted UPDATE so a
// re-encoded asset can't move an existing release date.
export function stampReleaseQuery(db: DbOrTx, episodeId: string) {
  return db
    .update(episodes)
    .set({ releasedAt: new Date() })
    .where(
      and(
        eq(episodes.id, episodeId),
        isNull(episodes.releasedAt),
        // A branch (#143) is not a release — no pulse marker, no
        // release-retention row for an episode nobody reaches by
        // position. Same rule as the publish action's stamp.
        isNull(episodes.branchOfEpisodeId),
        inArray(
          episodes.seasonId,
          db
            .select({ id: seasons.id })
            .from(seasons)
            .innerJoin(shows, eq(seasons.showId, shows.id))
            .where(and(eq(shows.status, "published"), isNull(shows.deletedAt))),
        ),
      ),
    );
}

/** The stamp in the models: `releaseEligible` = the show is published and
 *  the episode is not a branch (what the SQL's subquery decides). */
export function stampReleaseModel(
  row: EpisodeAssetRow,
  releaseEligible: boolean,
  now: Date,
): EpisodeAssetRow {
  return releaseEligible && row.releasedAt === null ? { ...row, releasedAt: now } : row;
}

export async function applyLegacyReady(
  db: Db,
  row: EpisodeAssetRow,
  ev: AssetEvent,
  eventType = "video.asset.ready",
): Promise<boolean> {
  if (typeof ev.playbackId !== "string") {
    console.warn("mux: ready asset without a playback id", {
      episodeId: row.id,
      assetId: ev.assetId,
    });
    return false;
  }
  // One transaction: the stamp keys on the pre-read not being ready yet, so
  // a ready write committed without its stamp (a failed stamp, then Mux's
  // retry) would read 'ready' on the retry and never stamp. Rolled back
  // together, the retry starts from the same pre-read and stamps.
  const updated = await db.transaction(async (tx) => {
    const u = (await applyLegacyReadyQuery(tx, row.id, ev)).length > 0;
    if (stampsRelease(row, u)) await stampReleaseQuery(tx, row.id);
    return u;
  });
  if (!updated && row.muxAssetId) {
    // Episode already attached to a different asset — refused. This blocks
    // an edited passthrough (or a forged event) from re-pointing someone
    // else's episode, and a superseded or discarded replacement from coming
    // back.
    console.warn(`${eventType} would re-point episode to a different asset`, {
      assetId: ev.assetId,
      passthrough: row.id,
      existingMuxAssetId: row.muxAssetId,
    });
  }
  return updated;
}

// ─── Legacy errored / created ───────────────────────────────────────────

export function applyLegacyErroredModel(row: EpisodeAssetRow, assetId: string): ModelResult {
  const ok = (row.muxAssetId === null || row.muxAssetId === assetId) && !isPlayable(row);
  if (!ok) return { row, updated: false };
  return { row: { ...row, status: "errored", muxAssetId: assetId }, updated: true };
}

export function applyLegacyErroredQuery(db: Db, episodeId: string, assetId: string) {
  return db
    .update(episodes)
    .set({ status: "errored", muxAssetId: assetId })
    .where(
      and(
        eq(episodes.id, episodeId),
        or(isNull(episodes.muxAssetId), eq(episodes.muxAssetId, assetId)),
        not(playableSql()),
      ),
    )
    .returning(returningId);
}

// Mux has made an asset out of a finished upload and started transcoding
// (#512): (processing, asset) is the transcoding state. Fills an EMPTY
// asset id on a row that is still `processing` — a ready or errored row is
// left alone.
export function fillCreatedAssetModel(row: EpisodeAssetRow, assetId: string): ModelResult {
  const ok = row.muxAssetId === null && row.status === "processing";
  if (!ok) return { row, updated: false };
  return { row: { ...row, muxAssetId: assetId }, updated: true };
}

export function fillCreatedAssetQuery(db: Db, episodeId: string, assetId: string) {
  return db
    .update(episodes)
    .set({ muxAssetId: assetId })
    .where(
      and(
        eq(episodes.id, episodeId),
        isNull(episodes.muxAssetId),
        eq(episodes.status, "processing"),
      ),
    )
    .returning(returningId);
}

// ─── The admin panel's writes (markEpisodeReprocessing & co.) ──────────

/** The mark's belt for an errored asset on a NOT playable row. */
export function markLegacyErroredModel(row: EpisodeAssetRow, assetId: string): ModelResult {
  const ok = !isPlayable(row) && distinct(row.muxAssetId, assetId);
  if (!ok) return { row, updated: false };
  return { row: { ...row, status: "errored", muxAssetId: assetId }, updated: true };
}

export function markLegacyErroredQuery(db: Db, episodeId: string, assetId: string) {
  return db
    .update(episodes)
    .set({ status: "errored", muxAssetId: assetId })
    .where(and(eq(episodes.id, episodeId), not(playableSql()), assetDistinctFrom(assetId)))
    .returning(returningId);
}

/** The mark's belt for an asset that is ALREADY ready when the browser
 *  reports the end of the upload, on a NOT playable row. Not W3c: W3c
 *  refuses a row that still names its previous (errored) asset, and the
 *  webhook already refused this ready for that reason — the mark is the one
 *  writer that knows the asset is this upload's. A legacy write: clears the
 *  pending columns. */
export function markLegacyReadyModel(row: EpisodeAssetRow, ev: AssetEvent): ModelResult {
  const ok = typeof ev.playbackId === "string" && !isPlayable(row);
  if (!ok) return { row, updated: false };
  return {
    row: {
      ...row,
      muxAssetId: ev.assetId,
      muxPlaybackId: ev.playbackId!,
      muxPlaybackPolicy: ev.policy ?? null,
      durationSeconds: roundedDuration(ev),
      muxResolutionTier: ev.tier ?? null,
      status: "ready",
      muxPendingUploadId: null,
      muxPendingAssetId: null,
    },
    updated: true,
  };
}

export function markLegacyReadyQuery(db: DbOrTx, episodeId: string, ev: AssetEvent) {
  return db
    .update(episodes)
    .set({
      muxAssetId: ev.assetId,
      muxPlaybackId: ev.playbackId ?? null,
      muxPlaybackPolicy: ev.policy ?? null,
      durationSeconds: roundedDuration(ev),
      muxResolutionTier: ev.tier ?? null,
      status: "ready",
      muxPendingUploadId: null,
      muxPendingAssetId: null,
    })
    .where(and(eq(episodes.id, episodeId), not(playableSql())))
    .returning(returningId);
}

/** The pre-#542 mark on a NOT playable row: transcoding (asset known) or
 *  "waiting for Mux" (asset null). Never onto a playable row. */
export function markLegacyProcessingModel(
  row: EpisodeAssetRow,
  assetId: string | null,
): ModelResult {
  const ok = !isPlayable(row) && (assetId === null || distinct(row.muxAssetId, assetId));
  if (!ok) return { row, updated: false };
  return {
    row: {
      ...row,
      status: "processing",
      muxAssetId: assetId,
      muxPlaybackId: null,
      muxPlaybackPolicy: null,
      durationSeconds: null,
      muxResolutionTier: null,
      muxPendingUploadId: null,
      muxPendingAssetId: null,
    },
    updated: true,
  };
}

export function markLegacyProcessingQuery(db: Db, episodeId: string, assetId: string | null) {
  return db
    .update(episodes)
    .set({
      status: "processing",
      muxAssetId: assetId,
      muxPlaybackId: null,
      muxPlaybackPolicy: null,
      durationSeconds: null,
      muxResolutionTier: null,
      muxPendingUploadId: null,
      muxPendingAssetId: null,
    })
    .where(
      assetId === null
        ? and(eq(episodes.id, episodeId), not(playableSql()))
        : and(eq(episodes.id, episodeId), not(playableSql()), assetDistinctFrom(assetId)),
    )
    .returning(returningId);
}

/** A playable row whose replacement upload was never recorded (the row
 *  became playable during the upload): adopt it as R·U. */
export function adoptReplacementModel(row: EpisodeAssetRow, uploadId: string): ModelResult {
  const ok =
    isPlayable(row) && row.muxPendingUploadId === null && row.muxPendingAssetId === null;
  if (!ok) return { row, updated: false };
  return { row: { ...row, muxPendingUploadId: uploadId, muxPendingAssetId: null }, updated: true };
}

export function adoptReplacementQuery(db: Db, episodeId: string, uploadId: string) {
  return db
    .update(episodes)
    .set({ muxPendingUploadId: uploadId, muxPendingAssetId: null })
    .where(
      and(
        eq(episodes.id, episodeId),
        playableSql(),
        isNull(episodes.muxPendingUploadId),
        isNull(episodes.muxPendingAssetId),
      ),
    )
    .returning(returningId);
}

/** «Отменить новую версию» (R·P) / «Скрыть» (R·F): only the pending asset
 *  the admin was SHOWN — a stale page cannot discard a newer one. */
export function discardPendingModel(row: EpisodeAssetRow, shownAssetId: string): ModelResult {
  if (!same(row.muxPendingAssetId, shownAssetId)) return { row, updated: false };
  return {
    row: { ...row, muxPendingUploadId: null, muxPendingAssetId: null },
    updated: true,
  };
}

export function discardPendingQuery(db: Db, episodeId: string, shownAssetId: string) {
  return db
    .update(episodes)
    .set({ muxPendingUploadId: null, muxPendingAssetId: null })
    .where(and(eq(episodes.id, episodeId), eq(episodes.muxPendingAssetId, shownAssetId)))
    .returning(returningId);
}

/** R·U whose upload Mux reports as errored / cancelled / timed out → R. */
export function clearAbandonedUploadModel(row: EpisodeAssetRow, uploadId: string): ModelResult {
  const ok = same(row.muxPendingUploadId, uploadId) && row.muxPendingAssetId === null;
  if (!ok) return { row, updated: false };
  return { row: { ...row, muxPendingUploadId: null }, updated: true };
}

export function clearAbandonedUploadQuery(db: Db, episodeId: string, uploadId: string) {
  return db
    .update(episodes)
    .set({ muxPendingUploadId: null })
    .where(
      and(
        eq(episodes.id, episodeId),
        eq(episodes.muxPendingUploadId, uploadId),
        isNull(episodes.muxPendingAssetId),
      ),
    )
    .returning(returningId);
}

// ─── matchReplacement — is this event about the pending replacement? ────

export type MatchResult =
  | { kind: "match"; matchedU: string | null }
  | { kind: "no" }
  | { kind: "retry" };

/** Everything the decision needs without asking Mux — or "lookup" when
 *  only the asset's own GET can tell (an R·U row and a payload without
 *  `upload_id`). */
export function matchWithoutLookup(
  row: EpisodeAssetRow,
  ev: AssetEvent,
): MatchResult | { kind: "lookup" } {
  const pu = row.muxPendingUploadId;
  const pa = row.muxPendingAssetId;
  if (pu === null && pa === null) return { kind: "no" };
  if (pa !== null && ev.assetId === pa) return { kind: "match", matchedU: pu };
  if (ev.uploadId !== undefined) {
    return pu !== null && ev.uploadId === pu ? { kind: "match", matchedU: pu } : { kind: "no" };
  }
  if (pu !== null && pa === null) return { kind: "lookup" };
  return { kind: "no" };
}

/** The asset's own GET binds it to its upload — unlike the upload's
 *  `asset_id`, it cannot lag: the asset exists once its event fires. */
export function matchFromLookup(row: EpisodeAssetRow, asset: MuxAssetLike): MatchResult {
  return row.muxPendingUploadId !== null &&
    asset.upload_id === row.muxPendingUploadId &&
    asset.passthrough === row.id
    ? { kind: "match", matchedU: row.muxPendingUploadId }
    : { kind: "no" };
}

export async function matchReplacement(
  row: EpisodeAssetRow,
  ev: AssetEvent,
  mux: MuxAssetsClient,
): Promise<MatchResult> {
  const quick = matchWithoutLookup(row, ev);
  if (quick.kind !== "lookup") return quick;
  try {
    const asset = await mux.video.assets.retrieve(ev.assetId, {
      timeout: 3_000,
      maxRetries: 0,
    });
    return matchFromLookup(row, asset);
  } catch (e) {
    logMuxFailure("mux: asset lookup failed", row.id, ev.assetId, e);
    return { kind: "retry" };
  }
}

// ─── The webhook's dispatch ─────────────────────────────────────────────

export type AssetEventType = "created" | "ready" | "errored";

type Step =
  | "recordReplacementAsset"
  | "fillCreatedAsset"
  | "promoteReplacement"
  | "applyLegacyReady"
  | "failReplacement"
  | "applyLegacyErrored";

/** The writes an event tries, in order; the first that updates a row ends
 *  the event. One table for the route and for the models, so the two
 *  cannot disagree. A matched `created` that updates nothing ends there: a
 *  parallel promotion has already cleared the pending upload. */
export function assetEventSteps(
  type: AssetEventType,
  match: Exclude<MatchResult, { kind: "retry" }>,
): Step[] {
  const matched = match.kind === "match";
  switch (type) {
    case "created":
      return matched ? ["recordReplacementAsset"] : ["fillCreatedAsset"];
    case "ready":
      return matched ? ["promoteReplacement", "applyLegacyReady"] : ["applyLegacyReady"];
    case "errored":
      return matched ? ["failReplacement", "applyLegacyErrored"] : ["applyLegacyErrored"];
  }
}

export type AssetEventOutcome =
  | { kind: "retry" }
  | { kind: "applied"; step: Step | null };

/** The dispatch in the models — what the route does, minus the I/O.
 *  `releaseEligible` feeds the release stamp's subquery. */
export function applyAssetEventModel(
  row: EpisodeAssetRow,
  type: AssetEventType,
  ev: AssetEvent,
  match: MatchResult,
  opts: { releaseEligible: boolean; now: Date; preRead?: EpisodeAssetRow },
): { row: EpisodeAssetRow; outcome: AssetEventOutcome } {
  if (match.kind === "retry") return { row, outcome: { kind: "retry" } };
  const preRead = opts.preRead ?? row;
  const matchedU = match.kind === "match" ? match.matchedU : null;
  for (const step of assetEventSteps(type, match)) {
    let r: ModelResult;
    switch (step) {
      case "recordReplacementAsset":
        r =
          matchedU === null
            ? { row, updated: false }
            : recordReplacementAssetModel(row, matchedU, ev.assetId);
        break;
      case "fillCreatedAsset":
        r = fillCreatedAssetModel(row, ev.assetId);
        break;
      case "promoteReplacement":
        r = promoteReplacementModel(row, ev, matchedU);
        break;
      case "applyLegacyReady": {
        r = applyLegacyReadyModel(row, ev);
        if (stampsRelease(preRead, r.updated)) {
          r = { ...r, row: stampReleaseModel(r.row, opts.releaseEligible, opts.now) };
        }
        break;
      }
      case "failReplacement":
        r = failReplacementModel(row, matchedU, ev.assetId);
        break;
      case "applyLegacyErrored":
        r = applyLegacyErroredModel(row, ev.assetId);
        break;
    }
    if (r.updated) return { row: r.row, outcome: { kind: "applied", step } };
  }
  return { row, outcome: { kind: "applied", step: null } };
}

/** The dispatch against the database. `row` is the pre-read. */
export async function applyAssetEvent(
  db: Db,
  row: EpisodeAssetRow,
  type: AssetEventType,
  ev: AssetEvent,
  match: MatchResult,
): Promise<AssetEventOutcome> {
  if (match.kind === "retry") return { kind: "retry" };
  const eventType = `video.asset.${type}`;
  const matchedU = match.kind === "match" ? match.matchedU : null;
  for (const step of assetEventSteps(type, match)) {
    let updated: boolean;
    switch (step) {
      case "recordReplacementAsset":
        updated = matchedU !== null && (await recordReplacementAsset(db, row.id, matchedU, ev.assetId));
        break;
      case "fillCreatedAsset":
        if (row.muxAssetId && row.muxAssetId !== ev.assetId) {
          console.warn(`${eventType} would re-point episode to a different asset`, {
            assetId: ev.assetId,
            passthrough: row.id,
            existingMuxAssetId: row.muxAssetId,
          });
          return { kind: "applied", step: null };
        }
        updated = (await fillCreatedAssetQuery(db, row.id, ev.assetId)).length > 0;
        break;
      case "promoteReplacement":
        updated = (await promoteReplacement(db, row, ev, matchedU)) !== "refused";
        break;
      case "applyLegacyReady":
        updated = await applyLegacyReady(db, row, ev, eventType);
        break;
      case "failReplacement":
        updated = await failReplacement(db, row.id, matchedU, ev.assetId);
        break;
      case "applyLegacyErrored":
        updated = (await applyLegacyErroredQuery(db, row.id, ev.assetId)).length > 0;
        if (!updated && match.kind === "no") {
          console.warn(`${eventType} refused`, {
            assetId: ev.assetId,
            passthrough: row.id,
            existingMuxAssetId: row.muxAssetId,
          });
        }
        break;
    }
    if (updated) return { kind: "applied", step };
  }
  return { kind: "applied", step: null };
}

// ─── settleKnownAsset — the mark's and reconcile's shared path ─────────

export type SettleOutcome = "promoted" | "failed" | "processing" | "unavailable";

/** What the asset's GET means for a pending replacement. A ready asset
 *  without a signed playback id goes through promoteReplacement too, which
 *  fails it. */
export function settleDecision(asset: MuxAssetLike): "promote" | "fail" | "wait" {
  if (asset.status === "errored") return "fail";
  if (asset.status === "ready") return "promote";
  return "wait";
}

export function settleKnownAssetModel(
  row: EpisodeAssetRow,
  uploadId: string,
  assetId: string,
  asset: MuxAssetLike | "unavailable",
): { row: EpisodeAssetRow; outcome: SettleOutcome } {
  const current = recordReplacementAssetModel(row, uploadId, assetId).row;
  if (asset === "unavailable") return { row: current, outcome: "unavailable" };
  const decision = settleDecision(asset);
  if (decision === "wait") return { row: current, outcome: "processing" };
  const ev = toAssetEvent(asset);
  if (decision === "promote") {
    const r = promoteReplacementModel(current, ev, uploadId);
    if (r.updated) return { row: r.row, outcome: r.outcome === "promoted" ? "promoted" : "failed" };
  } else {
    const r = failReplacementModel(current, uploadId, ev.assetId);
    if (r.updated) return { row: r.row, outcome: "failed" };
  }
  return {
    row: current,
    outcome: current.muxAssetId === assetId ? "promoted" : "processing",
  };
}

/** Record b as the pending asset, then ask Mux about it and finish the
 *  replacement if the asset has already settled. A write that matched no
 *  row is answered from a fresh read: already promoted, or still pending /
 *  superseded / discarded (the page shows which). */
export async function settleKnownAsset(
  db: Db,
  mux: MuxAssetsClient,
  row: EpisodeAssetRow,
  uploadId: string,
  assetId: string,
): Promise<SettleOutcome> {
  await recordReplacementAsset(db, row.id, uploadId, assetId);
  let asset: MuxAssetLike;
  try {
    asset = await mux.video.assets.retrieve(assetId, { timeout: 5_000, maxRetries: 0 });
  } catch (e) {
    logMuxFailure("mux: asset lookup failed", row.id, assetId, e);
    return "unavailable";
  }
  const decision = settleDecision(asset);
  if (decision === "wait") return "processing";
  const ev = toAssetEvent(asset);
  if (decision === "promote") {
    const outcome = await promoteReplacement(db, row, ev, uploadId);
    if (outcome !== "refused") return outcome;
  } else if (await failReplacement(db, row.id, uploadId, assetId)) {
    return "failed";
  }
  const fresh = await loadEpisodeAsset(db, row.id);
  return fresh?.muxAssetId === assetId ? "promoted" : "processing";
}

// ─── Reads ──────────────────────────────────────────────────────────────

const rowColumns = {
  id: episodes.id,
  status: episodes.status,
  muxAssetId: episodes.muxAssetId,
  muxPlaybackId: episodes.muxPlaybackId,
  muxPlaybackPolicy: episodes.muxPlaybackPolicy,
  durationSeconds: episodes.durationSeconds,
  muxResolutionTier: episodes.muxResolutionTier,
  muxPendingUploadId: episodes.muxPendingUploadId,
  muxPendingAssetId: episodes.muxPendingAssetId,
  releasedAt: episodes.releasedAt,
};

export async function loadEpisodeAsset(db: Db, episodeId: string): Promise<EpisodeAssetRow | null> {
  const [row] = await db.select(rowColumns).from(episodes).where(eq(episodes.id, episodeId)).limit(1);
  return row ?? null;
}

// Mux's `passthrough` is operator-editable (anyone with Mux dashboard
// access can change it on an asset after upload), and a compromised webhook
// signing secret turns any signed body into a valid event. It is not
// trusted as an episode id: the row must exist. Answers null (the route
// then says 200, so Mux does not retry a malformed or forged event) with a
// warn.
export async function loadEpisodeForPassthrough(
  db: Db,
  passthrough: string | undefined,
  assetId: string,
  eventType: string,
): Promise<EpisodeAssetRow | null> {
  if (!passthrough || !isUuid(passthrough)) {
    console.warn(`${eventType} with invalid passthrough`, { assetId, passthrough });
    return null;
  }
  const row = await loadEpisodeAsset(db, passthrough);
  if (!row) {
    console.warn(`${eventType} passthrough matches no episode`, { assetId, passthrough });
    return null;
  }
  return row;
}

// The episode id, the asset id, the error's class and Mux's HTTP status —
// never the message or a body.
function logMuxFailure(what: string, episodeId: string, assetId: string, e: unknown) {
  console.error(what, {
    episodeId,
    assetId,
    error: e instanceof Error ? e.name : "unknown",
    status:
      typeof e === "object" && e !== null && "status" in e
        ? (e as { status?: unknown }).status
        : undefined,
  });
}
