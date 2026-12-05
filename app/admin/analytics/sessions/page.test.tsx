import Link from "next/link";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ru } from "@/lib/i18n/admin-dictionaries";

// /admin/analytics/sessions (#512). Since #466 PostHog holds no email, so a
// signed-in visit is recognised by its Clerk id — the row must read
// «Вошёл в аккаунт» (with a short id), never «Аноним», and never show an
// address. Times, ages and country names follow the admin locale.

vi.mock("server-only", () => ({}));
vi.mock("@/lib/i18n/admin-server", async () => {
  const dicts = await import("@/lib/i18n/admin-dictionaries");
  return { getAdminDict: async () => ({ locale: "ru", t: dicts.ru }) };
});
vi.mock("@/lib/free-mode", () => ({ paymentsEnabled: () => false }));

const h = vi.hoisted(() => ({ result: null as unknown }));
vi.mock("@/lib/posthog-sessions", () => ({
  SESSIONS_MAX_LIMIT: 400,
  parseSessionsParams: () => ({ limit: 50 }),
  loadRecentSessions: async () => h.result,
  sessionReplayUrl: (id: string) => `https://eu.posthog.com/project/123/replay/${id}`,
}));

import { expandTree, elements, texts } from "@/lib/test-support/server-tree";
import SessionsPage, { generateMetadata } from "./page";

const td = ru.analyticsSessions;
const NOW = Date.parse("2026-12-05T10:10:00.000Z");

const session = (id: string, userId: string | null) => ({
  id,
  startedAt: "2026-12-05T10:00:00.000Z",
  endedAt: "2026-12-05T10:05:00.000Z",
  eventCount: 2,
  pageviews: 1,
  country: "MX",
  device: "Mobile",
  userId,
  referrer: null,
  utmSource: null,
  utmCampaign: null,
  paths: ["/"],
  hasReplay: true,
  events: [
    {
      event: "$pageview",
      ts: "2026-12-05T10:00:03.000Z",
      path: "/",
      showSlug: null,
      episodeNumber: null,
      mode: null,
      auth: null,
    },
  ],
  exitPath: "/",
  hiddenEvents: 1,
});

const page = async () =>
  expandTree(SessionsPage({ searchParams: Promise.resolve({}) }), new Set([Link]));

beforeEach(() => {
  h.result = {
    status: "ok",
    now: NOW,
    sessions: [
      session("0192f6c1-6d7e-7c3a-9f00-123456789abc", "user_2abcdefghijklmn"),
      session("0192f6c1-6d7e-7c3a-9f00-123456789abd", null),
    ],
  };
});

describe("/admin/analytics/sessions", () => {
  it("titles the tab from the dictionary", async () => {
    expect(await generateMetadata()).toEqual({ title: ru.pageTitle.sessions });
  });

  it("labels a signed-in session as such, with a short id and no address", async () => {
    const tree = await page();
    const all = texts(tree).join(" ");
    expect(all).toContain(td.signedIn);
    expect(all).toContain("user_2abcdef…");
    expect(all).toContain(td.anonymous);
    expect(all).not.toContain("@");
    const idEl = elements(tree).find((el) => el.props.title === td.signedInTitle("user_2abcdefghijklmn"));
    expect(idEl).toBeDefined();
  });

  it("names the country and dates the event in the admin locale", async () => {
    const all = texts(await page()).join(" ");
    expect(all).toContain("Мексика");
    expect(all).toContain("10:00:03");
    expect(all).toMatch(/5 минут назад/u);
    expect(all).toContain(td.moreEvents(1));
  });

  it("says where each visit came from: campaign, referring site, or a direct visit", async () => {
    const from = (extra: Record<string, unknown>, n: number) => ({
      ...session(`0192f6c1-6d7e-7c3a-9f00-00000000000${n}`, null),
      ...extra,
    });
    h.result = {
      status: "ok",
      now: NOW,
      sessions: [
        from({ utmSource: "tiktok", utmCampaign: "launch" }, 1),
        // A long campaign name is cut so the row keeps its shape.
        from({ utmSource: "ig", utmCampaign: "a-very-long-campaign-name" }, 2),
        from({ utmSource: "yt" }, 3),
        // Only the host of a referrer is shown — never its path or query.
        from({ referrer: "https://www.example.invalid/watch?v=abc123" }, 4),
        // Not a URL: shown as it came.
        from({ referrer: "android-app" }, 5),
        from({}, 6),
      ],
    };

    const all = texts(await page());

    expect(all).toContain("tiktok / launch");
    expect(all).toContain("ig / a-very-lon…");
    expect(all).toContain("yt");
    expect(all).toContain("www.example.invalid");
    expect(all.join(" ")).not.toContain("abc123");
    expect(all).toContain("android-app");
    expect(all).toContain(td.direct);
  });

  it("shows the empty and not-configured states inside a panel", async () => {
    h.result = { status: "ok", now: NOW, sessions: [] };
    expect(texts(await page()).join(" ")).toContain(td.empty);
    h.result = { status: "not_configured" };
    expect(texts(await page()).join(" ")).toContain(td.notConfiguredBody);
    h.result = { status: "error", message: "PostHog query API 503" };
    expect(texts(await page()).join(" ")).toContain(td.loadError);
  });
});
