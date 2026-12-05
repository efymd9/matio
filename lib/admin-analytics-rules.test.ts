import { describe, expect, it } from "vitest";

import {
  ANALYTICS_DATE_FLOOR,
  buildReleasePairs,
  clampToFloor,
  clerkUserIdOrNull,
  countryNameResolver,
  curveSummary,
  deltaModel,
  formatPercentValue,
  formatShortDay,
  formatTimeOfDay,
  niceAxis,
  previousWindow,
  pulseSummary,
  rateCell,
  shortUserId,
  SMALL_SAMPLE_MIN,
  specFiltersCustomized,
  specFiltersNarrowed,
  trailingDays,
  type ReleaseEpisodeRow,
} from "./admin-analytics-rules";

const d = (iso: string) => new Date(iso);

describe("date window", () => {
  it("clamps anything before the floor up to it and leaves later dates alone", () => {
    expect(clampToFloor(d("0002-11-04T00:00:00.000Z")).toISOString()).toBe(
      "2020-01-01T00:00:00.000Z",
    );
    const later = d("2026-07-18T00:00:00.000Z");
    expect(clampToFloor(later)).toBe(later);
  });

  it("keeps an ordinary comparison window exact: same length, ending at `from`", () => {
    const from = d("2026-11-01T00:00:00.000Z");
    const to = d("2026-11-30T23:59:59.999Z");
    const { prevFrom, prevTo } = previousWindow(from, to);
    expect(prevTo).toBe(from);
    expect(to.getTime() - from.getTime()).toBe(prevTo.getTime() - prevFrom.getTime());
  });

  it("never lets a far-future `to` push the comparison window into a negative year", () => {
    const from = d("2026-07-18T00:00:00.000Z");
    const to = d("9999-12-31T23:59:59.999Z");
    const { prevFrom } = previousWindow(from, to);
    // Unclamped this was "-005947-02…" — a string Postgres cannot parse.
    expect(prevFrom.toISOString()).toMatch(/^\d{4}-/);
    expect(prevFrom.getTime()).toBe(ANALYTICS_DATE_FLOOR.getTime());
  });
});

describe("who was signed in", () => {
  it("accepts only a Clerk user id", () => {
    expect(clerkUserIdOrNull("user_2abcDEF123")).toBe("user_2abcDEF123");
    expect(clerkUserIdOrNull("0192f6c1-6d7e-7c3a-9f00-123456789abc")).toBeNull();
    expect(clerkUserIdOrNull("")).toBeNull();
    expect(clerkUserIdOrNull(null)).toBeNull();
    expect(clerkUserIdOrNull("user_")).toBeNull();
    expect(clerkUserIdOrNull("someone@example.invalid")).toBeNull();
  });

  it("shortens a long id and keeps a short one", () => {
    expect(shortUserId("user_2abcdefghijklmn")).toBe("user_2abcdef…");
    expect(shortUserId("user_2ab")).toBe("user_2ab");
  });
});

describe("small samples", () => {
  it("shows nothing to divide by as none, a tiny sample as a fraction, the rest as a percentage", () => {
    expect(rateCell(3, 0)).toEqual({ kind: "none" });
    expect(rateCell(1, 1)).toEqual({ kind: "small", part: 1, whole: 1 });
    expect(rateCell(2, SMALL_SAMPLE_MIN - 1)).toEqual({
      kind: "small",
      part: 2,
      whole: SMALL_SAMPLE_MIN - 1,
    });
    expect(rateCell(1, SMALL_SAMPLE_MIN)).toEqual({
      kind: "rate",
      percent: 20,
      part: 1,
      whole: SMALL_SAMPLE_MIN,
    });
  });

  it("formats a percentage in the admin locale with the dashboard's rounding", () => {
    expect(formatPercentValue(null, "ru")).toBeNull();
    expect(formatPercentValue(33.333, "en")).toBe("33%");
    expect(formatPercentValue(4.25, "en")).toBe("4.3%");
    // Russian: comma decimals and a (narrow) no-break space before %.
    expect(formatPercentValue(4.25, "ru")).toMatch(/^4,3\s%$/u);
  });
});

describe("delta chip rule", () => {
  it("draws no chip when nothing was measured this period", () => {
    expect(deltaModel(null, 40, "rate")).toEqual({ kind: "none" });
    expect(deltaModel(undefined, 40)).toEqual({ kind: "none" });
  });

  it("says 'no data last period' instead of 'from zero' when the previous rate is missing", () => {
    expect(deltaModel(25, null, "rate")).toEqual({ kind: "noPrevious" });
  });

  it("shows percentage points for rates, not a relative change", () => {
    // 20% → 25% is +5 pp, not "▲ 25%".
    expect(deltaModel(25, 20, "rate")).toEqual({
      kind: "change",
      direction: "up",
      magnitude: 5,
      unit: "points",
    });
    expect(deltaModel(20, 20.01, "rate")).toEqual({ kind: "flat" });
  });

  it("keeps the relative change for counts, and 'new' only for a real rise from zero", () => {
    expect(deltaModel(15, 10)).toEqual({
      kind: "change",
      direction: "up",
      magnitude: 50,
      unit: "percent",
    });
    expect(deltaModel(5, 10).kind === "change" && deltaModel(5, 10)).toMatchObject({
      direction: "down",
      magnitude: 50,
    });
    expect(deltaModel(3, 0)).toEqual({ kind: "new" });
    expect(deltaModel(0, 0)).toEqual({ kind: "flat" });
    expect(deltaModel(7, 7)).toEqual({ kind: "flat" });
  });
});

describe("nice axis", () => {
  it("has no duplicate ticks at tiny maxima and puts the top on a tick", () => {
    expect(niceAxis(1)).toEqual({ max: 1, ticks: [1] });
    expect(niceAxis(3)).toEqual({ max: 3, ticks: [1, 2, 3] });
    // max 5 used to print "3" at height 2.5
    expect(niceAxis(5)).toEqual({ max: 6, ticks: [2, 4, 6] });
    expect(niceAxis(100)).toEqual({ max: 100, ticks: [25, 50, 75, 100] });
  });

  it("only ever returns integer, strictly increasing ticks", () => {
    for (const max of [0, 1, 2, 7, 13, 101, 999, 4321]) {
      const { ticks, max: top } = niceAxis(max);
      expect(ticks.every(Number.isInteger)).toBe(true);
      expect(new Set(ticks).size).toBe(ticks.length);
      expect(top).toBeGreaterThanOrEqual(Math.max(max, 1));
      expect(ticks[ticks.length - 1]).toBe(top);
    }
  });
});

describe("locale formatting", () => {
  it("formats a day key and a time of day in UTC", () => {
    expect(formatShortDay("2026-12-05", "en")).toBe("5 Dec");
    expect(formatShortDay("2026-12-05", "ru")).toMatch(/^5 дек/);
    expect(formatShortDay("not-a-day", "ru")).toBe("not-a-day");
    expect(formatTimeOfDay(d("2026-12-05T09:07:03.000Z"), "ru")).toBe("09:07:03");
  });

  it("names countries in the admin language, falling back to the grid name then the code", () => {
    const ru = countryNameResolver("ru", { XK: "Kosovo (grid)" });
    expect(ru("MX")).toBe("Мексика");
    // ICU spells it with or without «ё» depending on the data version.
    expect(ru("us")).toMatch(/^Соедин[её]нные Штаты$/u);
    const en = countryNameResolver("en", { QQ: "Grid only" });
    expect(en("MX")).toBe("Mexico");
    // Unassigned code: Intl echoes it back, so the fallback names it.
    expect(en("QQ")).toBe("Grid only");
    // Malformed code: Intl throws a RangeError; the resolver must not.
    expect(en("12345")).toBe("12345");
  });
});

describe("country names without Intl.DisplayNames", () => {
  it("falls back to the grid's names, then the code, instead of throwing", () => {
    const real = Intl.DisplayNames;
    // A runtime built without the region data throws from the constructor.
    Object.defineProperty(Intl, "DisplayNames", {
      configurable: true,
      writable: true,
      value: function DisplayNames() {
        throw new RangeError("no region data");
      },
    });
    try {
      const name = countryNameResolver("ru", { MX: "Mexico (grid)" });
      expect(name("mx")).toBe("Mexico (grid)");
      expect(name("US")).toBe("US");
    } finally {
      Object.defineProperty(Intl, "DisplayNames", {
        configurable: true,
        writable: true,
        value: real,
      });
    }
  });
});

describe("release pairs", () => {
  const ep = (
    id: string,
    seasonNumber: number,
    number: number,
    extra: Partial<ReleaseEpisodeRow> = {},
  ): ReleaseEpisodeRow => ({
    id,
    number,
    title: `Ep ${number}`,
    seasonNumber,
    showId: "show-a",
    showTitle: "Show A",
    showSlug: "show-a",
    releasedAt: null,
    branchOfEpisodeId: null,
    ...extra,
  });

  it("never pairs a branch, and keeps the real season boundary", () => {
    const eps = [
      ep("e1", 1, 1),
      ep("e2", 1, 2),
      ep("e8", 1, 8),
      ep("b901", 1, 901, { branchOfEpisodeId: "e2" }),
      // a branch that somehow carries a release stamp is still not a release
      ep("b902", 1, 902, {
        branchOfEpisodeId: "e2",
        releasedAt: d("2026-09-01T00:00:00Z"),
      }),
      ep("s2e1", 2, 1),
    ];
    const pairs = buildReleasePairs(eps, new Map());
    expect(pairs.map((p) => `${p.prevEpisodeId}→${p.nextEpisodeId}`)).toEqual([
      "e1→e2",
      "e2→e8",
      "e8→s2e1",
    ]);
    expect(pairs.some((p) => p.nextEpisodeNumber >= 900)).toBe(false);
  });

  it("never pairs across shows, and falls back from released_at to the first watch", () => {
    const released = d("2026-08-01T00:00:00Z");
    const firstWatch = d("2026-08-03T12:00:00Z");
    const eps = [
      ep("a1", 1, 1),
      ep("a2", 1, 2, { releasedAt: released }),
      ep("a3", 1, 3),
      ep("a4", 1, 4),
      ep("b1", 1, 1, { showId: "show-b", showTitle: "Show B", showSlug: "show-b" }),
    ];
    const pairs = buildReleasePairs(eps, new Map([["a3", firstWatch]]));
    expect(pairs.map((p) => p.nextEpisodeId)).toEqual(["a2", "a3", "a4"]);
    expect(pairs[0].release).toBe(released);
    expect(pairs[1].release).toBe(firstWatch);
    expect(pairs[2].release).toBeNull();
    expect(pairs[0]).toMatchObject({
      showId: "show-a",
      prevEpisodeNumber: 1,
      nextSeasonNumber: 1,
      nextTitle: "Ep 2",
    });
  });
});

describe("chart summaries", () => {
  it("summarises the pulse: range, peak and totals", () => {
    const s = pulseSummary([
      { day: "2026-12-01", wau: 3, newUsers: 1, returning: 2, lost: 0 },
      { day: "2026-12-02", wau: 9, newUsers: 4, returning: 1, lost: 2 },
      { day: "2026-12-03", wau: 5, newUsers: 0, returning: 5, lost: 1 },
    ]);
    expect(s).toEqual({
      firstDay: "2026-12-01",
      lastDay: "2026-12-03",
      peakWau: 9,
      peakDay: "2026-12-02",
      latestWau: 5,
      newTotal: 5,
      returningTotal: 8,
      lostTotal: 3,
    });
    expect(pulseSummary([])).toMatchObject({ firstDay: null, peakDay: null, peakWau: 0 });
  });

  it("summarises a retention curve from its first bucket", () => {
    const buckets = [
      { bucket: 0, views: 10 },
      { bucket: 1, views: 8 },
      { bucket: 2, views: 4 },
      { bucket: 3, views: 2 },
    ];
    expect(curveSummary(buckets, 10)).toEqual({
      starts: 10,
      midPercent: 80,
      endPercent: 20,
      halfGoneAtSeconds: 20,
    });
    expect(curveSummary([{ bucket: 0, views: 0 }], 10)).toBeNull();
    expect(curveSummary([{ bucket: 0, views: 3 }], 10)).toMatchObject({
      halfGoneAtSeconds: null,
    });
  });
});

describe("filter state", () => {
  const base = { preset: "30d", source: "all", country: "all", window: 7, episode: null };

  it("knows when the data is narrowed by a lens and when anything is customised", () => {
    expect(specFiltersNarrowed(base)).toBe(false);
    expect(specFiltersCustomized(base)).toBe(false);
    expect(specFiltersNarrowed({ ...base, country: "MX" })).toBe(true);
    expect(specFiltersCustomized({ ...base, source: "tiktok" })).toBe(true);
    expect(specFiltersNarrowed({ ...base, preset: "7d" })).toBe(false);
    expect(specFiltersCustomized({ ...base, preset: "7d" })).toBe(true);
    expect(specFiltersCustomized({ ...base, window: 14 })).toBe(true);
    expect(specFiltersCustomized({ ...base, episode: "e1" })).toBe(true);
  });

  it("counts the trailing days actually on the chart", () => {
    expect(trailingDays(2)).toBe(2);
    expect(trailingDays(30)).toBe(7);
    expect(trailingDays(0)).toBe(0);
  });
});
