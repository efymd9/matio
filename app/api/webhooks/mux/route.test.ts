import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The Mux asset webhook, end to end: the real route, the real
// lib/episode-asset.ts and the real Drizzle builders, over a fake postgres
// client whose tiny SQL evaluator (lib/test-support/fake-episode-db.ts)
// runs each emitted statement against ONE in-memory episodes row. So every assertion below is about the row a
// sequence of deliveries leaves behind — what the SQL really does — and
// not about which builder was called (episode-asset.test.ts pins the SQL
// text and runs the same timelines through the pure models).
//
// The subject (#542): replacing the video of a PLAYABLE episode never takes
// it off the site — the old asset plays until the new one is ready, then
// the row switches in one write; nothing that is not the pending
// replacement can touch a playable row; and the release stamp follows a
// FIRST video only (#143 rules unchanged).

const h = vi.hoisted(() => ({
  row: null as Record<string, string | number | null> | null,
  /** What the stamp's season subquery answers: the show is published (and
   *  not deleted). The branch rule is the row's own column. */
  published: true,
  statements: [] as Array<{ sql: string; params: unknown[] }>,
  /** Hold every SELECT until this many have been issued — parallel delivery:
   *  each handler reads the row before either writes. */
  selectBarrier: 0,
  heldSelects: [] as Array<() => void>,
  retrieve: null as unknown as (...args: unknown[]) => Promise<unknown>,
  /** A statement whose SQL matches fails the way the driver does. */
  failWhen: null as RegExp | null,
}));
vi.mock("server-only", () => ({}));
const sentry = vi.hoisted(() => ({ captureMessage: vi.fn() }));
vi.mock("@sentry/nextjs", () => ({ captureMessage: sentry.captureMessage }));
vi.mock("@/lib/mux", () => ({
  getMux: () => ({
    // The body IS the event here: the signature check is Mux's, not ours.
    webhooks: { unwrap: async (body: string) => JSON.parse(body) },
    video: { assets: { retrieve: (...args: unknown[]) => h.retrieve(...args) } },
  }),
}));
vi.mock("@/db", async () => {
  const { drizzle } = await import("drizzle-orm/postgres-js");
  const schema = await import("@/db/schema");
  const { fakePostgresClient } = await import("@/lib/test-support/fake-episode-db");
  return { db: drizzle(fakePostgresClient(h) as never, { schema }) };
});

import type { Row } from "@/lib/test-support/fake-episode-db";
import { POST } from "./route";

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
/** Playable on its first asset a0. released_at NULL — the back catalogue
 *  has NULL by design, so any stray stamp shows. */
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
const RU = (u = "u1") => R({ mux_pending_upload_id: u });
const RP = (u = "u1", b = "b1") => R({ mux_pending_upload_id: u, mux_pending_asset_id: b });
const RF = (b = "b1") => R({ mux_pending_asset_id: b });
/** What R looks like once b replaced a0. */
const promotedTo = (b: string) =>
  R({
    mux_asset_id: b,
    mux_playback_id: `pb-${b}`,
    duration_seconds: 601,
    mux_resolution_tier: "2160p",
  });

type AssetData = {
  id: string;
  passthrough?: string;
  upload_id?: string;
  playback_ids?: Array<{ id: string; policy: string }>;
  duration?: number;
  resolution_tier?: string;
  status?: string;
};
const ev = (type: "created" | "ready" | "errored", data: AssetData) => ({
  type: `video.asset.${type}`,
  data: { passthrough: E, ...data },
});
const created = (b: string, upload?: string) =>
  ev("created", { id: b, upload_id: upload, status: "preparing" });
const ready = (b: string, upload?: string, more: Partial<AssetData> = {}) =>
  ev("ready", {
    id: b,
    upload_id: upload,
    playback_ids: [{ id: `pb-${b}`, policy: "signed" }],
    duration: 601.4,
    resolution_tier: "2160p",
    status: "ready",
    ...more,
  });
const errored = (b: string, upload?: string) => ev("errored", { id: b, upload_id: upload, status: "errored" });

function deliver(event: unknown) {
  return POST(
    new Request("https://matio.test/api/webhooks/mux", {
      method: "POST",
      body: JSON.stringify(event),
    }) as unknown as Parameters<typeof POST>[0],
  );
}
const writes = () => h.statements.filter((s) => s.sql.startsWith("update"));
const stamps = () => writes().filter((s) => s.sql.includes('"released_at" = $1'));
/** A lookup answer from the asset's own GET. */
const assetGet = (id: string, upload: string, passthrough = E) => ({ id, upload_id: upload, passthrough, status: "preparing" });

let warn: ReturnType<typeof vi.spyOn>;
let log: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.stubEnv("MUX_WEBHOOK_SIGNING_SECRET", "whsec-dummy");
  h.row = episode();
  h.published = true;
  h.statements = [];
  h.selectBarrier = 0;
  h.heldSelects = [];
  h.failWhen = null;
  h.retrieve = vi.fn(async () => {
    throw new Error("unexpected asset GET");
  });
  sentry.captureMessage.mockReset();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  log = vi.spyOn(console, "log").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  warn.mockRestore();
  log.mockRestore();
  error.mockRestore();
});

// ─── A first video (the pre-#542 semantics, now atomic) ─────────────────

describe("POST /api/webhooks/mux — video.asset.ready on an episode without a video", () => {
  it("T-W11: attaches the asset and stamps released_at on a published show's listed episode", async () => {
    const res = await deliver(ready("asset-1", undefined, { duration: 612.4, resolution_tier: undefined }));
    expect(res.status).toBe(200);
    expect(h.row).toMatchObject({
      mux_asset_id: "asset-1",
      mux_playback_id: "pb-asset-1",
      mux_playback_policy: "signed",
      duration_seconds: 612,
      mux_resolution_tier: null,
      status: "ready",
    });
    expect(h.row!.released_at).toEqual(expect.any(String));
    expect(new Date(h.row!.released_at as string).getTime()).not.toBeNaN();
  });

  it("records the quality Mux reports", async () => {
    await deliver(ready("asset-1"));
    expect(h.row!.mux_resolution_tier).toBe("2160p");
  });

  it("never stamps a branch (#143) or an episode of a draft show", async () => {
    h.row = episode({ branch_of_episode_id: "9d1c0b3a-0000-4000-8000-000000000001" });
    await deliver(ready("asset-1"));
    expect(h.row.status).toBe("ready");
    expect(h.row.released_at).toBeNull();

    h.row = episode();
    h.published = false;
    await deliver(ready("asset-1"));
    expect(h.row.status).toBe("ready");
    expect(h.row.released_at).toBeNull();
  });

  it("keeps an existing release date — the stamp is write-if-null", async () => {
    h.row = episode({ released_at: "2026-01-01T00:00:00.000Z" });
    await deliver(ready("asset-1"));
    expect(h.row.released_at).toBe("2026-01-01T00:00:00.000Z");
  });

  it("finishes a transcode the row already names (T → R), with the stamp", async () => {
    h.row = episode({ mux_asset_id: "asset-1" });
    await deliver(ready("asset-1"));
    expect(h.row).toMatchObject({ status: "ready", mux_playback_id: "pb-asset-1" });
    expect(stamps()).toHaveLength(1);
  });

  it("a stamp that fails rolls the ready write back, so Mux's retry still stamps the release", async () => {
    h.failWhen = /"released_at" = \$1/;
    await expect(deliver(ready("asset-1"))).rejects.toThrow(/released_at/);
    expect(h.row).toEqual(episode());

    h.failWhen = null;
    const res = await deliver(ready("asset-1"));
    expect(res.status).toBe(200);
    expect(h.row).toMatchObject({ status: "ready", mux_asset_id: "asset-1" });
    expect(h.row!.released_at).toEqual(expect.any(String));
  });

  it("writes nothing for a ready asset without a playback id — a 'ready' row nobody can play", async () => {
    await deliver(ready("asset-1", undefined, { playback_ids: [] }));
    expect(writes()).toEqual([]);
    expect(h.row).toEqual(episode());
  });

  it("writes nothing for a passthrough that matches no episode", async () => {
    h.row = null;
    const res = await deliver(ready("asset-1"));
    expect(res.status).toBe(200);
    expect(writes()).toEqual([]);
  });

  it("T-W14: a late ready of an earlier upload is refused on a row transcoding another asset — and nothing is stamped", async () => {
    h.row = episode({ mux_asset_id: "a2" });
    const res = await deliver(ready("a1"));
    expect(res.status).toBe(200);
    expect(h.row).toEqual(episode({ mux_asset_id: "a2" }));
    expect(stamps()).toEqual([]);
    expect(warn).toHaveBeenCalledWith("video.asset.ready would re-point episode to a different asset", {
      assetId: "a1",
      passthrough: E,
      existingMuxAssetId: "a2",
    });
  });
});

// `video.asset.created` (#512): Mux has made an asset out of a finished
// upload and started transcoding. The row remembers WHICH asset, so
// (processing, asset) can mean "transcoding" — `status` alone cannot, it
// defaults to processing on a row that never had a video.
describe("POST /api/webhooks/mux — video.asset.created on an episode without a video", () => {
  it("records the asset on an episode that is waiting for one — and nothing else", async () => {
    const res = await deliver(created("asset-new"));
    expect(res.status).toBe(200);
    expect(h.row).toEqual(episode({ mux_asset_id: "asset-new" }));
  });

  it("is conditional in the UPDATE itself: an empty asset id on a row still processing", async () => {
    // One statement, so it cannot race `ready` (or the admin panel) into a
    // wrong state: a row that has moved on simply does not match.
    await deliver(created("asset-new"));
    expect(writes()).toHaveLength(1);
    expect(writes()[0].sql).toContain('"episodes"."mux_asset_id" is null and "episodes"."status" = $');

    h.row = episode({ status: "errored" });
    await deliver(created("asset-new"));
    expect(h.row).toEqual(episode({ status: "errored" }));
  });

  it("does not touch an episode still attached to its previous asset", async () => {
    h.row = episode({ mux_asset_id: "asset-old" });
    const res = await deliver(created("asset-new"));
    expect(res.status).toBe(200);
    expect(writes()).toEqual([]);
    expect(h.row).toEqual(episode({ mux_asset_id: "asset-old" }));
  });

  it("T-W8: ignores an asset that is not ours — the Mux account is shared", async () => {
    // Another project's uploads arrive with a passthrough that is not an
    // episode id.
    const res = await deliver({
      type: "video.asset.created",
      data: { id: "asset-foreign", passthrough: "course-lesson-12" },
    });
    expect(res.status).toBe(200);
    expect(h.statements).toEqual([]);
    expect(h.retrieve).not.toHaveBeenCalled();
  });
});

describe("POST /api/webhooks/mux — video.asset.errored on an episode without a video", () => {
  it("marks the episode errored and names the asset that failed", async () => {
    await deliver(errored("asset-1"));
    expect(h.row).toEqual(episode({ status: "errored", mux_asset_id: "asset-1" }));
  });

  it("refuses an asset other than the one the row is transcoding, with a warn by ids", async () => {
    h.row = episode({ mux_asset_id: "a2" });
    await deliver(errored("a1"));
    expect(h.row).toEqual(episode({ mux_asset_id: "a2" }));
    expect(warn).toHaveBeenCalledWith("video.asset.errored refused", {
      assetId: "a1",
      passthrough: E,
      existingMuxAssetId: "a2",
    });
  });
});

// ─── Replacing the video of a playable episode (#542) ───────────────────

describe("POST /api/webhooks/mux — replacing a live episode's video", () => {
  it("the whole run: created records the pending asset, ready switches the row in one write", async () => {
    h.row = RU("u1");
    await deliver(created("b1", "u1"));
    expect(h.row).toEqual(RP("u1", "b1"));

    await deliver(ready("b1", "u1"));
    expect(h.row).toEqual(promotedTo("b1"));
    expect(log).toHaveBeenCalledWith("mux: episode video replaced", {
      episodeId: E,
      assetId: "b1",
      supersededAssetId: "a0",
      durationDeltaSeconds: 1,
    });
    // A same-cut re-encode: no duration warning.
    expect(sentry.captureMessage).not.toHaveBeenCalled();
  });

  it("T-W3: created records PA and leaves the live video alone", async () => {
    h.row = RU("u1");
    await deliver(created("b1", "u1"));
    expect(h.row).toEqual(RP("u1", "b1"));
    expect(h.row.mux_asset_id).toBe("a0");
    expect(h.row.mux_playback_id).toBe("pb-a0");
    expect(h.retrieve).not.toHaveBeenCalled();
  });

  it("T-W4: a created without upload_id is bound through the asset's own GET", async () => {
    h.row = RU("u1");
    h.retrieve = vi.fn(async () => assetGet("b1", "u1"));
    await deliver(created("b1"));
    expect(h.retrieve).toHaveBeenCalledWith("b1", { timeout: 3000, maxRetries: 0 });
    expect(h.row).toEqual(RP("u1", "b1"));

    // Once PA is known, a ready without upload_id needs no GET.
    h.retrieve = vi.fn();
    await deliver(ready("b1"));
    expect(h.retrieve).not.toHaveBeenCalled();
    expect(h.row).toEqual(promotedTo("b1"));
  });

  it("T-W1: ready before created (a short clip) promotes; the late created is a no-op", async () => {
    h.row = RU("u1");
    await deliver(ready("b1", "u1"));
    expect(h.row).toEqual(promotedTo("b1"));
    const before = { ...h.row };
    h.statements = [];
    await deliver(created("b1", "u1"));
    expect(h.row).toEqual(before);
    expect(warn).not.toHaveBeenCalled();
  });

  it("created b1 ‖ ready b1 delivered in parallel — either commit order ends at R(b1), PA never dangles", async () => {
    for (const order of [
      [created("b1", "u1"), ready("b1", "u1")],
      [ready("b1", "u1"), created("b1", "u1")],
    ]) {
      h.row = RU("u1");
      h.statements = [];
      h.selectBarrier = 2; // both handlers read R·U before either writes
      const answers = await Promise.all(order.map(deliver));
      expect(answers.map((r) => r.status)).toEqual([200, 200]);
      expect(h.statements.slice(0, 2).map((s) => s.sql.slice(0, 6))).toEqual(["select", "select"]);
      expect(h.row).toEqual(promotedTo("b1"));
      expect(h.row.mux_pending_asset_id).toBeNull();
    }
  });

  it("T-W2 / T-W10: a redelivered ready changes nothing and stamps nothing", async () => {
    h.row = RP("u1", "b1");
    await deliver(ready("b1", "u1"));
    const after = { ...h.row };
    h.statements = [];
    const res = await deliver(ready("b1", "u1"));
    expect(res.status).toBe(200);
    expect(h.row).toEqual(after);
    expect(stamps()).toEqual([]);
    expect(h.row.released_at).toBeNull();
  });

  it("T-W9: a promotion never stamps released_at — a published show's back catalogue keeps NULL", async () => {
    h.row = RP("u1", "b1");
    await deliver(ready("b1", "u1"));
    expect(h.row.mux_asset_id).toBe("b1");
    expect(h.row.released_at).toBeNull();
    expect(stamps()).toEqual([]);
  });

  it("a cut that changed by more than 2s is promoted and reported to Sentry by ids and seconds", async () => {
    h.row = RP("u1", "b1");
    await deliver(ready("b1", "u1", { duration: 590 }));
    expect(h.row.duration_seconds).toBe(590);
    expect(sentry.captureMessage).toHaveBeenCalledWith("mux: replacement changed duration", {
      level: "warning",
      tags: { episodeId: E },
      extra: { assetId: "b1", durationDeltaSeconds: -10 },
    });
  });

  it("a ready replacement with a public playback id is failed, not promoted", async () => {
    h.row = RP("u1", "b1");
    await deliver(ready("b1", "u1", { playback_ids: [{ id: "pb-b1", policy: "public" }] }));
    expect(h.row).toEqual(RF("b1"));
  });

  it("T-W5: errored → R·F; the old video stays live", async () => {
    for (const start of [RP("u1", "b1"), RU("u1")]) {
      h.row = start;
      await deliver(errored("b1", "u1"));
      expect(h.row).toEqual(RF("b1"));
      expect(h.row.mux_playback_id).toBe("pb-a0");
    }
    // Redelivered: nothing changes.
    await deliver(errored("b1", "u1"));
    expect(h.row).toEqual(RF("b1"));
  });

  it("T-W6: errored without upload_id is bound through the asset GET; a failed GET is a 503 and the redelivery lands", async () => {
    h.row = RU("u1");
    h.retrieve = vi.fn(async () => {
      throw Object.assign(new Error("Service Unavailable"), { name: "InternalServerError", status: 503 });
    });
    const first = await deliver(errored("b1"));
    expect(first.status).toBe(503);
    expect(h.row).toEqual(RU("u1"));
    expect(writes()).toEqual([]);
    expect(error).toHaveBeenCalledWith("mux: asset lookup failed", {
      episodeId: E,
      assetId: "b1",
      error: "InternalServerError",
      status: 503,
    });

    h.retrieve = vi.fn(async () => assetGet("b1", "u1"));
    const retry = await deliver(errored("b1"));
    expect(retry.status).toBe(200);
    expect(h.row).toEqual(RF("b1"));
  });

  it("a ready without upload_id whose GET fails is a 503, and the redelivery promotes", async () => {
    h.row = RU("u1");
    h.retrieve = vi.fn(async () => {
      throw new Error("timeout");
    });
    expect((await deliver(ready("b1"))).status).toBe(503);
    expect(h.row).toEqual(RU("u1"));
    h.retrieve = vi.fn(async () => assetGet("b1", "u1"));
    expect((await deliver(ready("b1"))).status).toBe(200);
    expect(h.row).toEqual(promotedTo("b1"));
  });

  it("T-W7: the assets of a superseded upload are refused — the live video and the newer upload stay", async () => {
    h.row = RU("u2"); // u1 was started, then u2 replaced it
    await deliver(created("b1", "u1"));
    await deliver(ready("b1", "u1"));
    expect(h.row).toEqual(RU("u2"));

    // The same, with payloads that do not carry upload_id: the asset's GET
    // names u1, not u2.
    h.retrieve = vi.fn(async () => assetGet("b1", "u1"));
    await deliver(created("b1"));
    await deliver(ready("b1"));
    await deliver(errored("b1"));
    expect(h.row).toEqual(RU("u2"));
    expect(warn).toHaveBeenCalledWith("video.asset.ready would re-point episode to a different asset", {
      assetId: "b1",
      passthrough: E,
      existingMuxAssetId: "a0",
    });
  });

  it("an event matched to u1 is refused by the UPDATE when u2 took the slot before it ran", async () => {
    // The handler reads R·U(u1); while it asks Mux about the asset, the
    // admin starts u2 (W1 commits). The match (u1) is stale — only the
    // write's own WHERE keeps b1, the upload the admin replaced, off the site.
    for (const event of [created("b1"), ready("b1"), errored("b1")]) {
      h.row = RU("u1");
      h.retrieve = vi.fn(async () => {
        h.row = RU("u2");
        return assetGet("b1", "u1");
      });
      expect((await deliver(event)).status).toBe(200);
      expect(h.retrieve).toHaveBeenCalledTimes(1);
      expect(h.row).toEqual(RU("u2"));
    }
  });

  it("an asset whose GET names another episode is not the replacement", async () => {
    h.row = RU("u1");
    h.retrieve = vi.fn(async () => assetGet("b1", "u1", "0f0f0f0f-0000-4000-8000-000000000000"));
    await deliver(ready("b1"));
    expect(h.row).toEqual(RU("u1"));
  });

  it("T-W8: a ready for this episode from a foreign upload is refused on a playable row", async () => {
    h.row = R();
    await deliver(ready("c1", "u-foreign"));
    expect(h.row).toEqual(R());
    expect(writes().every((w) => !w.sql.includes('"released_at" = $1'))).toBe(true);
  });

  it("T-W12: a manual rollback to the old asset stays put when the new asset's ready is redelivered", async () => {
    // The operator pointed the row back at a0 (PU is NULL after promotion).
    h.row = R();
    await deliver(ready("b1", "u1"));
    await deliver(created("b1", "u1"));
    expect(h.row).toEqual(R());
  });

  it("T-W13: a late errored never hits a playable row — of the live asset, a foreign one, or a stale one", async () => {
    for (const assetId of ["a0", "c1"]) {
      h.row = R();
      await deliver(errored(assetId));
      expect(h.row).toEqual(R());
      await deliver(errored(assetId, "u-foreign"));
      expect(h.row).toEqual(R());
    }
  });

  it("an errored event naming the LIVE asset under the pending upload's id never makes it the pending asset", async () => {
    h.row = RU("u2");
    await deliver(errored("a0", "u2"));
    expect(h.row).toEqual(RU("u2"));
  });

  it("R·F: a late ready of the failed asset changes nothing", async () => {
    h.row = RF("b1");
    await deliver(ready("b1", "u1"));
    expect(h.row).toEqual(RF("b1"));
  });
});

describe("POST /api/webhooks/mux — everything else", () => {
  it("answers 200 to an event type it does not handle, without a query", async () => {
    const res = await deliver({ type: "video.upload.asset_created", data: { id: "u1" } });
    expect(res.status).toBe(200);
    expect(h.statements).toEqual([]);
  });

  it("answers 500 without a signing secret", async () => {
    vi.stubEnv("MUX_WEBHOOK_SIGNING_SECRET", "");
    const res = await deliver(ready("asset-1"));
    expect(res.status).toBe(500);
    expect(h.statements).toEqual([]);
  });
});
