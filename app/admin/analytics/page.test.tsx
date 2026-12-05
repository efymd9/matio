import { Suspense, type ReactNode } from "react";
import Link from "next/link";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ru } from "@/lib/i18n/admin-dictionaries";

// /admin/analytics, the retention dashboard (#512). The tree is resolved the
// way the RSC renderer would (lib/test-support/server-tree) with every loader
// mocked, and inspected for what the owner actually reads: one error
// boundary per block, a country list that cannot take the page down, plain
// Russian labels, small samples shown as fractions, "no data" never shown as
// a percentage, and every block saying which filters it honours.

vi.mock("server-only", () => ({}));
vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/lib/i18n/admin-server", async () => {
  const dicts = await import("@/lib/i18n/admin-dictionaries");
  return { getAdminDict: async () => ({ locale: "ru", t: dicts.ru }) };
});

const h = vi.hoisted(() => ({
  payments: false,
  countries: (async () => ["MX", "US"]) as () => Promise<string[]>,
  kpis: null as unknown,
  pulse: null as unknown,
  funnel: null as unknown,
  geo: null as unknown,
  matrix: null as unknown,
  content: [] as unknown[],
  widget: null as unknown,
  curve: null as unknown,
  release: { pairs: [] } as unknown,
}));

vi.mock("@/lib/free-mode", () => ({ paymentsEnabled: () => h.payments }));
vi.mock("./legacy-dashboard", () => ({ LegacyDashboard: () => "legacy" }));
vi.mock("@/lib/admin-analytics-v2", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/admin-analytics-v2")>()),
  loadCountryOptions: () => h.countries(),
  loadSpecKpis: async () => h.kpis,
  loadPulse: async () => h.pulse,
  loadSpecFunnel: async () => h.funnel,
  loadSpecGeo: async () => h.geo,
  loadSourceGeoMatrix: async () => h.matrix,
  loadContentTable: async () => h.content,
  loadWatchTimeWidget: async () => h.widget,
  loadRetentionCurve: async () => h.curve,
  loadReleaseStats: async () => h.release,
}));

import { expandTree, elements, texts, type AnyElement } from "@/lib/test-support/server-tree";
import BlockErrorBoundary from "@/components/admin/block-error-boundary";
import {
  SpecAnalyticsFilters,
  SpecFiltersProvider,
  SpecPendingRegion,
  SpecWindowToggle,
} from "@/components/admin/spec-filters";
import AnalyticsPage, { generateMetadata } from "./page";

const ts = ru.analyticsSpec;
const STOP = new Set<unknown>([
  Link,
  BlockErrorBoundary,
  SpecAnalyticsFilters,
  SpecFiltersProvider,
  SpecPendingRegion,
  SpecWindowToggle,
]);

const NOW = new Date("2026-12-05T10:00:00.000Z");

async function page(sp: Record<string, string> = {}) {
  return expandTree(AnalyticsPage({ searchParams: Promise.resolve(sp) }), STOP);
}
const allText = (tree: ReactNode) => texts(tree).join(" ");
const byType = (tree: ReactNode, type: unknown) =>
  elements(tree).filter((el) => el.type === type);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  h.payments = false;
  h.countries = async () => ["MX", "US"];
  h.kpis = {
    visits: { current: 1234, previous: 1000 },
    registrations: { current: 10, previous: 8, conversion: 0.81 },
    northStar: { current: 40, previous: 50, newUsers: 10, deepWatchers: 4 },
    // nothing released this period: "no data", never "0%" with a red ▼
    releaseRetention: { current: null, previous: 40, finishers: 0, returned: 0 },
  };
  h.pulse = {
    points: [
      { day: "2026-12-03", wau: 2, newUsers: 1, returning: 1, lost: 0 },
      { day: "2026-12-04", wau: 3, newUsers: 1, returning: 2, lost: 1 },
    ],
    windowDays: 7,
    netToday: { new: 1, lost: 1 },
    netWeek: { new: 2, lost: 1 },
    releases: [],
  };
  h.funnel = {
    cohort: 20,
    landedHome: 5,
    showViewed: 10,
    wallSeen: 6,
    registered: 3,
    started: 2,
    d25: 2,
    d50: 1,
    d80: 1,
    d100: 0,
  };
  h.geo = {
    mapData: { MX: 2 },
    rows: [
      {
        country: "MX",
        visits: 30,
        registrations: 2,
        completionRate: 50,
        releaseRetention: 100,
        started: 10,
        finished: 5,
        rrFinishers: 1,
        rrReturned: 1,
      },
      {
        country: "",
        visits: 1,
        registrations: 4,
        completionRate: null,
        releaseRetention: null,
        started: 0,
        finished: 0,
        rrFinishers: 0,
        rrReturned: 0,
      },
    ],
  };
  h.matrix = {
    countries: ["MX"],
    cells: [
      { source: "tiktok", country: "MX", visits: 50, registrations: 6, regConversion: 12, deepWatch: 50, deepWatchers: 3 },
      { source: "direct", country: "MX", visits: 3, registrations: 1, regConversion: 33.3, deepWatch: 100, deepWatchers: 1 },
    ],
  };
  h.content = [
    {
      episodeId: "0192f6c1-6d7e-4c3a-9f00-123456789abc",
      showId: "s1",
      showTitle: "Show A",
      showSlug: "show-a",
      seasonNumber: 1,
      episodeNumber: 1,
      title: "Pilot",
      durationSeconds: 600,
      starts: 3,
      finished: 2,
      completionRate: 66.7,
      avgWatchedPct: 70,
      rewatchers: 1,
    },
  ];
  h.widget = { totalWatchedSeconds: 36000, viewerDays: 1500, avgPerViewerDay: 24 };
  h.curve = {
    episodeId: "0192f6c1-6d7e-4c3a-9f00-123456789abc",
    title: "Pilot",
    showTitle: "Show A",
    episodeNumber: 1,
    seasonNumber: 1,
    durationSeconds: 30,
    bucketSeconds: 10,
    buckets: [
      { bucket: 0, views: 10 },
      { bucket: 1, views: 5 },
      { bucket: 2, views: 2 },
    ],
  };
  h.release = { pairs: [] };
});

describe("/admin/analytics — page shell", () => {
  it("titles the tab from the dictionary", async () => {
    expect(await generateMetadata()).toEqual({ title: ru.pageTitle.analytics });
  });

  it("hands paid mode's ?view=legacy to the legacy dashboard", async () => {
    h.payments = true;
    const tree = await page({ view: "legacy" });
    expect(tree).toBe("legacy");
  });

  it("wraps every block in its own error boundary around its own Suspense", async () => {
    const tree = await page();
    const boundaries = byType(tree, BlockErrorBoundary);
    expect(boundaries.map((b) => b.props.title)).toEqual([
      ts.kpiRowTitle,
      ts.sectionPulse,
      ts.sectionFunnel,
      ts.sectionGeo,
      ts.sectionMatrix,
      ts.sectionContent,
      ts.sectionRelease,
    ]);
    for (const b of boundaries) {
      expect(b.props.message).toBe(ts.blockError);
      expect(b.props.retryLabel).toBe(ts.blockRetry);
      expect((b.props.children as AnyElement).type).toBe(Suspense);
    }
    // ... and all of them inside the region that dims while filters refetch
    const region = byType(tree, SpecPendingRegion)[0];
    expect(byType(region, BlockErrorBoundary)).toHaveLength(7);
  });

  it("keeps the page standing when the country list fails", async () => {
    h.countries = async () => {
      throw new Error("visitors: statement timeout");
    };
    const tree = await page();
    const bar = byType(tree, SpecAnalyticsFilters)[0];
    expect(bar.props.countries).toEqual([]);
    expect(byType(tree, BlockErrorBoundary)).toHaveLength(7);
  });

  it("summarises the selection in plain Russian: dates, source label, country name", async () => {
    const tree = await page({ src: "direct", geo: "mx" });
    const header = allText(tree);
    expect(header).toMatch(/5 нояб\. 2026 г\. — 5 дек\. 2026 г\. · Прямые заходы · Мексика/u);
    expect(header).not.toContain("· direct");
    const bar = byType(tree, SpecAnalyticsFilters)[0];
    expect(bar.props.countryNames).toEqual({ MX: "Мексика", US: expect.stringMatching(/Штаты/u) });
  });
});

describe("/admin/analytics — blocks", () => {
  it("formats KPI numbers in Russian, adds a 'what it counts' line, and draws no chip for 'no data'", async () => {
    const all = allText(await page());
    expect(all).toMatch(/1\s234/u);
    expect(all).toContain(ts.kpiVisitsHint);
    expect(all).toContain(ts.kpiReleaseRetentionHint);
    // northStar 50 → 40 is −10 percentage points, not "▼ 20%"
    expect(all).toMatch(/10 п\.п\./u);
    // the release tile: value "—", then straight to its sub line — no chip
    expect(all).toContain(`${ts.kpiReleaseRetention} — ${ts.kpiReleaseRetentionSub(0, 0)}`);
    expect(all).toContain(ts.kpiNorthStarSub(4, 10));
  });

  it("says which filters each block honours", async () => {
    const all = allText(await page());
    expect(all).toContain("Учитывает: период; не учитывает: источник · страну");
    expect(all).toContain("Учитывает: источник · страну; не учитывает: период");
    expect(all).toContain(ts.widgetScope);
  });

  it("shows a tiny sample as a fraction and explains the unknown-country row", async () => {
    const tree = await page();
    const all = allText(tree);
    // MX release: 1 of 1 finisher — a fraction, not an authoritative "100%"
    expect(all).toContain(ts.smallSampleTitle(1, 1));
    expect(all).toContain("1/1");
    // unknown row: 4 registrations from 1 visit
    expect(all).toContain("4/1");
    expect(all).toContain(ts.geoUnknownNote);
    expect(all).toContain(ts.smallSampleNote(5));
    expect(all).toContain(ts.geoUnknown);
  });

  it("only heats a matrix cell with enough registrations", async () => {
    const tree = await page();
    const heated = elements(tree).filter(
      (el) => el.type === "td" && (el.props.style as { background?: string } | undefined)?.background,
    );
    expect(heated).toHaveLength(1);
    expect(String(heated[0].props.title)).toContain("TikTok · Мексика");
    const all = allText(tree);
    expect(all).toContain("Прямые заходы");
    expect(all).not.toContain("Direct");
  });

  it("names the charts for a screen reader", async () => {
    const tree = await page();
    const labelled = elements(tree)
      .map((el) => el.props["aria-label"])
      .filter((v): v is string => typeof v === "string");
    expect(labelled).toContain(ts.pulseAria("3 дек.", "4 дек.", 3, "4 дек.", 2, 1));
    expect(labelled).toContain(ts.curveAria(10, "50 %".replace(" ", " "), "20 %".replace(" ", " ")));
    expect(labelled).toContain(ts.durationPlotAria(1));
    expect(labelled).toContain(ts.worldMapAria(ts.worldMapTitle, 1));
  });

  it("offers a reset when a filter may be why a block is empty", async () => {
    h.funnel = { ...(h.funnel as object), cohort: 0 };
    const tree = await page({ geo: "MX" });
    const resets = byType(tree, Link).filter((l) => l.props.href === "/admin/analytics");
    expect(resets.length).toBeGreaterThan(0);
    expect(allText(tree)).toContain(ts.freshNote);
  });

  it("dates block 7's releases in the admin locale", async () => {
    h.release = {
      pairs: [
        {
          showId: "s1",
          showTitle: "Show A",
          showSlug: "show-a",
          prevEpisodeId: "e1",
          prevEpisodeNumber: 1,
          prevSeasonNumber: 1,
          nextEpisodeId: "e2",
          nextEpisodeNumber: 2,
          nextSeasonNumber: 1,
          nextTitle: "Second",
          release: new Date("2026-11-20T00:00:00Z"),
          cells: [{ country: "MX", source: "tiktok", finishers: 8, returned: 2 }],
          totalFinishers: 8,
          totalReturned: 2,
        },
      ],
    };
    const all = allText(await page());
    expect(all).toMatch(/Second\s+· 20 нояб\. 2026 г\./u);
    expect(all).toMatch(/25\s% \(2\/8\)/u);
  });
});
