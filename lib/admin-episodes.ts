import { parseClock } from "@/lib/admin-format";

// Pure rules of the admin's season and episode screens (#512): what number
// the add-episode form starts with, where previous / next lead, when an
// episode can be opened on the site, what the skip-intro fields accept and
// which files the uploader takes. UNIVERSAL and free of I/O — the server
// actions and the client forms run the SAME functions, so the browser can
// never accept what the server then refuses (or the other way round).

// ─── Numbers ────────────────────────────────────────────────────────────

/** The highest season / episode number the forms accept. The columns are
 *  int4: a typo such as 10000000000 used to pass the "whole number ≥ 1"
 *  check and come back from Postgres as 22003 — the masked error page.
 *  9999 leaves the branch convention (900+) plenty of room. */
export const ADMIN_NUMBER_MAX = 9999;

/** A season or episode number an admin may type: a whole number from 1 to
 *  ADMIN_NUMBER_MAX. */
export function isRowNumber(value: number | null): value is number {
  return (
    value !== null &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= ADMIN_NUMBER_MAX
  );
}

type NumberedEpisode = { number: number; branchOfEpisodeId: string | null };

/** The number the add-episode form starts with: one past the last NUMBERED
 *  episode — branches sit at 900+ by convention and must not drag the next
 *  regular episode up there — stepping over any number some row already
 *  holds (the 900 floor is only a hint, so a branch may sit at 5). An empty
 *  season starts at 1. */
export function nextEpisodeNumber(
  episodes: ReadonlyArray<NumberedEpisode>,
): number {
  const taken = new Set(episodes.map((e) => e.number));
  let next =
    episodes
      .filter((e) => e.branchOfEpisodeId === null)
      .reduce((max, e) => Math.max(max, e.number), 0) + 1;
  while (taken.has(next)) next += 1;
  return next;
}

// ─── Previous / next on the episode page ────────────────────────────────

type NeighbourEpisode = {
  id: string;
  number: number;
  branchOfEpisodeId: string | null;
};

/** The episodes on either side of `currentId` in the season's numbered run
 *  (the order a viewer sees). A branch has no place of its own in that run,
 *  so it borrows its parent's: previous and next are the PARENT's
 *  neighbours — walking up through nested branches. A branch whose parent
 *  sits in another season (or is gone) has no neighbours here. */
export function episodeNeighbours<E extends NeighbourEpisode>(
  seasonEpisodes: ReadonlyArray<E>,
  currentId: string,
): { prev: E | null; next: E | null } {
  const byId = new Map(seasonEpisodes.map((e) => [e.id, e]));
  let anchor = byId.get(currentId);
  // Bounded: a branch_of loop in the data must not hang a page render.
  for (
    let hops = 0;
    anchor && anchor.branchOfEpisodeId !== null && hops <= seasonEpisodes.length;
    hops++
  ) {
    anchor = byId.get(anchor.branchOfEpisodeId);
  }
  if (!anchor || anchor.branchOfEpisodeId !== null) {
    return { prev: null, next: null };
  }
  const listed = seasonEpisodes
    .filter((e) => e.branchOfEpisodeId === null)
    .sort((a, b) => a.number - b.number);
  const index = listed.findIndex((e) => e.id === anchor.id);
  return {
    prev: listed[index - 1] ?? null,
    next: listed[index + 1] ?? null,
  };
}

// ─── "Open on site" ─────────────────────────────────────────────────────

export type OnSiteState =
  | { open: true; href: string }
  | { open: false; reason: "show_not_published" | "video_not_ready" };

/** Where the episode plays for a viewer — or why it does not yet. The
 *  watch page serves published shows and ready episodes only, so a link in
 *  any other state would open a 404 or a player with nothing to play. */
export function episodeOnSite(
  show: { slug: string; status: "draft" | "published" },
  episode: { id: string; status: "processing" | "ready" | "errored" },
): OnSiteState {
  if (show.status !== "published") {
    return { open: false, reason: "show_not_published" };
  }
  if (episode.status !== "ready") {
    return { open: false, reason: "video_not_ready" };
  }
  return { open: true, href: `/watch/${show.slug}?ep=${episode.id}` };
}

// ─── Skip-intro markers ─────────────────────────────────────────────────

/** The one bound on an end mark, shared by the form (parseIntroMarkers)
 *  and the read filter (introMarksWithin), so the admin can never save a
 *  mark that viewers are then not given: the end must fall BEFORE the
 *  video's length. `>=`, because the stored length is rounded. An unknown
 *  length (null / 0) bounds nothing. */
export function introEndPastDuration(end: number, durationSeconds: number | null): boolean {
  return durationSeconds !== null && durationSeconds > 0 && end >= durationSeconds;
}

/** The marks a viewer is given: none when the end mark does not fit the
 *  video — after a replacement with a shorter cut (#542), "Skip intro"
 *  would seek to (or past) the end. The stored marks are left alone: a
 *  re-encode a second shorter must not erase the admin's data; filtering
 *  at read time protects the site and the app alike. */
export function introMarksWithin(
  start: number | null,
  end: number | null,
  durationSeconds: number | null,
): { start: number | null; end: number | null } {
  if (end !== null && introEndPastDuration(end, durationSeconds)) {
    return { start: null, end: null };
  }
  return { start, end };
}

/** Ceiling for a marker when the episode's length is not known yet (no
 *  video, or still processing): a day, far inside int4. */
export const INTRO_MAX_SECONDS = 86_400;

export type IntroMarkersProblem =
  /** Not a time: neither whole seconds nor m:ss / h:mm:ss. */
  | "not_a_time"
  /** One field filled, the other empty. */
  | "incomplete"
  | "end_not_after_start"
  /** The end marker is at or past the end of the video. */
  | "past_duration";

export type IntroMarkers =
  | { ok: true; start: number | null; end: number | null }
  | { ok: false; problem: IntroMarkersProblem; field: "start" | "end" };

/** The pair the skip-intro fields may save. Each field takes whole seconds
 *  ("90") or a clock ("1:30"); both empty means "no skip button". A lone
 *  field is refused — it used to be saved as "no markers" with an "ok",
 *  which threw the typed value away without a word. With the video's
 *  length known, the end must fall BEFORE it: the skip button seeks to the
 *  end marker, and a marker at or past the last second (900 typed for 90)
 *  skips the whole episode. `>=`, because the stored length is rounded. */
export function parseIntroMarkers(
  startText: string,
  endText: string,
  durationSeconds: number | null,
): IntroMarkers {
  const startBlank = startText.trim() === "";
  const endBlank = endText.trim() === "";
  if (startBlank && endBlank) return { ok: true, start: null, end: null };

  const start = startBlank ? null : parseClock(startText);
  const end = endBlank ? null : parseClock(endText);
  if (!startBlank && (start === null || start > INTRO_MAX_SECONDS)) {
    return { ok: false, problem: "not_a_time", field: "start" };
  }
  if (!endBlank && (end === null || end > INTRO_MAX_SECONDS)) {
    return { ok: false, problem: "not_a_time", field: "end" };
  }
  if (start === null) {
    return { ok: false, problem: "incomplete", field: "start" };
  }
  if (end === null) {
    return { ok: false, problem: "incomplete", field: "end" };
  }
  if (end <= start) {
    return { ok: false, problem: "end_not_after_start", field: "end" };
  }
  if (introEndPastDuration(end, durationSeconds)) {
    return { ok: false, problem: "past_duration", field: "end" };
  }
  return { ok: true, start, end };
}

// ─── What the uploader takes ────────────────────────────────────────────

// Containers a browser may report with an empty or non-video MIME type: the
// File API leaves `type` blank when the OS does not map the extension, and
// maps a few professional containers outside video/* (application/mxf).
// Deliberately short — an undecodable file is not harmless: by the time Mux
// refuses it the episode's previous video is already detached.
const VIDEO_EXTENSIONS = new Set([
  "mp4",
  "m4v",
  "mov",
  "mkv",
  "webm",
  "mxf",
  "mts",
  "m2ts",
]);

/** Is this a file the uploader should accept? A `video/*` MIME type says
 *  yes; otherwise the extension decides. */
export function looksLikeVideoFile(file: { name: string; type: string }): boolean {
  if (file.type.startsWith("video/")) return true;
  const dot = file.name.lastIndexOf(".");
  if (dot < 0) return false;
  return VIDEO_EXTENSIONS.has(file.name.slice(dot + 1).toLowerCase());
}

// ─── Replacing a playable episode's video (#542) ────────────────────────

/** Where a replacement of the live video stands — lib/episode-asset.ts
 *  holds the transitions; this is what the admin is shown. Only a playable
 *  row (ready, with a playback id) can carry one:
 *    uploading  — the upload was started, Mux has made no asset yet (R·U)
 *    processing — Mux is transcoding the new version (R·P)
 *    failed     — the new version errored; the old one is still live (R·F) */
export type ReplacementState = "none" | "uploading" | "processing" | "failed";

export function replacementState(row: {
  status: "processing" | "ready" | "errored";
  muxPlaybackId: string | null;
  muxPendingUploadId: string | null;
  muxPendingAssetId: string | null;
}): ReplacementState {
  if (row.status !== "ready" || row.muxPlaybackId === null) return "none";
  const upload = row.muxPendingUploadId !== null;
  const asset = row.muxPendingAssetId !== null;
  if (upload && asset) return "processing";
  if (upload) return "uploading";
  if (asset) return "failed";
  return "none";
}

/** The label of the live video's quality: Mux's `resolution_tier`, with
 *  2160p shown as 4K. Anything else — NULL (readied before the column
 *  existed), 'audio-only', a value Mux adds later — reads "not recorded". */
export type ResolutionLabelKey = "4k" | "1440p" | "1080p" | "720p" | "unknown";

export function resolutionLabelKey(tier: string | null): ResolutionLabelKey {
  switch (tier) {
    case "2160p":
      return "4k";
    case "1440p":
    case "1080p":
    case "720p":
      return tier;
    default:
      return "unknown";
  }
}
