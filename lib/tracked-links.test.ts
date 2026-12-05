import { describe, expect, it, vi } from "vitest";

// CLAUDE.md: lib/tracked-links.ts "MUST stay byte-identical to attribution's
// normalizeUtm(Source) or link stats never match" — loadTrackedLinks matches
// a link on its stored triple EXACTLY against the triple a visitor's session
// was stamped with. Two pieces of code produce those two triples (this
// module's canonicalizeUtmTriple and attribution.ts's private clean /
// cleanSource), each with its own 100-character cap, and nothing pinned them
// together (#512 dossier 165). This suite does, without touching either.
//
// Two contracts:
// (a) the same raw input gives the same triple on both sides;
// (b) the round trip a real visitor takes — the canonical URL built by
//     buildTrackedUrl → proxy.ts reads it (readAttributionFromSearchParams)
//     → the cookie (serializeAttribution) → the milestone stamps the row
//     (parseAttributionCookie) — gives back exactly the stored triple.

vi.mock("server-only", () => ({}));

import {
  parseAttributionCookie,
  readAttributionFromSearchParams,
  serializeAttribution,
} from "./attribution";
import {
  buildTrackedUrl,
  canonicalizeTargetPath,
  canonicalizeUtmTriple,
  isValidTargetPath,
  type UtmTriple,
} from "./tracked-links";

const LONG = "a".repeat(150);
// Junk straddling the cap: normalize-then-cap and cap-then-normalize give
// different answers here, so the ORDER is pinned too.
const STRADDLE = `${"b".repeat(95)}!!!!!!!!!!${"c".repeat(20)}`;

const RAW: Array<{ source: string; medium: string; campaign: string }> = [
  { source: "instagram", medium: "social", campaign: "ig-reel-0715" },
  { source: "Facebook", medium: "Paid", campaign: "Summer Launch" },
  { source: "  META ", medium: " social ", campaign: "  spaced  out  " },
  { source: "YouTube", medium: "video", campaign: "trailer%20one" },
  { source: "tiktok", medium: "social", campaign: "🔥launch🔥" },
  { source: "x", medium: "social", campaign: "123456789" },
  { source: "pinterest", medium: "social", campaign: LONG },
  { source: LONG, medium: LONG, campaign: STRADDLE },
  { source: "!!!", medium: "***", campaign: "🎬" },
  { source: "", medium: "", campaign: "" },
];

const query = (raw: { source: string; medium: string; campaign: string }) =>
  new URLSearchParams({
    utm_source: raw.source,
    utm_medium: raw.medium,
    utm_campaign: raw.campaign,
  });

describe("tracked links ↔ attribution: byte-identical triples", () => {
  it.each(RAW)("the same raw input gives the same triple on both sides: %o", (raw) => {
    const link = canonicalizeUtmTriple(raw);
    const visit = readAttributionFromSearchParams(query(raw));
    // The only difference allowed: "nothing" is undefined on one side and
    // null on the other.
    expect({
      source: link.source ?? null,
      medium: link.medium ?? null,
      campaign: link.campaign ?? null,
    }).toEqual(visit);
  });

  it("caps at 100 characters AFTER normalizing, on both sides", () => {
    const link = canonicalizeUtmTriple({ source: LONG, medium: LONG, campaign: STRADDLE });
    expect(link.source).toHaveLength(100);
    expect(link.campaign).toBe(`${"b".repeat(95)}${"c".repeat(5)}`);
    expect(readAttributionFromSearchParams(query({ source: LONG, medium: LONG, campaign: STRADDLE })).campaign).toBe(
      link.campaign,
    );
  });

  it("junk-only input is nothing on both sides — such a link would be untrackable", () => {
    expect(canonicalizeUtmTriple({ source: "!!!", medium: "***", campaign: "🎬" })).toEqual({
      source: undefined,
      medium: undefined,
      campaign: undefined,
    });
  });

  it.each(RAW.filter((raw) => {
    const t = canonicalizeUtmTriple(raw);
    return t.source && t.medium && t.campaign;
  }))("a visitor who clicks the stored link is stamped with exactly the stored triple: %o", (raw) => {
    const stored = canonicalizeUtmTriple(raw) as UtmTriple;
    const url = new URL(buildTrackedUrl("https://matio.test", "/watch/test-show", stored));

    const landed = readAttributionFromSearchParams(url.searchParams);
    const stamped = parseAttributionCookie(serializeAttribution(landed));

    expect(stamped).toEqual(stored);
    // And the URL itself carries the triple byte for byte (no encoding).
    expect(url.search).toBe(
      `?utm_source=${stored.source}&utm_medium=${stored.medium}&utm_campaign=${stored.campaign}`,
    );
  });

  it("the aliases collapse the same way: facebook / meta → fb, instagram → ig", () => {
    for (const [raw, canonical] of [
      ["facebook", "fb"],
      ["meta", "fb"],
      ["instagram", "ig"],
    ]) {
      expect(canonicalizeUtmTriple({ source: raw, medium: "m", campaign: "c" }).source).toBe(canonical);
      expect(readAttributionFromSearchParams(query({ source: raw, medium: "m", campaign: "c" })).source).toBe(
        canonical,
      );
    }
  });
});

describe("tracked link target paths", () => {
  it.each(["/", "/watch/test-show", "/shows/test-show", "/ideas", "/a/b_c-d"])("%s is valid", (path) => {
    expect(isValidTargetPath(path)).toBe(true);
  });

  it.each([
    "//evil.example",
    "/a/../b",
    "watch/test",
    "/watch?x=1",
    "/watch#x",
    "https://evil.example/",
    "/Watch/Test-Show",
    `/${"a".repeat(200)}`,
  ])("%s is refused", (path) => {
    expect(isValidTargetPath(path)).toBe(false);
  });

  it("a pasted title-case path is lowercased before it is judged", () => {
    expect(isValidTargetPath(canonicalizeTargetPath("  /Watch/Test-Show "))).toBe(true);
    expect(canonicalizeTargetPath("  /Watch/Test-Show ")).toBe("/watch/test-show");
  });

  it("the home page keeps its single slash", () => {
    expect(buildTrackedUrl("https://matio.test", "/", { source: "ig", medium: "m", campaign: "c" })).toBe(
      "https://matio.test/?utm_source=ig&utm_medium=m&utm_campaign=c",
    );
  });
});
