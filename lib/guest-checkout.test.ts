import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
// The claim itself talks to Clerk and Stripe; nothing here does, and neither
// SDK should be loaded for a lookup that only reads one table.
// The rebind cases below reach the claim's Clerk lookup: the address already
// belongs to a Clerk user, so nothing is created.
vi.mock("@clerk/nextjs/server", () => ({
  clerkClient: vi.fn(async () => ({
    users: { getUserList: async () => ({ data: [{ id: "user_1" }] }) },
  })),
}));
vi.mock("@/lib/stripe", () => ({ getStripe: vi.fn() }));
vi.mock("@/lib/trial", () => ({ linkTrialSessionsByToken: vi.fn() }));
vi.mock("@/lib/attribution", () => ({
  applyUserAttributionPayload: vi.fn(),
  fromStripeMetadata: () => ({}),
}));

// The database is faked at the query-builder boundary; what is under test is
// WHICH table and WHICH predicate the lookup hands the driver, and how the
// answer maps to a boolean — the tombstone is a yes/no question about one
// Stripe customer id, and the callers (the webhook mirror, /welcome) decide
// on that answer whether an erased account gets re-created.
const h = vi.hoisted(() => ({
  rows: [] as unknown[],
  // When set, each select answers the next entry instead of `rows`; an entry
  // may be a function of the WHERE the code built.
  answers: null as null | (unknown[] | ((where: unknown) => unknown[]))[],
  queries: [] as { table: string; where: unknown; limit: number }[],
  // The users upsert the claim ends with: which conflict path it took.
  usersWrite: null as null | "rebind" | "keep",
}));

vi.mock("@/db", async () => {
  const { getTableName } = await import("drizzle-orm");
  type Table = Parameters<typeof getTableName>[0];
  return {
    db: {
      select: () => ({
        from: (table: Table) => ({
          where: (where: unknown) => ({
            limit: async (limit: number) => {
              h.queries.push({ table: getTableName(table), where, limit });
              if (!h.answers) return h.rows;
              const next = h.answers.shift() ?? [];
              return typeof next === "function" ? next(where) : next;
            },
          }),
        }),
      }),
      insert: () => ({
        values: () => ({
          onConflictDoUpdate: async () => {
            h.usersWrite = "rebind";
          },
          onConflictDoNothing: async () => {
            h.usersWrite = "keep";
          },
        }),
      }),
    },
  };
});

import { claimGuestCheckout, isErasedCustomer } from "./guest-checkout";

beforeEach(() => {
  h.rows = [];
  h.answers = null;
  h.queries.length = 0;
  h.usersWrite = null;
});

describe("isErasedCustomer (art. 17 tombstone lookup)", () => {
  it("answers true when the customer id has a tombstone", async () => {
    h.rows = [{ erasedAt: new Date("2026-09-07T00:00:00Z") }];

    await expect(isErasedCustomer("cus_erased")).resolves.toBe(true);
  });

  it("answers false when there is none", async () => {
    await expect(isErasedCustomer("cus_alive")).resolves.toBe(false);
  });

  it("asks erased_customers by stripe_customer_id, one row", async () => {
    await isErasedCustomer("cus_x");

    expect(h.queries).toHaveLength(1);
    const [q] = h.queries;
    expect(q.table).toBe("erased_customers");
    expect(q.limit).toBe(1);
    const rendered = new PgDialect().sqlToQuery(q.where as SQL);
    expect(rendered.sql).toBe('"erased_customers"."stripe_customer_id" = $1');
    expect(rendered.params).toEqual(["cus_x"]);
  });
});

// #515 №108 — a returning buyer whose account sits on another customer is
// rebound to this checkout's customer unless a subscription on the old one is
// still live: inside its period, or — for a row past its period — still held
// by Stripe. Repointing away from a subscription Stripe is charging would cut
// its webhooks off (they find the user by customer) for good.
describe("claimGuestCheckout · the rebind check", () => {
  const guestSub = {
    id: "sub_new",
    customer: "cus_new",
    metadata: { guest: "1" },
  } as never;
  const HOUR = 3600 * 1000;
  const retrieve = vi.fn();

  function given(accessRow: { currentPeriodEnd: Date } | null) {
    h.answers = [
      [], // no users row bound to this checkout's customer
      [{ stripeCustomerId: "cus_old", signupOrigin: "clerk_signup" }],
      accessRow ? [{ stripeSubscriptionId: "sub_old", ...accessRow }] : [],
    ];
  }
  const stale = () => ({ currentPeriodEnd: new Date(Date.now() - HOUR) });

  beforeEach(async () => {
    const { getStripe } = await import("@/lib/stripe");
    retrieve.mockReset();
    vi.mocked(getStripe).mockReturnValue({
      subscriptions: { retrieve },
    } as never);
  });

  async function claim() {
    await claimGuestCheckout(guestSub, { emailHint: "buyer@example.invalid" });
  }

  it("asks for the old row by the index's predicate — status only, not the period", async () => {
    given(null);

    await claim();

    const q = h.queries[2];
    expect(q.table).toBe("subscriptions");
    const rendered = new PgDialect().sqlToQuery(q.where as SQL).sql;
    expect(rendered).toContain('"subscriptions"."status" in');
    expect(rendered).not.toContain("current_period_end");
  });

  it("no access-granting row on the old customer → rebind", async () => {
    given(null);

    await claim();

    expect(h.usersWrite).toBe("rebind");
    expect(retrieve).not.toHaveBeenCalled();
  });

  it("a row inside its period keeps the binding without asking Stripe", async () => {
    given({ currentPeriodEnd: new Date(Date.now() + HOUR) });

    await claim();

    expect(h.usersWrite).toBe("keep");
    expect(retrieve).not.toHaveBeenCalled();
  });

  it("a stale row whose subscription Stripe still holds keeps the binding", async () => {
    given(stale());
    retrieve.mockResolvedValue({ id: "sub_old", status: "active" });

    await claim();

    expect(retrieve).toHaveBeenCalledWith("sub_old");
    expect(h.usersWrite).toBe("keep");
  });

  it("a stale row paused at Stripe keeps the binding (paused holds access)", async () => {
    given(stale());
    retrieve.mockResolvedValue({ id: "sub_old", status: "paused" });

    await claim();

    expect(h.usersWrite).toBe("keep");
  });

  it.each(["canceled", "unpaid", "incomplete_expired"])(
    "a stale row %s at Stripe does not block the rebind",
    async (status) => {
      given(stale());
      retrieve.mockResolvedValue({ id: "sub_old", status });

      await claim();

      expect(h.usersWrite).toBe("rebind");
    },
  );

  it("a stale row Stripe no longer knows (resource_missing) does not block the rebind", async () => {
    given(stale());
    retrieve.mockRejectedValue(
      Object.assign(new Error("No such subscription"), {
        code: "resource_missing",
      }),
    );

    await claim();

    expect(h.usersWrite).toBe("rebind");
  });

  it("any other failure to ask Stripe keeps the binding", async () => {
    given(stale());
    retrieve.mockRejectedValue(
      Object.assign(new Error("connection reset"), { code: "ECONNRESET" }),
    );

    await claim();

    expect(h.usersWrite).toBe("keep");
  });
});
