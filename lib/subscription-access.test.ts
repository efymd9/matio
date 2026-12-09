import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
// Never reached: the condition is built, not run.
vi.mock("@/db", () => ({ db: {} }));

import { liveAccessCondition } from "./subscription-access";

// The ONE "does this row still grant access?" predicate (#515 №108) — the
// playback gate, both checkout pre-flights, /subscribe and the guest claim's
// rebind check all ask it, so both halves are pinned on the SQL itself.
describe("liveAccessCondition", () => {
  it("is an access-granting status AND a period that ends after the given moment", () => {
    const now = new Date("2026-12-09T12:00:00Z");

    const { sql, params } = new PgDialect().sqlToQuery(
      liveAccessCondition(now) as SQL,
    );

    expect(sql).toBe(
      '("subscriptions"."status" in ($1, $2, $3) and "subscriptions"."current_period_end" > $4)',
    );
    expect(params.slice(0, 3)).toEqual(["active", "trialing", "past_due"]);
    expect(new Date(params[3] as string | Date).getTime()).toBe(now.getTime());
  });
});
