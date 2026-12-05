import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  // Whether the cache answers from its store (a HIT) or runs the query.
  hit: true,
}));

// unstable_cache's real contract (node_modules/next/dist/server/web/
// spec-extension/unstable-cache.js): a MISS returns the callback's own value,
// a HIT returns JSON.parse of what was stored — every Date an ISO string.
vi.mock("next/cache", () => ({
  unstable_cache:
    (fn: (...args: unknown[]) => Promise<unknown>) =>
    async (...args: unknown[]) => {
      const value = await fn(...args);
      return h.hit ? JSON.parse(JSON.stringify(value)) : value;
    },
}));

// One chain for both reads below: the catalog query ends in .orderBy(), the
// sitemap's actor query is awaited straight off .where() (no actors here).
vi.mock("@/db", () => {
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "selectDistinct", "from", "innerJoin", "where"]) {
    chain[m] = () => chain;
  }
  chain.orderBy = async () => h.rows;
  chain.then = (ok: (rows: unknown[]) => unknown) => Promise.resolve([]).then(ok);
  return { db: chain };
});

import sitemap from "@/app/sitemap";
import { getPublishedShows } from "./catalog";

const NEWEST_EDIT = new Date("2026-11-20T10:00:00Z");

beforeEach(() => {
  h.hit = true;
  h.rows = [
    {
      slug: "the-scarlet-oath",
      title: "The Scarlet Oath",
      createdAt: new Date("2026-06-01T00:00:00Z"),
      updatedAt: NEWEST_EDIT,
      deletedAt: null,
    },
    {
      slug: "fallen",
      title: "Fallen",
      createdAt: new Date("2026-07-01T00:00:00Z"),
      updatedAt: new Date("2026-08-01T00:00:00Z"),
      deletedAt: null,
    },
  ];
});

describe("getPublishedShows — the timestamps are Dates on every call (#513)", () => {
  it.each([
    ["a cache hit (the JSON round trip)", true],
    ["a cache miss (the query's own rows)", false],
  ])("hands back Dates on %s", async (_label, hit) => {
    h.hit = hit;

    const [first, second] = await getPublishedShows();

    expect(first.createdAt).toBeInstanceOf(Date);
    expect(first.createdAt).toEqual(new Date("2026-06-01T00:00:00Z"));
    expect(first.updatedAt).toBeInstanceOf(Date);
    expect(first.updatedAt).toEqual(NEWEST_EDIT);
    expect(first.deletedAt).toBeNull();
    expect(second.updatedAt).toEqual(new Date("2026-08-01T00:00:00Z"));
    // Everything else passes through untouched, in the query's order.
    expect(first.slug).toBe("the-scarlet-oath");
    expect(first.title).toBe("The Scarlet Oath");
    expect(second.slug).toBe("fallen");
  });

  it("gives the sitemap's home entry the newest edit on a warm cache, not the launch-date floor", async () => {
    // The symptom the stringly rows caused: `"2026-11-20…" > Date` is always
    // false, so every warm crawl read 2026-05-27 and only a cold one the truth.
    const entries = await sitemap();

    const home = entries.find((e) => e.url === "https://matio.tv");
    expect(home?.lastModified).toEqual(NEWEST_EDIT);
  });
});
