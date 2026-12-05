import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  unstable_cache: <T,>(fn: T) => fn,
}));

// The sessions feed (#512, after #466). Since #466 the site identifies a
// PostHog person by the Clerk id alone — no email, no person properties — so
// the feed must read "signed in" from the session's own distinct ids and must
// never read `person.properties.email` again.
const h = vi.hoisted(() => ({
  queries: [] as string[],
  listRows: [] as unknown[][],
}));

vi.mock("@/lib/posthog-query", () => ({
  getPosthogQueryConfig: () => ({ key: "dummy", projectId: "123" }),
  hogTs: (d: Date) => d.toISOString().replace("T", " ").slice(0, 19),
  runHogQL: async (_cfg: unknown, query: string) => {
    h.queries.push(query);
    if (query.includes("GROUP BY sid")) return h.listRows;
    return [];
  },
}));

import { loadRecentSessions } from "./posthog-sessions";

const SID_A = "0192f6c1-6d7e-7c3a-9f00-123456789abc";
const SID_B = "0192f6c1-6d7e-7c3a-9f00-123456789abd";

// sid, started, ended, count, pageviews, country, device, user_id, referrer, utm_source, utm_campaign
const row = (sid: string, userId: unknown) => [
  sid,
  "2026-12-05T10:00:00.000000Z",
  "2026-12-05T10:05:00.000000Z",
  4,
  2,
  "MX",
  "Mobile",
  userId,
  "$direct",
  null,
  null,
];

beforeEach(() => {
  h.queries = [];
  h.listRows = [];
});

describe("sessions feed — who was signed in", () => {
  it("reads the session's Clerk id, never the person's email property", async () => {
    h.listRows = [row(SID_A, "user_2abcDEF123")];
    await loadRecentSessions(50);
    const list = h.queries.find((q) => q.includes("GROUP BY sid"))!;
    expect(list).not.toContain("person.properties");
    expect(list).not.toContain("email");
    expect(list).toContain(
      "argMaxIf(distinct_id, timestamp, startsWith(distinct_id, 'user_')) AS user_id",
    );
  });

  it("marks a session with a Clerk id as signed in and an anonymous one as not", async () => {
    h.listRows = [
      row(SID_A, "user_2abcDEF123"),
      // no Clerk id in the session: ClickHouse returns '' for argMaxIf
      row(SID_B, ""),
    ];
    const res = await loadRecentSessions(50);
    if (res.status !== "ok") throw new Error(res.status);
    expect(res.sessions.map((s) => [s.id, s.userId])).toEqual([
      [SID_A, "user_2abcDEF123"],
      [SID_B, null],
    ]);
    expect(res.sessions[0]).toMatchObject({ country: "MX", referrer: null, eventCount: 4 });
  });

  it("does not trust a non-Clerk value in the id column", async () => {
    h.listRows = [row(SID_A, "someone@example.invalid")];
    const res = await loadRecentSessions(50);
    if (res.status !== "ok") throw new Error(res.status);
    expect(res.sessions[0].userId).toBeNull();
  });
});
