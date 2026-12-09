import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// The first-party visit ledger's one writer, recordVisitorDay, and the new-
// visitor brake in front of it. What must hold: a NEW aid (no visitors row
// yet) is counted against its client-IP bucket first and, over the cap,
// nothing at all is written; a KNOWN aid never touches the counter and keeps
// its per-day upsert; the counter failing never stops the write (fail-open);
// and the wall stamp — the second way into the ledger — meets the same
// brake. The REAL checkoutRateLimited and hashClientIp run here, against an
// in-memory database: the brake's answer is what is under test, not a mock's.
const h = vi.hoisted(() => ({
  clientIp: "203.0.113.7",
  aidCookie: undefined as string | undefined,
  visitors: new Set<string>(),
  days: [] as Array<{ aid: string; wallSeen: boolean; showViewed: boolean }>,
  counters: new Map<string, number>(),
  counterFails: false,
}));

vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: null }) }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "matio_aid" && h.aidCookie ? { value: h.aidCookie } : undefined,
  }),
  headers: async () =>
    new Headers({ "x-vercel-forwarded-for": h.clientIp, "x-vercel-ip-country": "MX" }),
}));
// eq() keeps its right-hand side so the fake select can read the aid.
vi.mock("drizzle-orm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("drizzle-orm")>()),
  eq: (_col: unknown, val: unknown) => ({ val }),
}));
vi.mock("@/db", async () => {
  const schema = await import("@/db/schema");
  return {
    db: {
      select: () => ({
        from: (table: unknown) => ({
          where: (cond: { val: string }) => ({
            limit: async () =>
              table === schema.visitors && h.visitors.has(cond.val) ? [{ aid: cond.val }] : [],
          }),
        }),
      }),
      insert: (table: unknown) => ({
        values: (v: Record<string, unknown>) => ({
          onConflictDoUpdate: () => ({
            then: (resolve: (x: unknown) => unknown) => {
              if (table === schema.visitors) h.visitors.add(v.aid as string);
              if (table === schema.visitorDays) {
                h.days.push({
                  aid: v.aid as string,
                  wallSeen: v.wallSeen as boolean,
                  showViewed: v.showViewed as boolean,
                });
              }
              return resolve(undefined);
            },
            // checkoutRateLimited: increment-and-read of the hourly counter.
            returning: async () => {
              if (h.counterFails) throw new Error("connection terminated");
              const key = v.ipHash as string;
              const count = (h.counters.get(key) ?? 0) + 1;
              h.counters.set(key, count);
              return [{ count }];
            },
          }),
        }),
      }),
      delete: () => ({ where: async () => undefined }),
    },
  };
});

import { hashClientIp } from "@/lib/trial";
import { VISIT_RATELIMIT_PER_HOUR, recordVisitorDay, stampVisitorWallSeen } from "./visitor";

const AID_NEW = "6a1f0c2e-3b4d-4e5f-8a9b-0c1d2e3f4a5b";
const AID_KNOWN = "7b2a1d3f-4c5e-4f6a-9b0c-1d2e3f4a5b6c";

function fillBucket(ip: string) {
  h.counters.set("visit:" + hashClientIp(ip), VISIT_RATELIMIT_PER_HOUR);
}

beforeEach(() => {
  h.clientIp = "203.0.113.7";
  h.aidCookie = undefined;
  h.visitors = new Set();
  h.days = [];
  h.counters = new Map();
  h.counterFails = false;
  vi.spyOn(Math, "random").mockReturnValue(0.5); // no counter prune
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("recordVisitorDay — the new-visitor brake", () => {
  it("records a new aid under the cap, counted once in its IP bucket by HMAC only", async () => {
    await recordVisitorDay(AID_NEW, { showViewed: true }, { firstPath: "/shows/x" });

    expect(h.visitors.has(AID_NEW)).toBe(true);
    expect(h.days).toEqual([{ aid: AID_NEW, wallSeen: false, showViewed: true }]);
    expect([...h.counters]).toEqual([["visit:" + hashClientIp("203.0.113.7"), 1]]);
    // The counter key never carries the address itself.
    expect([...h.counters.keys()].join()).not.toContain("203.0.113.7");
  });

  it("writes nothing for a new aid once its IP bucket is over the cap", async () => {
    fillBucket("203.0.113.7");

    await recordVisitorDay(AID_NEW, { landedHome: true }, { firstPath: "/" });

    expect(h.visitors.size).toBe(0);
    expect(h.days).toEqual([]);
  });

  it("an IPv6 client is braked per /64 — another address of the prefix is the same bucket", async () => {
    fillBucket("2001:db8:abcd:12::1");
    h.clientIp = "2001:db8:abcd:12:ffff:ffff:ffff:fffe";

    await recordVisitorDay(AID_NEW, { landedHome: true });

    expect(h.visitors.size).toBe(0);
    expect(h.days).toEqual([]);
  });

  it("a known aid keeps its day row over the cap and never touches the counter", async () => {
    h.visitors.add(AID_KNOWN);
    fillBucket("203.0.113.7");
    const before = [...h.counters];

    await recordVisitorDay(AID_KNOWN, { showViewed: true });

    expect(h.days).toEqual([{ aid: AID_KNOWN, wallSeen: false, showViewed: true }]);
    expect([...h.counters]).toEqual(before);
  });

  it("fails open: a counter that cannot be read never stops a real visit", async () => {
    h.counterFails = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await recordVisitorDay(AID_NEW, { landedHome: true });

    expect(h.visitors.has(AID_NEW)).toBe(true);
    expect(h.days).toHaveLength(1);
    // The limiter's existing warning: class only, no address, no aid.
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain("failing open");
    expect(logged).not.toContain("203.0.113.7");
    expect(logged).not.toContain(AID_NEW);
  });

  it("refuses a malformed aid before any read or count", async () => {
    await recordVisitorDay("not-an-aid", { landedHome: true });

    expect(h.days).toEqual([]);
    expect(h.counters.size).toBe(0);
  });
});

describe("stampVisitorWallSeen — the wall stamp meets the same brake", () => {
  it("stamps a new aid under the cap", async () => {
    h.aidCookie = AID_NEW;

    await stampVisitorWallSeen();

    expect(h.days).toEqual([{ aid: AID_NEW, wallSeen: true, showViewed: false }]);
  });

  it("writes nothing for a new aid over the cap, and never throws", async () => {
    h.aidCookie = AID_NEW;
    fillBucket("203.0.113.7");

    await expect(stampVisitorWallSeen()).resolves.toBeUndefined();

    expect(h.visitors.size).toBe(0);
    expect(h.days).toEqual([]);
  });
});
