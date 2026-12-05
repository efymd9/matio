import { describe, expect, it, beforeEach, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

vi.mock("server-only", () => ({}));

// The spec dashboard's data layer. What is pinned here is what #512 changed:
// the date bounds a query may ask about, branch episodes never forming a
// release pair, and the COUNTS that now travel next to each rate so the page
// can mark a small sample. The database is a recorder: every awaited query is
// identified by its table and selected field names and answered from `h`.
const h = vi.hoisted(() => ({
  results: new Map<string, unknown[]>(),
  log: [] as { key: string; where: unknown }[],
}));

vi.mock("@/db", async () => {
  const { sql, getTableName: tableName } = await import("drizzle-orm");
  const subquery = (name: string) =>
    new Proxy(
      {},
      {
        get: (_t, prop) =>
          typeof prop === "string" ? sql.raw(`"${name}"."${prop}"`) : undefined,
      },
    );
  const chain = (fields: Record<string, unknown>) => {
    const rec = { from: "", where: undefined as unknown };
    const key = () => `${rec.from}:${Object.keys(fields).sort().join(",")}`;
    const c: Record<string, unknown> = {};
    for (const m of ["innerJoin", "leftJoin", "groupBy", "orderBy", "limit", "$dynamic"]) {
      c[m] = () => c;
    }
    c.from = (t: Parameters<typeof tableName>[0]) => {
      rec.from = tableName(t);
      return c;
    };
    c.where = (w: unknown) => {
      rec.where = w;
      return c;
    };
    c.as = (name: string) => {
      // a subquery is never awaited, but its WHERE is still part of the query
      h.log.push({ key: `${key()}:as ${name}`, where: rec.where });
      return subquery(name);
    };
    c.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => {
      h.log.push({ key: key(), where: rec.where });
      return Promise.resolve(h.results.get(key()) ?? []).then(res, rej);
    };
    return c;
  };
  return {
    db: {
      select: (fields: Record<string, unknown>) => chain(fields),
      selectDistinctOn: (_on: unknown, fields: Record<string, unknown>) => chain(fields),
      execute: async () => [],
    },
  };
});

import {
  loadContentTable,
  loadReleaseStats,
  loadSourceGeoMatrix,
  loadSpecFunnel,
  loadSpecGeo,
  parseSpecFilters,
  ymd,
} from "./admin-analytics-v2";
import { ANALYTICS_DATE_FLOOR } from "./admin-analytics-rules";
import { BLOCK_FILTER_SCOPE } from "./analytics-spec-shared";

const NOW = new Date("2026-12-05T10:00:00.000Z");
const EPISODES_KEY =
  "episodes:branchOfEpisodeId,durationSeconds,id,number,releasedAt,seasonNumber,showId,showSlug,showTitle,title";
const CELLS_KEY = "watch_progress:country,finishers,returned,source";

const render = (where: unknown) =>
  new PgDialect().sqlToQuery(where as SQL).sql;

beforeEach(() => {
  h.results.clear();
  h.log = [];
});

describe("parseSpecFilters — date bounds", () => {
  it("clamps a half-typed custom year to the floor instead of sending it to SQL", () => {
    const f = parseSpecFilters({ range: "custom", from: "0002-11-04", to: "2026-12-04" }, NOW);
    expect(f.preset).toBe("custom");
    // the raw string still echoes into the date input
    expect(f.customFrom).toBe("0002-11-04");
    expect(f.from.getTime()).toBe(ANALYTICS_DATE_FLOOR.getTime());
    expect(f.prevFrom.getTime()).toBeGreaterThanOrEqual(ANALYTICS_DATE_FLOOR.getTime());
    for (const d of [f.from, f.to, f.prevFrom, f.prevTo]) {
      expect(ymd(d)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(d.toISOString().startsWith("-")).toBe(false);
    }
  });

  it("never produces year 0", () => {
    const f = parseSpecFilters({ range: "custom", from: "0000-01-01" }, NOW);
    expect(f.from.getUTCFullYear()).toBe(2020);
    expect(f.prevFrom.getUTCFullYear()).toBeGreaterThanOrEqual(2020);
  });

  it("keeps the comparison window above the floor for a far-future end date", () => {
    const f = parseSpecFilters({ range: "custom", from: "2026-07-18", to: "9999-12-31" }, NOW);
    expect(f.prevFrom.getTime()).toBe(ANALYTICS_DATE_FLOOR.getTime());
    expect(f.prevTo).toEqual(f.from);
  });

  it("leaves an ordinary custom range and the presets exactly as before", () => {
    const f = parseSpecFilters({ range: "custom", from: "2026-11-01", to: "2026-11-30" }, NOW);
    expect(f.from.toISOString()).toBe("2026-11-01T00:00:00.000Z");
    expect(f.to.toISOString()).toBe("2026-11-30T23:59:59.999Z");
    expect(f.prevTo).toEqual(f.from);
    expect(f.prevTo.getTime() - f.prevFrom.getTime()).toBe(f.to.getTime() - f.from.getTime());

    const p = parseSpecFilters({}, NOW);
    expect(p.preset).toBe("30d");
    expect(p.from.toISOString()).toBe("2026-11-05T10:00:00.000Z");
    expect(p.prevFrom.toISOString()).toBe("2026-10-06T10:00:00.000Z");
    expect(p.to).toBe(NOW);
  });
});

const ep = (
  id: string,
  number: number,
  extra: Record<string, unknown> = {},
) => ({
  id,
  number,
  title: `Ep ${number}`,
  durationSeconds: 600,
  releasedAt: null,
  branchOfEpisodeId: null,
  seasonNumber: 1,
  showId: "show-a",
  showTitle: "Show A",
  showSlug: "show-a",
  ...extra,
});

describe("loadReleaseStats — a branch is not a release", () => {
  it("filters branches in SQL and never pairs one that slips through", async () => {
    h.results.set(EPISODES_KEY, [
      ep("e1", 1),
      ep("e2", 2, { releasedAt: new Date("2026-11-20T00:00:00Z") }),
      // a branch row (as if the SQL filter were missing) carrying a stamp
      ep("b901", 901, {
        branchOfEpisodeId: "e1",
        releasedAt: new Date("2026-11-25T00:00:00Z"),
      }),
    ]);
    h.results.set(CELLS_KEY, [
      { country: "MX", source: "tiktok", finishers: 4, returned: 1 },
    ]);

    const stats = await loadReleaseStats();

    const epsQuery = h.log.find((q) => q.key === EPISODES_KEY);
    expect(render(epsQuery?.where)).toContain('"episodes"."branch_of_episode_id" is null');
    expect(stats.pairs.map((p) => `${p.prevEpisodeId}→${p.nextEpisodeId}`)).toEqual([
      "e1→e2",
    ]);
    expect(stats.pairs[0]).toMatchObject({
      totalFinishers: 4,
      totalReturned: 1,
      cells: [{ country: "MX", source: "tiktok", finishers: 4, returned: 1 }],
    });
  });
});

describe("loadSpecGeo — counts travel with the rates", () => {
  it("carries started/finished and the release counts next to each percentage", async () => {
    h.results.set("visitor_days:country,n", [
      { country: "MX", n: 3 },
      { country: null, n: 1 },
    ]);
    h.results.set("users:country,n", [
      { country: "MX", n: 2 },
      { country: null, n: 4 },
    ]);
    h.results.set("watch_progress:country,finished,started", [
      { country: "MX", started: 3, finished: 1 },
    ]);
    h.results.set(EPISODES_KEY, [
      ep("e1", 1),
      ep("e2", 2, { releasedAt: new Date("2026-11-20T00:00:00Z") }),
    ]);
    h.results.set(CELLS_KEY, [
      { country: "MX", source: "tiktok", finishers: 4, returned: 1 },
      { country: "MX", source: "ig", finishers: 2, returned: 2 },
    ]);

    const geo = await loadSpecGeo(parseSpecFilters({ src: "tiktok" }, NOW));

    const mx = geo.rows.find((r) => r.country === "MX");
    expect(mx).toMatchObject({
      visits: 3,
      registrations: 2,
      started: 3,
      finished: 1,
      // the source lens applies to the release cells: only tiktok's 4/1
      rrFinishers: 4,
      rrReturned: 1,
      releaseRetention: 25,
    });
    expect(mx?.completionRate).toBeCloseTo(33.33, 1);
    // the unknown-country row: registrations without a web visit
    expect(geo.rows.find((r) => r.country === "")).toMatchObject({
      visits: 1,
      registrations: 4,
      started: 0,
      finished: 0,
      rrFinishers: 0,
      completionRate: null,
      releaseRetention: null,
    });
    expect(geo.mapData).toEqual({ MX: 2 });
  });
});

describe("loadSourceGeoMatrix — the deep-watch count", () => {
  it("keeps the count of deep-watchers behind each cell's rate", async () => {
    h.results.set("visitor_days:country,n,source", [
      { source: "tiktok", country: "MX", n: 10 },
      { source: null, country: "US", n: 4 },
    ]);
    h.results.set("users:country,deep,regs,source", [
      { source: "tiktok", country: "MX", regs: 6, deep: 3 },
    ]);
    const m = await loadSourceGeoMatrix(parseSpecFilters({}, NOW));
    expect(m.countries).toEqual(["MX", "US"]);
    expect(m.cells.find((c) => c.source === "tiktok" && c.country === "MX")).toMatchObject({
      visits: 10,
      registrations: 6,
      deepWatchers: 3,
      deepWatch: 50,
      regConversion: 60,
    });
    // a null source falls into "direct", with no registrations yet
    expect(m.cells.find((c) => c.source === "direct" && c.country === "US")).toMatchObject({
      visits: 4,
      registrations: 0,
      deepWatchers: 0,
      deepWatch: null,
    });
  });
});

// Each block prints «Учитывает: …; не учитывает: …» from BLOCK_FILTER_SCOPE.
// That line is a claim about these loaders, so it is checked against the SQL
// they actually send: run a loader with a source and a country set, and see
// whether either value reaches any WHERE. Covers the blocks whose filters
// live in SQL; the KPI / pulse / release / watch-time blocks filter partly in
// JS or through raw SQL and are not bound here.
describe("BLOCK_FILTER_SCOPE matches what the loaders filter by", () => {
  const SOURCE = "tiktok";
  const COUNTRY = "ZZ";
  const filtered = () => parseSpecFilters({ src: SOURCE, geo: COUNTRY }, NOW);
  const sentParams = () =>
    h.log.flatMap((q) =>
      q.where ? new PgDialect().sqlToQuery(q.where as SQL).params : [],
    );

  const cases = [
    ["funnel", () => loadSpecFunnel(filtered())],
    ["geo", () => loadSpecGeo(filtered())],
    ["matrix", () => loadSourceGeoMatrix(filtered())],
    ["content", () => loadContentTable(filtered())],
  ] as const;

  it.each(cases)("%s", async (block, run) => {
    await run();
    const params = sentParams();
    // the period always reaches SQL, so a "not applied" below is not vacuous
    expect(params.some((p) => p instanceof Date || typeof p === "string")).toBe(true);
    const scope = BLOCK_FILTER_SCOPE[block];
    expect(params.includes(SOURCE), `${block} source`).toBe(scope.source);
    expect(params.includes(COUNTRY), `${block} country`).toBe(scope.country);
  });
});
