import { describe, expect, it } from "vitest";

import {
  ADMIN_NUMBER_MAX,
  INTRO_MAX_SECONDS,
  episodeNeighbours,
  episodeOnSite,
  introMarksWithin,
  isRowNumber,
  looksLikeVideoFile,
  nextEpisodeNumber,
  replacementState,
  resolutionLabelKey,
  parseIntroMarkers,
} from "./admin-episodes";

const ep = (id: string, number: number, branchOfEpisodeId: string | null = null) => ({
  id,
  number,
  branchOfEpisodeId,
});

describe("isRowNumber — a season or episode number an admin may type", () => {
  it("takes whole numbers from 1 to the ceiling", () => {
    expect(isRowNumber(1)).toBe(true);
    expect(isRowNumber(901)).toBe(true);
    expect(isRowNumber(ADMIN_NUMBER_MAX)).toBe(true);
  });

  it.each([
    ["nothing typed", null],
    ["zero", 0],
    ["a negative", -3],
    ["a fraction", 2.5],
    ["one past the ceiling", ADMIN_NUMBER_MAX + 1],
    // The typo that used to reach Postgres as 22003 — "integer out of
    // range" — and come back as the masked error page.
    ["a number too large for the column", 10_000_000_000],
  ])("refuses %s", (_label, value) => {
    expect(isRowNumber(value)).toBe(false);
  });
});

describe("nextEpisodeNumber — what the add-episode form starts with", () => {
  it("starts an empty season at 1", () => {
    expect(nextEpisodeNumber([])).toBe(1);
  });

  it("is one past the last numbered episode, not the count", () => {
    // Episode 2 was deleted: the count says 3, and 3 is taken.
    expect(nextEpisodeNumber([ep("a", 1), ep("c", 3)])).toBe(4);
  });

  it("does not follow the branches up to 900", () => {
    expect(
      nextEpisodeNumber([ep("a", 1), ep("b", 2), ep("x", 901, "b"), ep("y", 902, "b")]),
    ).toBe(3);
  });

  it("steps over a branch that sits below the floor — the floor is only a hint", () => {
    expect(nextEpisodeNumber([ep("a", 1), ep("b", 2), ep("x", 3, "b")])).toBe(4);
  });

  it("offers 1 to a season that holds only branches", () => {
    expect(nextEpisodeNumber([ep("x", 901, "elsewhere")])).toBe(1);
  });
});

describe("episodeNeighbours — previous / next on the episode page", () => {
  // Deliberately out of order: the function sorts the run itself.
  const season = [
    ep("e3", 3),
    ep("e1", 1),
    ep("b1", 901, "e2"),
    ep("e2", 2),
    ep("b2", 902, "b1"),
  ];

  it("walks the numbered run in order", () => {
    const { prev, next } = episodeNeighbours(season, "e2");
    expect(prev?.id).toBe("e1");
    expect(next?.id).toBe("e3");
  });

  it("has no previous at the start and no next at the end", () => {
    expect(episodeNeighbours(season, "e1").prev).toBeNull();
    expect(episodeNeighbours(season, "e1").next?.id).toBe("e2");
    expect(episodeNeighbours(season, "e3").next).toBeNull();
  });

  it("never offers a branch as a neighbour", () => {
    // 901 sorts after 3, but it is not part of the run.
    expect(episodeNeighbours(season, "e3").next).toBeNull();
  });

  it("gives a branch its parent's neighbours", () => {
    const { prev, next } = episodeNeighbours(season, "b1");
    expect(prev?.id).toBe("e1");
    expect(next?.id).toBe("e3");
  });

  it("walks up through a nested branch to the numbered episode", () => {
    const { prev, next } = episodeNeighbours(season, "b2");
    expect(prev?.id).toBe("e1");
    expect(next?.id).toBe("e3");
  });

  it("gives nothing to a branch whose parent is in another season", () => {
    expect(
      episodeNeighbours([ep("e1", 1), ep("orphan", 900, "other-season")], "orphan"),
    ).toEqual({ prev: null, next: null });
  });

  it("gives nothing for an id that is not in the season", () => {
    expect(episodeNeighbours(season, "ghost")).toEqual({ prev: null, next: null });
  });

  it("does not hang on two branches that name each other as parent", () => {
    const loop = [ep("e1", 1), ep("x", 900, "y"), ep("y", 901, "x")];
    expect(episodeNeighbours(loop, "x")).toEqual({ prev: null, next: null });
  });
});

describe("episodeOnSite — when 'open on site' has somewhere to lead", () => {
  const show = { slug: "test-show", status: "published" } as const;
  const episode = { id: "ep-1", status: "ready" } as const;

  it("links a ready episode of a published show to the player", () => {
    expect(episodeOnSite(show, episode)).toEqual({
      open: true,
      href: "/watch/test-show?ep=ep-1",
    });
  });

  it("says the show is not published — whatever the video's state", () => {
    expect(episodeOnSite({ ...show, status: "draft" }, episode)).toEqual({
      open: false,
      reason: "show_not_published",
    });
    expect(
      episodeOnSite({ ...show, status: "draft" }, { ...episode, status: "processing" }),
    ).toEqual({ open: false, reason: "show_not_published" });
  });

  it.each(["processing", "errored"] as const)(
    "says the video is not ready while it is %s",
    (status) => {
      expect(episodeOnSite(show, { ...episode, status })).toEqual({
        open: false,
        reason: "video_not_ready",
      });
    },
  );
});

describe("parseIntroMarkers — what the skip-intro fields may save", () => {
  it("reads both fields empty as 'no skip button'", () => {
    expect(parseIntroMarkers("", "  ", null)).toEqual({
      ok: true,
      start: null,
      end: null,
    });
  });

  it("takes whole seconds, as the fields always did", () => {
    expect(parseIntroMarkers("5", "60", null)).toEqual({ ok: true, start: 5, end: 60 });
  });

  it("takes a clock — what an editor reads off a player", () => {
    expect(parseIntroMarkers("0:05", "1:30", null)).toEqual({
      ok: true,
      start: 5,
      end: 90,
    });
    expect(parseIntroMarkers("59", "1:00:10", null)).toEqual({
      ok: true,
      start: 59,
      end: 3610,
    });
  });

  it("refuses a lone value and points at the EMPTY field", () => {
    // It used to be saved as "no markers" with an ok — the typed value was
    // thrown away without a word.
    expect(parseIntroMarkers("5", "", null)).toEqual({
      ok: false,
      problem: "incomplete",
      field: "end",
    });
    expect(parseIntroMarkers("", "1:00", null)).toEqual({
      ok: false,
      problem: "incomplete",
      field: "start",
    });
  });

  it.each([
    ["letters", "abc", "60", "start"],
    ["a negative", "-1", "60", "start"],
    ["a fraction", "1", "10.5", "end"],
    ["seconds past 59 in a clock", "0:05", "1:75", "end"],
    ["a value past the ceiling", "5", String(INTRO_MAX_SECONDS + 1), "end"],
  ] as const)("refuses %s as not a time", (_label, start, end, field) => {
    expect(parseIntroMarkers(start, end, null)).toEqual({
      ok: false,
      problem: "not_a_time",
      field,
    });
  });

  it("names the field that is not a time even when the other is empty", () => {
    expect(parseIntroMarkers("abc", "", null)).toEqual({
      ok: false,
      problem: "not_a_time",
      field: "start",
    });
  });

  it("refuses an end that is not after the start", () => {
    for (const [start, end] of [
      ["30", "10"],
      ["30", "30"],
      ["1:00", "0:59"],
    ]) {
      expect(parseIntroMarkers(start, end, null)).toEqual({
        ok: false,
        problem: "end_not_after_start",
        field: "end",
      });
    }
  });

  describe("against the video's length", () => {
    it("refuses an end at or past the end of the video", () => {
      // 900 typed for 90 on a two-minute episode: "Skip intro" would skip
      // the episode. The stored length is rounded, so "at" counts as past.
      for (const end of ["900", "120", "2:00"]) {
        expect(parseIntroMarkers("5", end, 120)).toEqual({
          ok: false,
          problem: "past_duration",
          field: "end",
        });
      }
    });

    it("keeps an end before the last second", () => {
      expect(parseIntroMarkers("5", "1:59", 120)).toEqual({
        ok: true,
        start: 5,
        end: 119,
      });
    });

    it("does not check when the length is not known yet", () => {
      expect(parseIntroMarkers("5", "900", null).ok).toBe(true);
      expect(parseIntroMarkers("5", "900", 0).ok).toBe(true);
    });
  });
});

describe("looksLikeVideoFile — what the uploader takes", () => {
  it("takes any video/* type, whatever the name", () => {
    expect(looksLikeVideoFile({ name: "episode-4.mp4", type: "video/mp4" })).toBe(true);
    expect(looksLikeVideoFile({ name: "master", type: "video/quicktime" })).toBe(true);
  });

  it("takes a known container the browser gave no type for", () => {
    // The File API leaves `type` empty when the OS does not map the
    // extension — the usual case for a dragged .mkv.
    expect(looksLikeVideoFile({ name: "episode-4.mkv", type: "" })).toBe(true);
    expect(looksLikeVideoFile({ name: "EPISODE-4.MOV", type: "" })).toBe(true);
  });

  it("takes a known container reported with a non-video type", () => {
    expect(looksLikeVideoFile({ name: "master.mxf", type: "application/mxf" })).toBe(true);
  });

  it.each([
    ["an image", { name: "poster.png", type: "image/png" }],
    ["a document with no type", { name: "notes.txt", type: "" }],
    ["a file with no extension and no type", { name: "episode", type: "" }],
    ["an unknown extension", { name: "episode.zip", type: "application/zip" }],
  ])("refuses %s", (_label, file) => {
    expect(looksLikeVideoFile(file)).toBe(false);
  });
});

describe("introMarksWithin — the marks a viewer is given", () => {
  it("passes marks that fit the video through", () => {
    expect(introMarksWithin(5, 90, 600)).toEqual({ start: 5, end: 90 });
    expect(introMarksWithin(null, null, 600)).toEqual({ start: null, end: null });
  });

  it("hides both when the end does not fit a shorter replacement", () => {
    expect(introMarksWithin(5, 90, 60)).toEqual({ start: null, end: null });
    // At the end (the stored length is rounded) does not fit…
    expect(introMarksWithin(5, 60, 60)).toEqual({ start: null, end: null });
    // …one second before it does — the same bound the form saves with.
    expect(introMarksWithin(5, 59, 60)).toEqual({ start: 5, end: 59 });
  });

  it("gives viewers every pair the form accepts for that length", () => {
    expect(parseIntroMarkers("5", "59", 60)).toEqual({ ok: true, start: 5, end: 59 });
    expect(introMarksWithin(5, 59, 60)).toEqual({ start: 5, end: 59 });
    expect(parseIntroMarkers("30", "89", 90)).toEqual({ ok: true, start: 30, end: 89 });
    expect(introMarksWithin(30, 89, 90)).toEqual({ start: 30, end: 89 });
    // And what the form refuses, viewers are not given.
    expect(parseIntroMarkers("5", "60", 60)).toMatchObject({ ok: false, problem: "past_duration" });
    expect(introMarksWithin(5, 60, 60)).toEqual({ start: null, end: null });
  });

  it("keeps the marks when the length is not known", () => {
    expect(introMarksWithin(5, 90, null)).toEqual({ start: 5, end: 90 });
    expect(introMarksWithin(5, 90, 0)).toEqual({ start: 5, end: 90 });
  });
});

describe("replacementState — what the admin is shown about a new version", () => {
  const live = { status: "ready" as const, muxPlaybackId: "pb" };
  it("reads the four states of a playable row", () => {
    expect(replacementState({ ...live, muxPendingUploadId: null, muxPendingAssetId: null })).toBe("none");
    expect(replacementState({ ...live, muxPendingUploadId: "u", muxPendingAssetId: null })).toBe("uploading");
    expect(replacementState({ ...live, muxPendingUploadId: "u", muxPendingAssetId: "b" })).toBe("processing");
    expect(replacementState({ ...live, muxPendingUploadId: null, muxPendingAssetId: "b" })).toBe("failed");
  });

  it("a row that is not playable carries no replacement", () => {
    expect(
      replacementState({ status: "processing", muxPlaybackId: null, muxPendingUploadId: "u", muxPendingAssetId: "b" }),
    ).toBe("none");
    expect(
      replacementState({ status: "ready", muxPlaybackId: null, muxPendingUploadId: "u", muxPendingAssetId: null }),
    ).toBe("none");
  });
});

describe("resolutionLabelKey — the live quality", () => {
  it("shows 2160p as 4K and the other tiers as they are", () => {
    expect(resolutionLabelKey("2160p")).toBe("4k");
    expect(resolutionLabelKey("1440p")).toBe("1440p");
    expect(resolutionLabelKey("1080p")).toBe("1080p");
    expect(resolutionLabelKey("720p")).toBe("720p");
  });

  it("anything else is not recorded", () => {
    expect(resolutionLabelKey(null)).toBe("unknown");
    expect(resolutionLabelKey("audio-only")).toBe("unknown");
    expect(resolutionLabelKey("4320p")).toBe("unknown");
  });
});
