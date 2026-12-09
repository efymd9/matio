import { describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";

vi.mock("server-only", () => ({}));
// The database is a recorder (the admin-analytics-v2.test.ts pattern): every
// awaited query is logged with its table, selected field names and WHERE, and
// answered by `h.answer` — one row of nothing unless a test says otherwise.
type RecordedQuery = { table: string; fields: string; where: unknown };
const h = vi.hoisted(() => ({
  log: [] as RecordedQuery[],
  answer: (() => [{}]) as (q: RecordedQuery) => unknown[],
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
    const rec = { table: "", fields: Object.keys(fields).sort().join(","), where: undefined as unknown };
    const c: Record<string, unknown> = {};
    for (const m of ["innerJoin", "leftJoin", "groupBy", "orderBy", "limit", "having", "$dynamic"]) {
      c[m] = () => c;
    }
    c.from = (t: Parameters<typeof tableName>[0]) => {
      try {
        rec.table = tableName(t);
      } catch {
        rec.table = "(subquery)";
      }
      return c;
    };
    c.where = (w: unknown) => {
      rec.where = w;
      return c;
    };
    c.as = (name: string) => subquery(name);
    c.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => {
      h.log.push({ ...rec });
      return Promise.resolve(h.answer(rec)).then(res, rej);
    };
    return c;
  };
  return {
    db: {
      select: (fields: Record<string, unknown>) => chain(fields),
      selectDistinct: (fields: Record<string, unknown>) => chain(fields),
      execute: async () => [],
    },
  };
});

import type { SQL } from "drizzle-orm";
import {
  liveSubscriptionConds,
  loadDashboard,
  mergeCampaignRows,
  MONTHLY_PRICE,
  parseFilters,
} from "./admin-analytics";
import { ANALYTICS_DATE_FLOOR } from "./admin-analytics-rules";

// The legacy (paid-mode) dashboard's data layer. #512 pinned: MRR is priced
// at the plan's real $25 (it was a pasted 38 — a 52% overstatement), the
// active snapshot only counts subscriptions whose period has not ended, and
// a custom range can never send a negative year to SQL.

const NOW = new Date("2026-12-05T10:00:00.000Z");

describe("MRR price", () => {
  it("is the $25 membership price, not the retired $38", () => {
    expect(MONTHLY_PRICE).toBe(25);
  });

  it("prices each campaign's paying subscriptions at it", () => {
    const rows = mergeCampaignRows(
      [{ source: "tiktok", medium: "social", campaign: "launch", n: 40 }],
      [{ source: "tiktok", medium: "social", campaign: "launch", n: 5 }],
      [
        { source: "tiktok", medium: "social", campaign: "launch", n: 3, paying: 2 },
        // a row without `paying` falls back to its count
        { source: "ig", medium: "social", campaign: "reel", n: 1 },
      ],
    );
    const launch = rows.find((r) => r.campaign === "launch");
    expect(launch).toMatchObject({ trials: 40, signups: 5, activeSubs: 3, mrr: 50 });
    expect(rows.find((r) => r.campaign === "reel")).toMatchObject({ activeSubs: 1, mrr: 25 });
    // sorted by MRR, highest first
    expect(rows[0].campaign).toBe("launch");
  });

  it("prices each tier at its own list price, summed in cents (#537)", () => {
    const rows = mergeCampaignRows(
      [],
      [],
      [
        { source: "yt", medium: "video", campaign: "mix", n: 2, paying: 2, tier: "standard" },
        { source: "yt", medium: "video", campaign: "mix", n: 1, paying: 1, tier: "superfan" },
      ],
    );
    // 2 × 14.99 + 49 — exact, no float drift from adding 14.99 twice
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ activeSubs: 3, mrr: 78.98 });
  });
});

describe("live subscription snapshot", () => {
  it("requires a current period that has not ended yet", () => {
    const [cond] = liveSubscriptionConds(NOW);
    const q = new PgDialect().sqlToQuery(cond);
    expect(q.sql).toBe('"subscriptions"."current_period_end" > $1');
    expect(q.params).toEqual([NOW.toISOString()]);
  });
});

describe("loadDashboard — the subscription snapshots", () => {
  const render = (where: unknown) => new PgDialect().sqlToQuery(where as SQL);
  const isActiveSnapshot = (q: { table: string; fields: string; where: unknown }) =>
    q.table === "subscriptions" &&
    q.fields === "n,tier" &&
    q.where !== undefined &&
    /"status" = \$1 and "subscriptions"\."current_period_end" > \$2\)$/.test(render(q.where).sql);

  it("count only subscriptions whose period has not ended, and price MRR from that count", async () => {
    h.log = [];
    h.answer = (q) => (isActiveSnapshot(q) ? [{ tier: "premium", n: 4 }] : [{}]);
    const before = Date.now();

    const d = await loadDashboard(parseFilters({}, NOW), true);

    const snapshots = h.log
      .filter(
        (q) =>
          q.table === "subscriptions" &&
          (q.fields === "n" || q.fields === "n,tier") &&
          q.where !== undefined,
      )
      .map((q) => render(q.where))
      .filter((q) => q.sql.includes('"current_period_end" >'));
    // Exactly the two snapshots — active, and every access-granting status —
    // carry the period bound; the in-range flow counts (new subs,
    // cancellations) are about a moment in the past and do not.
    expect(snapshots.map((q) => q.sql)).toEqual([
      '("subscriptions"."status" = $1 and "subscriptions"."current_period_end" > $2)',
      '("subscriptions"."status" IN (\'active\',\'trialing\',\'past_due\') and "subscriptions"."current_period_end" > $1)',
    ]);
    // One clock for both, read at load time.
    const clocks = snapshots.map((q) => String(q.params[q.params.length - 1]));
    expect(clocks[0]).toBe(clocks[1]);
    expect(new Date(clocks[0]).getTime()).toBeGreaterThanOrEqual(before);
    expect(d.kpis.activeSubs).toBe(4);
    expect(d.kpis.mrr).toBe(100);
  });

  it("prices the active snapshot per tier (#537)", async () => {
    h.log = [];
    h.answer = (q) =>
      isActiveSnapshot(q)
        ? [
            { tier: "premium", n: 3 },
            { tier: "superfan", n: 1 },
          ]
        : [{}];

    const d = await loadDashboard(parseFilters({}, NOW), true);

    expect(d.kpis.activeSubs).toBe(4);
    expect(d.kpis.mrr).toBe(124);
  });

  it("leaves an ended access-granting row out of the status donut on the snapshots' clock", async () => {
    h.log = [];
    h.answer = () => [{}];

    // "all" — the Subs filter adds no status bound of its own here.
    await loadDashboard(parseFilters({ status: "all" }, NOW), true);

    const subs = h.log.filter((q) => q.table === "subscriptions" && q.where !== undefined);
    const donut = subs.filter((q) => q.fields === "n,status").map((q) => render(q.where));
    expect(donut).toHaveLength(1);
    // A non-granting row (canceled, incomplete…) still shows whatever its
    // period; a granting one only while its period runs — the KPI's rule, so
    // a row left 'active' by a lost deletion webhook is in neither.
    expect(donut[0].sql).toBe(
      '("subscriptions"."status" not in ($1, $2, $3) or "subscriptions"."current_period_end" > $4)',
    );
    expect(donut[0].params.slice(0, 3)).toEqual(["active", "trialing", "past_due"]);
    const snapshotClock = subs
      .filter((q) => q.fields === "n")
      .map((q) => render(q.where))
      .find((q) => q.sql.includes('"current_period_end" >'))!;
    expect(donut[0].params[3]).toBe(snapshotClock.params[snapshotClock.params.length - 1]);
  });

  it("keeps the Subs filter on the donut next to the period rule", async () => {
    h.log = [];
    h.answer = () => [{}];

    await loadDashboard(parseFilters({ status: "active" }, NOW), true);

    const donut = h.log
      .filter((q) => q.table === "subscriptions" && q.fields === "n,status")
      .map((q) => render(q.where));
    expect(donut.map((q) => q.sql)).toEqual([
      '("subscriptions"."status" in ($1) and ("subscriptions"."status" not in ($2, $3, $4) or "subscriptions"."current_period_end" > $5))',
    ]);
  });

  it("runs neither snapshot while payments are off", async () => {
    h.log = [];
    h.answer = () => [{}];

    const d = await loadDashboard(parseFilters({}, NOW), false);

    expect(
      h.log.some(
        (q) => q.where !== undefined && render(q.where).sql.includes('"current_period_end" >'),
      ),
    ).toBe(false);
    expect(d.kpis.activeSubs).toBe(0);
    expect(d.kpis.mrr).toBe(0);
  });
});

describe("parseFilters — date bounds", () => {
  it("clamps a half-typed custom year to the floor and keeps the comparison window positive", () => {
    const f = parseFilters({ range: "custom", from: "0002-11-04", to: "2026-12-04" }, NOW);
    expect(f.preset).toBe("custom");
    expect(f.customFrom).toBe("0002-11-04");
    expect(f.from.getTime()).toBe(ANALYTICS_DATE_FLOOR.getTime());
    expect(f.prevFrom?.toISOString()).toMatch(/^\d{4}-/);
    expect(f.prevFrom!.getTime()).toBeGreaterThanOrEqual(ANALYTICS_DATE_FLOOR.getTime());
  });

  it("floors the comparison window of a far-future end date", () => {
    const f = parseFilters({ range: "custom", from: "2026-07-18", to: "9999-12-31" }, NOW);
    expect(f.prevFrom?.getTime()).toBe(ANALYTICS_DATE_FLOOR.getTime());
    expect(f.prevTo).toEqual(f.from);
  });

  it("keeps the presets' windows, and none for all-time", () => {
    const f = parseFilters({ range: "7d" }, NOW);
    expect(f.from.toISOString()).toBe("2026-11-28T10:00:00.000Z");
    expect(f.prevFrom?.toISOString()).toBe("2026-11-21T10:00:00.000Z");
    expect(f.prevTo).toEqual(f.from);
    const all = parseFilters({ range: "all" }, NOW);
    expect(all.from.getTime()).toBe(ANALYTICS_DATE_FLOOR.getTime());
    expect(all.prevFrom).toBeNull();
  });
});
