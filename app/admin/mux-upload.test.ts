import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// The two actions around a direct upload. What this asserts is the CONTRACT:
// what we hand to Mux when minting an upload URL (its lifetime, and that a
// leaked URL cannot be driven from someone else's page), what the widget
// gets back when Mux refuses — a code, never a throw — and what the row is
// set to once the browser → Mux upload has finished.
const h = vi.hoisted(() => ({
  create: vi.fn(),
  retrieve: vi.fn(),
  refresh: vi.fn(),
  episode: { id: "ep-1" } as { id: string } | undefined,
  writes: [] as Array<{ values: unknown; where: unknown }>,
  updateFails: null as unknown,
}));

vi.mock("@/lib/mux", () => ({
  getMux: () => ({
    video: { uploads: { create: h.create, retrieve: h.retrieve } },
  }),
}));
vi.mock("@/lib/admin", () => ({ requireAdmin: async () => ({ id: "admin-1" }) }));
vi.mock("next/cache", () => ({
  refresh: h.refresh,
  revalidatePath: () => undefined,
  revalidateTag: () => undefined,
  unstable_cache: (fn: unknown) => fn,
}));
vi.mock("@/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({ limit: async () => (h.episode ? [h.episode] : []) }),
      }),
    }),
    update: () => ({
      set: (values: unknown) => ({
        where: async (where: unknown) => {
          if (h.updateFails) throw h.updateFails;
          h.writes.push({ values, where });
        },
      }),
    }),
  },
}));
vi.mock("drizzle-orm", async (importOriginal) => ({
  // The schema modules build their column defaults with the real `sql`.
  ...(await importOriginal<typeof import("drizzle-orm")>()),
  and: (...clauses: unknown[]) => ({ and: clauses }),
  eq: (column: unknown, value: unknown) => ({ eq: [column, value] }),
  isNull: (column: unknown) => ({ isNull: column }),
  ne: (column: unknown, value: unknown) => ({ ne: [column, value] }),
  or: (...clauses: unknown[]) => ({ or: clauses }),
}));

import { episodes } from "@/db/schema";
import { createMuxUpload, markEpisodeReprocessing } from "./actions";

// Mux's own API error: a status, and a message that quotes the request.
function muxApiError(status: number, message: string) {
  return Object.assign(new Error(message), { name: "BadRequestError", status });
}

beforeEach(() => {
  h.episode = { id: "ep-1" };
  h.writes = [];
  h.updateFails = null;
  h.refresh.mockReset();
  h.create.mockReset().mockResolvedValue({
    id: "upload-1",
    url: "https://storage.example/session",
  });
  h.retrieve.mockReset().mockResolvedValue({
    id: "upload-1",
    status: "asset_created",
    asset_id: "asset-new",
    new_asset_settings: { passthrough: "ep-1" },
  });
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://matio.tv");
});

describe("createMuxUpload", () => {
  it("gives the upload URL a full day to live, not Mux's default hour", async () => {
    // An hour does not cover a multi-gigabyte master on a slow uplink — the
    // Mux account is full of our own `timed_out` uploads from that default
    // (issue #130).
    await createMuxUpload("ep-1");

    const args = h.create.mock.calls[0][0];
    expect(args.timeout).toBe(86_400);
  });

  it("scopes the URL to our own origin so a leaked link is useless elsewhere", async () => {
    await createMuxUpload("ep-1");
    expect(h.create.mock.calls[0][0].cors_origin).toBe("https://matio.tv");
  });

  it("asks Mux for a signed asset tied to the episode", async () => {
    // Signed playback is what makes /api/playback-token the only way in;
    // passthrough is how the webhook finds the episode again.
    await createMuxUpload("ep-1");
    const settings = h.create.mock.calls[0][0].new_asset_settings;
    expect(settings.playback_policies).toEqual(["signed"]);
    expect(settings.passthrough).toBe("ep-1");
  });

  it("lets a 4K master be stored at 2160p — a ceiling, so a 1080p file stays 1080p", async () => {
    // Without the setting Mux stores every asset at 1080p at most, and the
    // Premium tier's "up to 4K" could never be served (#537).
    await createMuxUpload("ep-1");
    const settings = h.create.mock.calls[0][0].new_asset_settings;
    expect(settings.max_resolution_tier).toBe("2160p");
    // The encoding tier is left to the environment default.
    expect(settings).not.toHaveProperty("video_quality");
  });

  it("returns the URL and id the widget needs", async () => {
    const result = await createMuxUpload("ep-1");
    expect(result).toEqual({
      ok: true,
      uploadUrl: "https://storage.example/session",
      uploadId: "upload-1",
    });
  });

  it("never mints an upload for an episode that does not exist", async () => {
    h.episode = undefined;
    await expect(createMuxUpload("ghost")).rejects.toThrow("Episode not found");
    expect(h.create).not.toHaveBeenCalled();
  });

  it("answers mux_unavailable when Mux refuses — a code, not a throw", async () => {
    // A thrown action's message is masked in production: the editor read
    // "Minified React error #441" where the widget's own copy was meant
    // (#512). The account-limit 400 from docs/gotchas.md is the real case.
    h.create.mockRejectedValue(
      muxApiError(400, "Free plan is limited to 10 assets for cors_origin https://matio.tv"),
    );
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await createMuxUpload("ep-1");

    expect(result).toEqual({ ok: false, code: "mux_unavailable" });
    // The log line: the episode id, the error's class and Mux's status —
    // never the message, which echoes what was sent.
    expect(logged).toHaveBeenCalledWith(
      "createMuxUpload: Mux refused the upload",
      { episodeId: "ep-1", error: "BadRequestError", status: 400 },
    );
    expect(JSON.stringify(logged.mock.calls)).not.toContain("Free plan");
    logged.mockRestore();
  });

  it("answers mux_unavailable when Mux returns an upload with no URL", async () => {
    h.create.mockResolvedValue({ id: "upload-1" });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await createMuxUpload("ep-1")).toEqual({
      ok: false,
      code: "mux_unavailable",
    });
    logged.mockRestore();
  });

  it("answers mux_unavailable for a failure that is not even an Error", async () => {
    h.create.mockRejectedValue("socket hang up");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await createMuxUpload("ep-1")).toEqual({
      ok: false,
      code: "mux_unavailable",
    });
    expect(logged).toHaveBeenCalledWith(
      "createMuxUpload: Mux refused the upload",
      { episodeId: "ep-1", error: "unknown", status: undefined },
    );
    logged.mockRestore();
  });
});

describe("markEpisodeReprocessing — the row once the upload has finished", () => {
  it("stores the NEW asset's id with the processing status, and detaches playback", async () => {
    // (processing, asset) is what tells "transcoding" from "never had a
    // video": the status column DEFAULTS to processing (#512).
    const result = await markEpisodeReprocessing("ep-1", "upload-1");

    expect(result).toEqual({ ok: true });
    // Bounded: the client's defaults (60s, 2 retries) would hold the
    // widget at 100% for ~3 minutes before the fallback write.
    expect(h.retrieve).toHaveBeenCalledWith("upload-1", {
      timeout: 5_000,
      maxRetries: 0,
    });
    expect(h.writes).toHaveLength(1);
    expect(h.writes[0].values).toEqual({
      status: "processing",
      muxAssetId: "asset-new",
      muxPlaybackId: null,
      muxPlaybackPolicy: null,
      durationSeconds: null,
    });
  });

  it("never puts the UPLOAD id into the asset column", async () => {
    // The webhook refuses a `ready` event whose asset differs from the one
    // on the row — an upload id there would leave the episode processing
    // for ever.
    h.retrieve.mockResolvedValue({
      id: "upload-1",
      status: "waiting",
      new_asset_settings: { passthrough: "ep-1" },
    });

    await markEpisodeReprocessing("ep-1", "upload-1");

    expect(h.writes[0].values).toMatchObject({ muxAssetId: null });
    expect(JSON.stringify(h.writes[0].values)).not.toContain("upload-1");
  });

  it("leaves a row alone that already carries this asset — a fast `ready` must not be undone", async () => {
    // A short clip's video.asset.ready can land BEFORE this action. The row
    // is then (ready, asset-new); writing it back to processing would be a
    // state no later event ends. The UPDATE only matches a row whose asset
    // IS DISTINCT FROM the new one.
    await markEpisodeReprocessing("ep-1", "upload-1");

    expect(h.writes[0].where).toEqual({
      and: [
        { eq: [episodes.id, "ep-1"] },
        {
          or: [
            { isNull: episodes.muxAssetId },
            { ne: [episodes.muxAssetId, "asset-new"] },
          ],
        },
      ],
    });
  });

  it("falls back to the plain write when Mux does not know the asset yet", async () => {
    // Right after the last chunk the upload is often still `waiting`.
    h.retrieve.mockResolvedValue({
      id: "upload-1",
      status: "waiting",
      new_asset_settings: { passthrough: "ep-1" },
    });

    const result = await markEpisodeReprocessing("ep-1", "upload-1");

    expect(result).toEqual({ ok: true });
    expect(h.writes[0].where).toEqual({ eq: [episodes.id, "ep-1"] });
  });

  it("does not trust an upload that was minted for another episode", async () => {
    // The upload id comes from the browser.
    h.retrieve.mockResolvedValue({
      id: "upload-9",
      status: "asset_created",
      asset_id: "asset-of-someone-else",
      new_asset_settings: { passthrough: "ep-other" },
    });

    await markEpisodeReprocessing("ep-1", "upload-9");

    expect(h.writes[0].values).toMatchObject({ muxAssetId: null });
    // …and the WHERE is the plain one: nothing about that foreign asset.
    expect(h.writes[0].where).toEqual({ eq: [episodes.id, "ep-1"] });
  });

  it("a Mux hiccup on the lookup does not turn a finished upload into an error", async () => {
    h.retrieve.mockRejectedValue(muxApiError(503, "upstream said upload-1 is busy"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await markEpisodeReprocessing("ep-1", "upload-1");

    expect(result).toEqual({ ok: true });
    expect(h.writes[0].values).toMatchObject({ status: "processing", muxAssetId: null });
    expect(logged).toHaveBeenCalledWith(
      "markEpisodeReprocessing: upload lookup failed",
      { episodeId: "ep-1", error: "BadRequestError", status: 503 },
    );
    expect(JSON.stringify(logged.mock.calls)).not.toContain("is busy");
    logged.mockRestore();
  });

  it("re-renders the page it was called from — the widget must stop reading the old status", async () => {
    // Without it, replacing a READY episode's video left the page's props
    // at `ready`: the widget said «Готово» seconds after the upload.
    await markEpisodeReprocessing("ep-1", "upload-1");
    expect(h.refresh).toHaveBeenCalledTimes(1);
  });

  it("answers ok:false when the write fails — and does not claim a refresh", async () => {
    h.updateFails = Object.assign(new Error('update "episodes" set … failed'), {
      name: "PostgresError",
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await markEpisodeReprocessing("ep-1", "upload-1");

    expect(result).toEqual({ ok: false });
    expect(h.refresh).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledWith("markEpisodeReprocessing failed", {
      episodeId: "ep-1",
      error: "PostgresError",
    });
    logged.mockRestore();
  });
});
