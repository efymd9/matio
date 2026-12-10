import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The admin actions around an episode's video (#542): minting a direct
// upload, marking it finished, discarding a pending replacement and asking
// Mux about it when a webhook was lost. The real actions, the real
// lib/episode-asset.ts and the real Drizzle builders run over a fake
// postgres client holding ONE episodes row (lib/test-support/
// fake-episode-db.ts), so every assertion is about the row the actions
// leave behind — and the one rule above all: a playable episode is never
// taken off the site by anything done here.
//
// Also the older contract (#130, #512, #537): what we hand Mux when minting
// an upload URL, and that a Mux failure is a code, never a throw.

const h = vi.hoisted(() => ({
  row: null as Record<string, string | number | null> | null,
  published: true,
  statements: [] as Array<{ sql: string; params: unknown[] }>,
  selectBarrier: 0,
  heldSelects: [] as Array<() => void>,
  failWhen: null as RegExp | null,
  /** Every Mux call and every statement, in order. */
  order: [] as string[],
  create: vi.fn(),
  uploadGet: vi.fn(),
  assetGet: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn() }));
vi.mock("@/lib/mux", () => ({
  getMux: () => ({
    video: {
      uploads: {
        create: (...a: unknown[]) => {
          h.order.push("mux:uploads.create");
          return h.create(...a);
        },
        retrieve: (...a: unknown[]) => {
          h.order.push("mux:uploads.retrieve");
          return h.uploadGet(...a);
        },
      },
      assets: {
        retrieve: (...a: unknown[]) => {
          h.order.push("mux:assets.retrieve");
          return h.assetGet(...a);
        },
      },
    },
  }),
}));
vi.mock("@/lib/admin", () => ({ requireAdmin: async () => ({ id: "admin-1" }) }));
vi.mock("next/cache", () => ({
  refresh: h.refresh,
  revalidatePath: () => undefined,
  revalidateTag: () => undefined,
  unstable_cache: (fn: unknown) => fn,
}));
vi.mock("@/db", async () => {
  const { drizzle } = await import("drizzle-orm/postgres-js");
  const schema = await import("@/db/schema");
  const { fakePostgresClient } = await import(
    "@/lib/test-support/fake-episode-db"
  );
  const client = fakePostgresClient(h);
  const unsafe = client.unsafe.bind(client);
  client.unsafe = (sql: string, params: unknown[]) => {
    h.order.push(sql.startsWith("select") ? "db:select" : "db:update");
    return unsafe(sql, params);
  };
  return { db: drizzle(client as never, { schema }) };
});

import { evalWhere, type Row } from "@/lib/test-support/fake-episode-db";
import {
  createMuxUpload,
  discardPendingVersion,
  markEpisodeReprocessing,
  reconcilePendingVersion,
} from "./actions";

// ─── Fixtures ───────────────────────────────────────────────────────────

const E = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

function episode(over: Row = {}): Row {
  return {
    id: E,
    status: "processing",
    mux_asset_id: null,
    mux_playback_id: null,
    mux_playback_policy: null,
    duration_seconds: null,
    mux_resolution_tier: null,
    mux_pending_upload_id: null,
    mux_pending_asset_id: null,
    released_at: null,
    branch_of_episode_id: null,
    ...over,
  };
}
/** Playable on asset a0. */
const R = (over: Row = {}) =>
  episode({
    status: "ready",
    mux_asset_id: "a0",
    mux_playback_id: "pb-a0",
    mux_playback_policy: "signed",
    duration_seconds: 600,
    mux_resolution_tier: "1080p",
    ...over,
  });
const RU = (u = "upload-1") => R({ mux_pending_upload_id: u });
const RP = (u = "upload-1", b = "b1") => R({ mux_pending_upload_id: u, mux_pending_asset_id: b });
const RF = (b = "b1") => R({ mux_pending_asset_id: b });
/** No video yet (N), transcoding (T), errored (E). */
const N = () => episode();
const T = (a = "a1") => episode({ mux_asset_id: a });
const Er = (a = "a-old") => episode({ status: "errored", mux_asset_id: a });

/** What Mux answers about upload `id`, made for episode E. */
const upload = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  status: "asset_created",
  new_asset_settings: { passthrough: E },
  ...over,
});
const readyAsset = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  status: "ready",
  upload_id: "upload-1",
  passthrough: E,
  playback_ids: [{ id: `pb-${id}`, policy: "signed" }],
  duration: 601.4,
  resolution_tier: "2160p",
  ...over,
});
const erroredAsset = (id: string) => ({ id, status: "errored", passthrough: E });
const preparingAsset = (id: string) => ({ id, status: "preparing", passthrough: E });

function muxApiError(status: number, message: string) {
  return Object.assign(new Error(message), { name: "BadRequestError", status });
}

const writes = () => h.statements.filter((s) => s.sql.startsWith("update"));
/** The invariant of the whole feature, checked after every action. */
function expectNeverNulled() {
  if (h.row?.status === "ready") expect(h.row.mux_playback_id).not.toBeNull();
}

let error: ReturnType<typeof vi.spyOn>;
let log: ReturnType<typeof vi.spyOn>;
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  h.row = N();
  h.published = true;
  h.statements = [];
  h.selectBarrier = 0;
  h.heldSelects = [];
  h.failWhen = null;
  h.order = [];
  h.refresh.mockReset();
  h.create.mockReset().mockResolvedValue({
    id: "upload-1",
    url: "https://storage.example/session",
  });
  h.uploadGet.mockReset().mockResolvedValue(upload("upload-1", { status: "waiting" }));
  h.assetGet.mockReset().mockRejectedValue(new Error("unexpected asset GET"));
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://matio.tv");
  error = vi.spyOn(console, "error").mockImplementation(() => {});
  log = vi.spyOn(console, "log").mockImplementation(() => {});
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  expectNeverNulled();
  vi.unstubAllEnvs();
  error.mockRestore();
  log.mockRestore();
  warn.mockRestore();
});

// ─── createMuxUpload: what Mux is asked for ─────────────────────────────

describe("createMuxUpload — the upload Mux is asked for", () => {
  it("gives the upload URL a full day to live, not Mux's default hour", async () => {
    // An hour does not cover a multi-gigabyte master on a slow uplink — the
    // Mux account is full of our own `timed_out` uploads from that default
    // (issue #130).
    await createMuxUpload(E);
    expect(h.create.mock.calls[0][0].timeout).toBe(86_400);
  });

  it("scopes the URL to our own origin so a leaked link is useless elsewhere", async () => {
    await createMuxUpload(E);
    expect(h.create.mock.calls[0][0].cors_origin).toBe("https://matio.tv");
  });

  it("asks Mux for a signed asset tied to the episode", async () => {
    // Signed playback is what makes /api/playback-token the only way in;
    // passthrough is how the webhook finds the episode again.
    await createMuxUpload(E);
    const settings = h.create.mock.calls[0][0].new_asset_settings;
    expect(settings.playback_policies).toEqual(["signed"]);
    expect(settings.passthrough).toBe(E);
  });

  it("lets a 4K master be stored at 2160p — a ceiling, so a 1080p file stays 1080p", async () => {
    // Without the setting Mux stores every asset at 1080p at most (#537).
    await createMuxUpload(E);
    const settings = h.create.mock.calls[0][0].new_asset_settings;
    expect(settings.max_resolution_tier).toBe("2160p");
    expect(settings).not.toHaveProperty("video_quality");
  });

  it("never mints an upload for an episode that does not exist — nor for a malformed id, before any read", async () => {
    h.row = null;
    await expect(createMuxUpload(E)).rejects.toThrow("Episode not found");
    await expect(createMuxUpload("ghost")).rejects.toThrow("Episode not found");
    expect(h.create).not.toHaveBeenCalled();
    // The malformed id never reached Postgres (a 22P02 there).
    expect(h.statements).toHaveLength(1);
  });

  it("answers mux_unavailable when Mux refuses — a code, not a throw, logged without Mux's text", async () => {
    // A thrown action's message is masked in production (#512).
    h.create.mockRejectedValue(
      muxApiError(400, "Free plan is limited to 10 assets for cors_origin https://matio.tv"),
    );

    const result = await createMuxUpload(E);

    expect(result).toEqual({ ok: false, code: "mux_unavailable" });
    expect(error).toHaveBeenCalledWith("createMuxUpload: Mux refused the upload", {
      episodeId: E,
      error: "BadRequestError",
      status: 400,
    });
    expect(JSON.stringify(error.mock.calls)).not.toContain("Free plan");
  });

  it("answers mux_unavailable when Mux returns an upload with no URL, or fails with a non-Error", async () => {
    h.create.mockResolvedValue({ id: "upload-1" });
    expect(await createMuxUpload(E)).toEqual({ ok: false, code: "mux_unavailable" });
    h.create.mockRejectedValue("socket hang up");
    expect(await createMuxUpload(E)).toEqual({ ok: false, code: "mux_unavailable" });
    expect(error).toHaveBeenCalledWith("createMuxUpload: Mux refused the upload", {
      episodeId: E,
      error: "unknown",
      status: undefined,
    });
  });
});

// ─── createMuxUpload: the row ───────────────────────────────────────────

describe("createMuxUpload — what it records", () => {
  it("T-M1: on a playable row it records the upload as the pending replacement — and nothing else", async () => {
    h.row = R();

    const result = await createMuxUpload(E);

    expect(result).toEqual({
      ok: true,
      uploadUrl: "https://storage.example/session",
      uploadId: "upload-1",
      replacing: true,
    });
    expect(h.row).toEqual(RU("upload-1"));
  });

  it("T-M1: a newer upload takes the slot of an upload that never produced an asset (R·U), and of a failed one (R·F)", async () => {
    h.row = RU("upload-0");
    expect((await createMuxUpload(E)).ok).toBe(true);
    expect(h.row).toEqual(RU("upload-1"));

    h.row = RF("b0");
    expect(await createMuxUpload(E)).toMatchObject({ ok: true, replacing: true });
    expect(h.row).toEqual(RU("upload-1"));
  });

  it.each([
    ["no video (N)", N],
    ["transcoding (T)", () => T()],
    ["errored (E)", () => Er()],
  ])("T-M2: on a row with %s it writes nothing — the legacy path", async (_label, make) => {
    h.row = make();
    const before = { ...h.row };

    const result = await createMuxUpload(E);

    expect(result).toMatchObject({ ok: true, replacing: false });
    expect(writes()).toEqual([]);
    expect(h.row).toEqual(before);
  });

  it("T-M3: while a replacement is transcoding (R·P) it refuses — before Mux is asked for anything", async () => {
    h.row = RP("upload-0", "b0");

    const result = await createMuxUpload(E);

    expect(result).toEqual({ ok: false, code: "replacement_in_progress" });
    expect(h.create).not.toHaveBeenCalled();
    expect(h.row).toEqual(RP("upload-0", "b0"));
  });

  it("T-M4: a failed write answers start_failed and hands out no URL", async () => {
    h.row = R();
    h.failWhen = /^update/;

    const result = await createMuxUpload(E);

    expect(result).toEqual({ ok: false, code: "start_failed" });
    expect(h.row).toEqual(R());
    expect(error).toHaveBeenCalledWith(
      "createMuxUpload: replacement not recorded",
      expect.objectContaining({ episodeId: E }),
    );
  });

  it("T-M4: a failed read answers start_failed too — no Mux call", async () => {
    h.failWhen = /^select/;
    expect(await createMuxUpload(E)).toEqual({ ok: false, code: "start_failed" });
    expect(h.create).not.toHaveBeenCalled();
  });

  it("T-M12: another tab's replacement reaching R·P mid-create still refuses — the write is conditional", async () => {
    // Read R·U; while Mux mints the URL a reconcile (or the webhook) records
    // the asset of the pending upload: R·P.
    h.row = RU("upload-0");
    h.create.mockImplementation(async () => {
      h.row = RP("upload-0", "b0");
      return { id: "upload-1", url: "https://storage.example/session" };
    });

    const result = await createMuxUpload(E);

    expect(result).toEqual({ ok: false, code: "replacement_in_progress" });
    expect(h.row).toEqual(RP("upload-0", "b0"));
  });

  it("a row that stopped being playable between the read and the write falls back to the legacy path", async () => {
    h.row = R();
    h.create.mockImplementation(async () => {
      h.row = Er("a0");
      return { id: "upload-1", url: "https://storage.example/session" };
    });
    expect(await createMuxUpload(E)).toMatchObject({ ok: true, replacing: false });
    expect(h.row).toEqual(Er("a0"));
  });
});

// ─── markEpisodeReprocessing ────────────────────────────────────────────

describe("markEpisodeReprocessing — a replacement", () => {
  it("records the asset Mux made out of the pending upload: R·U → R·P, the live video untouched", async () => {
    h.row = RU("upload-1");
    h.uploadGet.mockResolvedValue(upload("upload-1", { asset_id: "b1" }));
    h.assetGet.mockResolvedValue(preparingAsset("b1"));

    const result = await markEpisodeReprocessing(E, "upload-1", true);

    expect(result).toEqual({ ok: true, replacing: true });
    expect(h.row).toEqual(RP("upload-1", "b1"));
    // Bounded: the client's defaults would hold the widget for minutes.
    expect(h.uploadGet).toHaveBeenCalledWith("upload-1", { timeout: 5_000, maxRetries: 0 });
  });

  it("T-M5: a short clip already ready is switched to here — in one write, no release stamp", async () => {
    h.row = RU("upload-1");
    h.uploadGet.mockResolvedValue(upload("upload-1", { asset_id: "b1" }));
    h.assetGet.mockResolvedValue(readyAsset("b1"));

    const result = await markEpisodeReprocessing(E, "upload-1", true);

    expect(result).toEqual({ ok: true, replacing: true });
    expect(h.row).toEqual(
      R({
        mux_asset_id: "b1",
        mux_playback_id: "pb-b1",
        duration_seconds: 601,
        mux_resolution_tier: "2160p",
      }),
    );
    expect(h.row!.released_at).toBeNull();
  });

  it("an asset that already errored fails the replacement (R·F) — the old video stays live", async () => {
    h.row = RU("upload-1");
    h.uploadGet.mockResolvedValue(upload("upload-1", { asset_id: "b1" }));
    h.assetGet.mockResolvedValue(erroredAsset("b1"));

    await markEpisodeReprocessing(E, "upload-1", true);

    expect(h.row).toEqual(RF("b1"));
  });

  it("Mux not having made the asset yet changes nothing — the webhook will", async () => {
    h.row = RU("upload-1");
    const result = await markEpisodeReprocessing(E, "upload-1", true);
    expect(result).toEqual({ ok: true, replacing: true });
    expect(writes()).toEqual([]);
    expect(h.assetGet).not.toHaveBeenCalled();
  });

  it("T-M6: a replacement that errored before the mark (R·F) — no write", async () => {
    h.row = RF("b1");
    h.uploadGet.mockResolvedValue(upload("upload-1", { asset_id: "b1" }));

    const result = await markEpisodeReprocessing(E, "upload-1", true);

    expect(result).toEqual({ ok: true, replacing: true });
    expect(writes()).toEqual([]);
    expect(h.row).toEqual(RF("b1"));
  });

  it("a replacement promoted before the mark — no write, and it is not called a replacement in flight", async () => {
    h.row = R({ mux_asset_id: "b1", mux_playback_id: "pb-b1" });
    h.uploadGet.mockResolvedValue(upload("upload-1", { asset_id: "b1" }));

    const result = await markEpisodeReprocessing(E, "upload-1", true);

    expect(result).toEqual({ ok: true, replacing: false });
    expect(writes()).toEqual([]);
  });

  it("a newer upload holds the slot: this one is superseded — no write", async () => {
    h.row = RU("upload-2");
    const result = await markEpisodeReprocessing(E, "upload-1", true);
    expect(result).toEqual({ ok: true, replacing: true, superseded: true });
    expect(writes()).toEqual([]);
    expect(h.uploadGet).not.toHaveBeenCalled();
  });

  it("a slot cleared meanwhile (discarded, given up on) — superseded, and nothing is adopted back", async () => {
    h.row = R();
    const result = await markEpisodeReprocessing(E, "upload-1", true);
    expect(result).toEqual({ ok: true, replacing: true, superseded: true });
    expect(h.row).toEqual(R());
  });

  it("does not trust an upload that was minted for another episode", async () => {
    h.row = RU("upload-1");
    h.uploadGet.mockResolvedValue(
      upload("upload-1", { asset_id: "b-foreign", new_asset_settings: { passthrough: "ep-other" } }),
    );
    await markEpisodeReprocessing(E, "upload-1", true);
    expect(h.row).toEqual(RU("upload-1"));
  });
});

describe("markEpisodeReprocessing — adoption (the row became playable during the upload)", () => {
  it("T-M7: adopts the upload only when this tab started none — the write comes before the asset is asked about", async () => {
    h.row = R();
    h.uploadGet
      .mockResolvedValueOnce(upload("upload-1", { status: "waiting" }))
      .mockResolvedValueOnce(upload("upload-1", { asset_id: "b1" }));
    h.assetGet.mockResolvedValue(preparingAsset("b1"));

    const result = await markEpisodeReprocessing(E, "upload-1", false);

    // The live video it now replaces rides along: the widget began on a row
    // with no video and must not read a0 as the new version.
    expect(result).toEqual({ ok: true, replacing: true, liveAssetId: "a0", liveDurationSeconds: 600 });
    expect(h.row).toEqual(RP("upload-1", "b1"));
    const adopt = h.order.indexOf("db:update");
    expect(h.order.lastIndexOf("mux:uploads.retrieve")).toBeGreaterThan(adopt);
  });

  it("T-M7b: a T row readied during the upload, Mux not knowing the asset yet — adoption still runs (the null guard)", async () => {
    // Uploaded over T(a1); a1's ready arrived meanwhile → R(a1). The lookup
    // answers nothing: `b !== null` is what keeps that from reading as
    // "already settled".
    h.row = R({ mux_asset_id: "a1", mux_playback_id: "pb-a1" });

    const result = await markEpisodeReprocessing(E, "upload-1", false);

    expect(result).toEqual({ ok: true, replacing: true, liveAssetId: "a1", liveDurationSeconds: 600 });
    expect(h.row).toMatchObject({
      status: "ready",
      mux_asset_id: "a1",
      mux_pending_upload_id: "upload-1",
      mux_pending_asset_id: null,
    });
  });

  it("T-M7c: an adopted upload already ready is promoted at once — the answer still names the video it replaced", async () => {
    h.row = R();
    h.uploadGet
      .mockResolvedValueOnce(upload("upload-1", { status: "waiting" }))
      .mockResolvedValueOnce(upload("upload-1", { asset_id: "b1" }));
    h.assetGet.mockResolvedValue(readyAsset("b1"));

    const result = await markEpisodeReprocessing(E, "upload-1", false);

    expect(result).toEqual({ ok: true, replacing: true, liveAssetId: "a0", liveDurationSeconds: 600 });
    expect(h.row).toMatchObject({ status: "ready", mux_asset_id: "b1", mux_pending_upload_id: null });
  });
  it("a legacy-started upload that finds R·F is superseded — the failed replacement is not turned into R·U", async () => {
    h.row = RF("b_failed");

    const result = await markEpisodeReprocessing(E, "upload-1", false);

    expect(result).toEqual({ ok: true, replacing: true, superseded: true });
    expect(h.row).toEqual(RF("b_failed"));
  });
});

describe("markEpisodeReprocessing — the legacy path (nothing playable)", () => {
  it("stores the NEW asset's id with the processing status — never the upload id", async () => {
    h.row = N();
    h.uploadGet.mockResolvedValue(upload("upload-1", { asset_id: "b1" }));
    h.assetGet.mockResolvedValue(preparingAsset("b1"));

    const result = await markEpisodeReprocessing(E, "upload-1");

    expect(result).toEqual({ ok: true, replacing: false });
    expect(h.row).toMatchObject({ status: "processing", mux_asset_id: "b1", mux_playback_id: null });
    expect(JSON.stringify(h.row)).not.toContain("upload-1");
  });

  it("falls back to the plain processing write when Mux does not know the asset yet", async () => {
    h.row = Er("a-old");
    const result = await markEpisodeReprocessing(E, "upload-1");
    expect(result).toEqual({ ok: true, replacing: false });
    expect(h.row).toMatchObject({ status: "processing", mux_asset_id: null });
  });

  it("a Mux hiccup on the lookup marks the row and says the result is unconfirmed", async () => {
    h.row = N();
    h.uploadGet.mockRejectedValue(muxApiError(503, "upstream said upload-1 is busy"));

    const result = await markEpisodeReprocessing(E, "upload-1");

    expect(result).toEqual({ ok: true, replacing: false, unconfirmed: true });
    expect(h.row).toMatchObject({ status: "processing", mux_asset_id: null });
    expect(error).toHaveBeenCalledWith("markEpisodeReprocessing: upload lookup failed", {
      episodeId: E,
      error: "BadRequestError",
      status: 503,
    });
    expect(JSON.stringify(error.mock.calls)).not.toContain("is busy");
  });

  it("an errored lookup of the asset the errored row already names writes nothing", async () => {
    h.row = Er("b1");
    const before = { ...h.row };
    h.uploadGet.mockResolvedValue(upload("upload-1", { asset_id: "b1" }));
    h.assetGet.mockResolvedValue(erroredAsset("b1"));

    const result = await markEpisodeReprocessing(E, "upload-1");

    expect(result).toEqual({ ok: true, replacing: false });
    expect(h.row).toEqual(Er("b1"));
    // The one UPDATE it issues (markLegacyErrored) matches no row.
    expect(writes()).toHaveLength(1);
    const [{ sql, params }] = writes();
    expect(evalWhere(sql.replace(/^.* where /, "").replace(/ returning .*$/, ""), params, before, true)).toBe(false);
  });

  it("an asset GET that fails keeps the asset id and says unconfirmed", async () => {
    h.row = N();
    h.uploadGet.mockResolvedValue(upload("upload-1", { asset_id: "b1" }));
    h.assetGet.mockRejectedValue(muxApiError(500, "boom"));
    expect(await markEpisodeReprocessing(E, "upload-1")).toEqual({
      ok: true,
      replacing: false,
      unconfirmed: true,
    });
    expect(h.row).toMatchObject({ status: "processing", mux_asset_id: "b1" });
  });

  it("T-M8: a legacy write never lands on a row that became playable — the upload is adopted instead", async () => {
    h.row = T("a1");
    // While the browser finished, a1's ready arrived: R(a1).
    h.uploadGet.mockImplementationOnce(async () => {
      h.row = R({ mux_asset_id: "a1", mux_playback_id: "pb-a1" });
      return upload("upload-1", { status: "waiting" });
    });

    const result = await markEpisodeReprocessing(E, "upload-1", false);

    expect(result).toEqual({ ok: true, replacing: true, liveAssetId: "a1", liveDurationSeconds: 600 });
    expect(h.row).toMatchObject({
      status: "ready",
      mux_asset_id: "a1",
      mux_playback_id: "pb-a1",
      mux_pending_upload_id: "upload-1",
    });
    // The refused legacy write is in the log of statements — it matched nothing.
    expect(writes()[0].sql).toContain("not (");
  });

  it("T-M8: a fast ready of THIS upload's asset is not undone", async () => {
    // A short clip's ready landed before the mark: R(b1).
    h.row = R({ mux_asset_id: "b1", mux_playback_id: "pb-b1" });
    h.uploadGet.mockResolvedValue(upload("upload-1", { asset_id: "b1" }));
    const result = await markEpisodeReprocessing(E, "upload-1", false);
    expect(result).toEqual({ ok: true, replacing: false });
    expect(writes()).toEqual([]);
  });

  it("T-M9: an errored row whose new clip is already ready — the mark makes it playable, and stamps a first release", async () => {
    // The webhook refused that ready: the row still named a-old.
    h.row = Er("a-old");
    h.uploadGet.mockResolvedValue(upload("upload-1", { asset_id: "c1" }));
    h.assetGet.mockResolvedValue(readyAsset("c1"));

    const result = await markEpisodeReprocessing(E, "upload-1");

    expect(result).toEqual({ ok: true, replacing: false });
    expect(h.row).toMatchObject({
      status: "ready",
      mux_asset_id: "c1",
      mux_playback_id: "pb-c1",
      mux_playback_policy: "signed",
      duration_seconds: 601,
      mux_resolution_tier: "2160p",
    });
    expect(h.row!.released_at).not.toBeNull();
  });

  it("T-M9c: a release stamp that fails rolls the mark's ready write back, so the retry still stamps", async () => {
    h.row = Er("a-old");
    h.uploadGet.mockResolvedValue(upload("upload-1", { asset_id: "c1" }));
    h.assetGet.mockResolvedValue(readyAsset("c1"));

    h.failWhen = /"released_at" = \$1/;
    expect(await markEpisodeReprocessing(E, "upload-1")).toMatchObject({ ok: false });
    expect(h.row).toEqual(Er("a-old"));

    h.failWhen = null;
    expect(await markEpisodeReprocessing(E, "upload-1")).toEqual({ ok: true, replacing: false });
    expect(h.row).toMatchObject({ status: "ready", mux_asset_id: "c1" });
    expect(h.row!.released_at).not.toBeNull();
  });

  it("T-M9b: an errored row whose new clip errored too — E(c1)", async () => {
    h.row = Er("a-old");
    h.uploadGet.mockResolvedValue(upload("upload-1", { asset_id: "c1" }));
    h.assetGet.mockResolvedValue(erroredAsset("c1"));

    await markEpisodeReprocessing(E, "upload-1");

    expect(h.row).toEqual(Er("c1"));
  });
});

describe("markEpisodeReprocessing — answers", () => {
  it("T-M13: re-renders the page on every ok answer", async () => {
    for (const row of [N(), RU("upload-1"), RU("upload-2"), R()]) {
      h.row = row;
      h.refresh.mockReset();
      const result = await markEpisodeReprocessing(E, "upload-1", true);
      expect(result.ok).toBe(true);
      expect(h.refresh).toHaveBeenCalledTimes(1);
    }
  });

  it("answers ok:false when a write fails — and does not claim a refresh", async () => {
    h.row = N();
    h.failWhen = /^update/;

    const result = await markEpisodeReprocessing(E, "upload-1");

    expect(result).toEqual({ ok: false });
    expect(h.refresh).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(
      "markEpisodeReprocessing failed",
      expect.objectContaining({ episodeId: E }),
    );
  });

  it("answers ok:false for a forged id or a missing row — never a throw", async () => {
    expect(await markEpisodeReprocessing("nope", "upload-1")).toEqual({ ok: false });
    expect(await markEpisodeReprocessing(E, "")).toEqual({ ok: false });
    h.row = null;
    expect(await markEpisodeReprocessing(E, "upload-1")).toEqual({ ok: false });
  });
});

// ─── discardPendingVersion ──────────────────────────────────────────────

describe("discardPendingVersion", () => {
  it("drops the pending replacement the admin was shown — the live video untouched, nothing deleted at Mux", async () => {
    h.row = RP("upload-1", "b1");

    const result = await discardPendingVersion(E, "b1");

    expect(result).toEqual({ ok: true, outcome: "discarded" });
    expect(h.row).toEqual(R());
    expect(log).toHaveBeenCalledWith("mux: replacement discarded", { episodeId: E, assetId: "b1" });
    expect(h.refresh).toHaveBeenCalledTimes(1);
  });

  it("dismisses a failed replacement (R·F) the same way", async () => {
    h.row = RF("b1");
    expect(await discardPendingVersion(E, "b1")).toEqual({ ok: true, outcome: "discarded" });
    expect(h.row).toEqual(R());
  });

  it("T-M10: a stale page cannot discard a newer replacement", async () => {
    h.row = RP("upload-2", "b2");

    const result = await discardPendingVersion(E, "b1");

    expect(result).toEqual({ ok: false, code: "stale" });
    expect(h.row).toEqual(RP("upload-2", "b2"));
    expect(h.refresh).toHaveBeenCalledTimes(1);
  });

  it("T-M10: racing a promotion — the replacement went live first, and that is the answer", async () => {
    h.row = R({ mux_asset_id: "b1", mux_playback_id: "pb-b1" });
    expect(await discardPendingVersion(E, "b1")).toEqual({ ok: true, outcome: "promoted" });
    expect(h.row).toMatchObject({ mux_asset_id: "b1", mux_playback_id: "pb-b1" });
  });

  it("answers failed — never a throw — for a forged id, an empty asset id, or a failing database", async () => {
    expect(await discardPendingVersion("nope", "b1")).toEqual({ ok: false, code: "failed" });
    expect(await discardPendingVersion(E, "")).toEqual({ ok: false, code: "failed" });
    h.row = RP();
    h.failWhen = /^update/;
    expect(await discardPendingVersion(E, "b1")).toEqual({ ok: false, code: "failed" });
    expect(h.row).toEqual(RP());
  });
});

// ─── reconcilePendingVersion ────────────────────────────────────────────

describe("reconcilePendingVersion — «Проверить в Mux»", () => {
  it("T-M11: R·P whose asset is ready — switched", async () => {
    h.row = RP("upload-1", "b1");
    h.assetGet.mockResolvedValue(readyAsset("b1"));

    const result = await reconcilePendingVersion(E);

    expect(result).toEqual({ ok: true, outcome: "promoted" });
    expect(h.row).toMatchObject({ mux_asset_id: "b1", mux_playback_id: "pb-b1", mux_pending_upload_id: null, mux_pending_asset_id: null });
    expect(h.row!.released_at).toBeNull();
    expect(h.refresh).toHaveBeenCalledTimes(1);
  });

  it("T-M11: R·P whose asset errored — R·F", async () => {
    h.row = RP("upload-1", "b1");
    h.assetGet.mockResolvedValue(erroredAsset("b1"));
    expect(await reconcilePendingVersion(E)).toEqual({ ok: true, outcome: "failed" });
    expect(h.row).toEqual(RF("b1"));
  });

  it("T-M11: R·P still preparing — unchanged", async () => {
    h.row = RP("upload-1", "b1");
    h.assetGet.mockResolvedValue(preparingAsset("b1"));
    expect(await reconcilePendingVersion(E)).toEqual({ ok: true, outcome: "processing" });
    expect(h.row).toEqual(RP("upload-1", "b1"));
  });

  it("T-M11: R·U whose upload timed out (or was cancelled, or errored) — back to R", async () => {
    for (const status of ["timed_out", "cancelled", "errored"]) {
      h.row = RU("upload-1");
      h.uploadGet.mockResolvedValue(upload("upload-1", { status }));
      expect(await reconcilePendingVersion(E)).toEqual({ ok: true, outcome: "cleared" });
      expect(h.row).toEqual(R());
    }
  });

  it("T-M11: R·U still waiting for bytes — uploading, unchanged", async () => {
    h.row = RU("upload-1");
    expect(await reconcilePendingVersion(E)).toEqual({ ok: true, outcome: "uploading" });
    expect(h.row).toEqual(RU("upload-1"));
  });

  it("R·U whose upload already made an asset — recorded and settled", async () => {
    h.row = RU("upload-1");
    h.uploadGet.mockResolvedValue(upload("upload-1", { asset_id: "b1" }));
    h.assetGet.mockResolvedValue(preparingAsset("b1"));
    expect(await reconcilePendingVersion(E)).toEqual({ ok: true, outcome: "processing" });
    expect(h.row).toEqual(RP("upload-1", "b1"));
  });

  it("nothing pending — nothing to do", async () => {
    h.row = R();
    expect(await reconcilePendingVersion(E)).toEqual({ ok: true, outcome: "nothing" });
    h.row = N();
    expect(await reconcilePendingVersion(E)).toEqual({ ok: true, outcome: "nothing" });
    expect(h.uploadGet).not.toHaveBeenCalled();
  });

  it("Mux not answering is mux_unavailable — the row untouched", async () => {
    h.row = RU("upload-1");
    h.uploadGet.mockRejectedValue(muxApiError(503, "down"));
    expect(await reconcilePendingVersion(E)).toEqual({ ok: false, code: "mux_unavailable" });

    h.row = RP("upload-1", "b1");
    h.assetGet.mockRejectedValue(muxApiError(503, "down"));
    expect(await reconcilePendingVersion(E)).toEqual({ ok: false, code: "mux_unavailable" });
    expect(h.row).toEqual(RP("upload-1", "b1"));
  });

  it("answers failed — never a throw — for a forged id, a missing row or a failing database", async () => {
    expect(await reconcilePendingVersion("nope")).toEqual({ ok: false, code: "failed" });
    h.row = null;
    expect(await reconcilePendingVersion(E)).toEqual({ ok: false, code: "failed" });
    h.row = RP();
    h.failWhen = /^select/;
    expect(await reconcilePendingVersion(E)).toEqual({ ok: false, code: "failed" });
  });
});
