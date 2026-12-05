import Link from "next/link";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ru } from "@/lib/i18n/admin-dictionaries";

// The legacy (paid-mode) dashboard, /admin/analytics?view=legacy — the
// admin's only revenue view. #512: MRR is priced at the plan's real $25
// (it was a pasted $38 — 52% too high), the tile's subtitle names the price
// it multiplies by, and numbers/dates follow the admin locale.

vi.mock("server-only", () => ({}));
vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/lib/i18n/admin-server", async () => {
  const dicts = await import("@/lib/i18n/admin-dictionaries");
  return { getAdminDict: async () => ({ locale: "ru", t: dicts.ru }) };
});

const h = vi.hoisted(() => ({ dashboard: null as unknown }));
vi.mock("@/lib/free-mode", () => ({
  paymentsEnabled: () => true,
  signupRequired: () => false,
}));
vi.mock("@/lib/mux-data", () => ({
  muxTimeframeForDays: () => ({ timeframe: "30:days", clamped: false }),
  getMuxData: async () => ({
    status: "ok",
    summary: { watchTimeMs: 7_200_000, views: 1234, uniqueViewers: 56 },
    byShow: [{ show: "Show A", views: 1234, watchTimeMs: 7_200_000 }],
  }),
}));
vi.mock("@/lib/posthog-query", () => ({
  signupFunnelWindow: (from: Date, to: Date) => ({ from, to }),
  getSignupFunnelStats: async () => ({ status: "not_configured" }),
}));
vi.mock("@/lib/admin-analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/admin-analytics")>()),
  loadDashboard: async () => h.dashboard,
  loadEpisodeFunnels: async () => [],
  loadFreeShowDepth: async () => [],
  loadSignupFunnelDb: async () => ({ signups: 0, watchers: 0 }),
  loadTrackedLinks: async () => [
    {
      id: "l1",
      name: "Reel",
      source: "ig",
      medium: "social",
      campaign: "reel",
      targetPath: "/",
      url: "https://matio.tv/?utm_source=ig",
      sessions: 1500,
      played: 0,
      signups: 0,
      allTimeSessions: 2500,
    },
  ],
}));

import { elements, expandTree, texts } from "@/lib/test-support/server-tree";
import { AnalyticsFilters } from "@/components/admin/analytics-filters";
import { TimeSeriesChart } from "@/components/admin/time-series-chart";
import { CopyButton } from "@/components/admin/copy-button";
import { LegacyDashboard } from "./legacy-dashboard";

const ta = ru.analytics;
const NOW = new Date("2026-12-05T10:00:00.000Z");

const kpis = {
  signups: { value: 1200, prev: 1000 },
  trialPreviews: { value: 0, prev: 0 },
  conversions: { value: 0, prev: 0 },
  newSubs: { value: 4, prev: 2 },
  guestSignups: { value: 0, prev: 0 },
  activeSubs: 4,
  servicedSubs: 5,
  mrr: 100,
  cancellations: { value: 1, prev: 0 },
  conversionRate: 12.5,
  conversionStarted: 8,
  conversionConverted: 1,
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  h.dashboard = {
    kpis,
    showsList: [],
    channelOptions: ["(direct)"],
    campaignOptions: ["(direct)"],
    series: [],
    free: { sessions: { value: 0, prev: 0 }, played: { value: 0, prev: 0 }, engaged2: { value: 0, prev: 0 }, engaged3: 0, avgDepth: 0, viewers: 0 },
    funnel: { previews: 0, played: 0, nearCap: 0, converted: 0, avgDepth: 0 },
    statusMix: [{ status: "active", n: 4 }],
    campaign: [
      {
        source: "tiktok",
        medium: "social",
        campaign: "launch",
        trials: 1500,
        walled: 0,
        signups: 3,
        activeSubs: 2,
        mrr: 50,
        viewers: 0,
        played: 0,
        deep: 0,
        depthSum: 0,
      },
    ],
    depthHistogram: [],
    engagement: { completionRate: 0, avgPctWatched: 0, avgMinPerViewer: 0, distinctViewers: 0, completedRows: 0, watchRows: 2000 },
    topShows: [],
    sources: [],
  };
});

describe("legacy dashboard", () => {
  it("shows MRR at the real $25 price and says so in the subtitle", async () => {
    const all = texts(
      await expandTree(
        LegacyDashboard({ searchParams: Promise.resolve({ view: "legacy" }) }),
        new Set([Link, AnalyticsFilters, TimeSeriesChart, CopyButton]),
      ),
    ).join(" ");
    expect(all).toContain("$100");
    expect(all).toContain(ta.kpiActiveSub(4, 25));
    expect(all).toContain("× $25");
    expect(all).not.toContain("$38");
    // the per-campaign new MRR column ("$" and the number are two text nodes)
    expect(all).toMatch(/\$\s*50\b/);
  });

  it("lists the most-watched shows in minutes, with viewers and the completion share", async () => {
    (h.dashboard as { topShows: unknown[] }).topShows = [
      { title: "Show A", slug: "show-a", seconds: 90_000, viewers: 3, completed: 1, plays: 4 },
      { title: "Show B", slug: "show-b", seconds: 600, viewers: 1, completed: 0, plays: 0 },
    ];
    const tree = await expandTree(
      LegacyDashboard({ searchParams: Promise.resolve({ view: "legacy" }) }),
      new Set([Link, AnalyticsFilters, TimeSeriesChart, CopyButton]),
    );
    const all = texts(tree).join(" ");

    // 90 000 s = 1 500 min, grouped the Russian way.
    expect(all).toMatch(/1\s500 мин/u);
    expect(all).toContain("10 мин");
    expect(all).toContain(ta.topShowsRowSub(3, 25));
    // Nothing played: 0 %, never a division by zero.
    expect(all).toContain(ta.topShowsRowSub(1, 0));
    const links = elements(tree).filter((el) => el.type === Link).map((el) => el.props.href);
    expect(links).toContain("/shows/show-a");
  });

  it("formats numbers and dates in the admin locale", async () => {
    const all = texts(
      await expandTree(
        LegacyDashboard({ searchParams: Promise.resolve({ view: "legacy" }) }),
        new Set([Link, AnalyticsFilters, TimeSeriesChart, CopyButton]),
      ),
    ).join(" ");
    expect(all).toMatch(/1\s200/u); // signups
    expect(all).not.toContain("1,200");
    expect(all).toMatch(/2\s500/u); // tracked link all-time
    expect(all).toMatch(/1\s500/u); // campaign sessions
    expect(all).toMatch(/12,5\s%/u); // trial → paid
    expect(all).toContain("5 нояб. 2026 г. → 5 дек. 2026 г.");
    expect(all).toContain("120 мин"); // Mux watch time, minutes
    expect(all).toContain("2,0 ч"); // Russian decimals, not "2.0"
    expect(all).toMatch(/0,1\s%/u); // campaign sessions → subs, 2 of 1 500
  });
});
