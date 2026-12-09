import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// A recording chain: what the helper selects, filters on and orders by is
// captured, and the rows it gets back are set per test.
const calls = vi.hoisted(() => ({
  fields: [] as string[][],
  where: [] as unknown[],
  orderBy: [] as unknown[],
  limit: [] as number[],
  rows: [] as unknown[],
}));
vi.mock("@/db", () => ({
  db: {
    select: (fields: Record<string, unknown>) => {
      calls.fields.push(Object.keys(fields));
      const chain = {
        from: () => chain,
        where: (w: unknown) => {
          calls.where.push(w);
          return chain;
        },
        orderBy: (o: unknown) => {
          calls.orderBy.push(o);
          return chain;
        },
        limit: (n: number) => {
          calls.limit.push(n);
          return Promise.resolve(calls.rows);
        },
      };
      return chain;
    },
  },
}));

import { activeSubscriptionTier } from "./subscription-access";

const render = (q: unknown) => new PgDialect().sqlToQuery(q as SQL);

beforeEach(() => {
  calls.fields = [];
  calls.where = [];
  calls.orderBy = [];
  calls.limit = [];
  calls.rows = [];
});

describe("activeSubscriptionTier", () => {
  it("reads only the tier of the user's newest LIVE row — the playback gate's predicate", async () => {
    calls.rows = [{ tier: "superfan" }];

    await expect(activeSubscriptionTier("user_1")).resolves.toBe("superfan");

    expect(calls.fields).toEqual([["tier"]]);
    const { sql, params } = render(calls.where[0]);
    expect(sql).toBe(
      '("subscriptions"."user_id" = $1 and ("subscriptions"."status" in ($2, $3, $4) and "subscriptions"."current_period_end" > $5))',
    );
    expect(params.slice(0, 4)).toEqual([
      "user_1",
      "active",
      "trialing",
      "past_due",
    ]);
    expect(render(calls.orderBy[0]).sql).toBe(
      '"subscriptions"."updated_at" desc',
    );
    expect(calls.limit).toEqual([1]);
  });

  it("answers null when the user holds no live subscription", async () => {
    calls.rows = [];
    await expect(activeSubscriptionTier("user_2")).resolves.toBeNull();
  });

  it("passes the stored tier through unchanged", async () => {
    calls.rows = [{ tier: "standard" }];
    await expect(activeSubscriptionTier("user_3")).resolves.toBe("standard");
  });
});
