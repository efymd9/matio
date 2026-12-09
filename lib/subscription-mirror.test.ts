import type Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// The mirror's "no local user" branch is the one under test: for a guest
// (pay-first) subscription it is where an account gets CREATED from a Stripe
// customer — and, after art. 17 erasure, where it would get re-created. The
// database is faked at the query-builder boundary and dispatched by table
// name; the claim and the tombstone lookup are spies, so the assertions are
// about which of them the mirror calls, in which case, and what it writes
// afterwards.
const h = vi.hoisted(() => ({
  // Per-table queues of rows the next select on that table returns.
  rows: {} as Record<string, unknown[][]>,
  selects: [] as string[],
  // The where argument of every select, in order, by table (rendered later).
  selectWheres: [] as { table: string; where: unknown }[],
  inserts: [] as { table: string; values: Record<string, unknown> }[],
  erased: vi.fn(),
  claim: vi.fn(),
  markConverted: vi.fn(),
  updates: [] as {
    table: string;
    values: Record<string, unknown>;
    where?: unknown;
  }[],
  writes: [] as string[], // "insert" / "update", in the order they ran
  stripeRetrieve: vi.fn(),
  sentryMessage: vi.fn(),
}));

vi.mock("@/db", async () => {
  const { getTableName } = await import("drizzle-orm");
  type Table = Parameters<typeof getTableName>[0];
  return {
    db: {
      select: () => ({
        from: (table: Table) => ({
          where: (where: unknown) => ({
            limit: async () => {
              const name = getTableName(table);
              h.selects.push(name);
              h.selectWheres.push({ table: name, where });
              return h.rows[name]?.shift() ?? [];
            },
          }),
        }),
      }),
      insert: (table: Table) => ({
        values: (values: Record<string, unknown>) => ({
          onConflictDoUpdate: async () => {
            h.inserts.push({ table: getTableName(table), values });
            h.writes.push("insert");
          },
        }),
      }),
      // The duplicate guard's reconcile of a stale row (#515 №108).
      update: (table: Table) => ({
        set: (values: Record<string, unknown>) => ({
          where: async (where: unknown) => {
            h.updates.push({ table: getTableName(table), values, where });
            h.writes.push("update");
          },
        }),
      }),
    },
  };
});
vi.mock("@/lib/stripe", () => ({
  getStripe: () => ({
    subscriptions: { retrieve: h.stripeRetrieve, update: vi.fn() },
  }),
}));
vi.mock("@sentry/nextjs", () => ({ captureMessage: h.sentryMessage }));

vi.mock("@/lib/guest-checkout", () => ({
  isGuestSubscription: (sub: Stripe.Subscription) =>
    (sub.metadata ?? {}).guest === "1",
  isErasedCustomer: (...a: unknown[]) => h.erased(...a),
  claimGuestCheckout: (...a: unknown[]) => h.claim(...a),
}));
vi.mock("@/lib/trial", () => ({
  markUserTrialsConverted: (...a: unknown[]) => h.markConverted(...a),
}));

import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

import { mirrorSubscription } from "./subscription-mirror";

/** A captured drizzle condition, rendered the way Postgres would receive it. */
function render(where: unknown) {
  return new PgDialect().sqlToQuery(where as SQL);
}

const PRICE = "price_dummy_monthly";

function subscription(over: Partial<Stripe.Subscription> = {}) {
  return {
    id: "sub_1",
    object: "subscription",
    customer: "cus_1",
    status: "active",
    cancel_at_period_end: false,
    cancel_at: null,
    trial_start: null,
    metadata: { guest: "1" },
    items: {
      data: [
        {
          current_period_end: 4_102_444_800, // 2100-01-01
          price: { id: PRICE, unit_amount: 3800, currency: "usd" },
        },
      ],
    },
    ...over,
  } as unknown as Stripe.Subscription;
}

beforeEach(() => {
  h.rows = {};
  h.selects.length = 0;
  h.selectWheres.length = 0;
  h.inserts.length = 0;
  h.erased.mockReset().mockResolvedValue(false);
  h.claim.mockReset().mockResolvedValue({
    userId: "user_claimed",
    email: "buyer@example.invalid",
    created: true,
    guestBorn: true,
  });
  h.markConverted.mockReset().mockResolvedValue(undefined);
  h.updates.length = 0;
  h.writes.length = 0;
  h.stripeRetrieve.mockReset().mockRejectedValue(new Error("not expected here"));
  h.sentryMessage.mockReset();
  vi.stubEnv("STRIPE_PRICE_MONTHLY", PRICE);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("mirrorSubscription · no local user, guest subscription", () => {
  it("does NOT re-claim a customer whose account was erased — consumes the event", async () => {
    h.erased.mockResolvedValue(true);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(mirrorSubscription(subscription())).resolves.toBeUndefined();

    expect(h.erased).toHaveBeenCalledWith("cus_1");
    expect(h.claim).not.toHaveBeenCalled();
    expect(h.inserts).toEqual([]);
    expect(h.markConverted).not.toHaveBeenCalled();
    // Says so by id only.
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("erased account");
    expect(warn.mock.calls[0][1]).toEqual({ customerId: "cus_1", subId: "sub_1" });
  });

  it("reads the customer id off an expanded customer object too", async () => {
    h.erased.mockResolvedValue(true);

    await mirrorSubscription(
      subscription({
        customer: { id: "cus_expanded", object: "customer" } as never,
      }),
    );

    expect(h.erased).toHaveBeenCalledWith("cus_expanded");
    expect(h.claim).not.toHaveBeenCalled();
  });

  it("claims and mirrors as before when there is no tombstone", async () => {
    // users: first lookup by customer → none; second by the claimed id → row.
    h.rows.users = [[], [{ id: "user_claimed", email: "buyer@example.invalid" }]];
    const sub = subscription();

    await mirrorSubscription(sub);

    expect(h.erased).toHaveBeenCalledWith("cus_1");
    expect(h.claim).toHaveBeenCalledTimes(1);
    expect(h.claim).toHaveBeenCalledWith(sub);
    // The tombstone is asked BEFORE the claim, never after.
    expect(h.erased.mock.invocationCallOrder[0]).toBeLessThan(
      h.claim.mock.invocationCallOrder[0],
    );
    expect(h.inserts).toEqual([
      {
        table: "subscriptions",
        values: expect.objectContaining({
          userId: "user_claimed",
          stripeSubscriptionId: "sub_1",
          status: "active",
          plan: "monthly",
        }),
      },
    ]);
    expect(h.markConverted).toHaveBeenCalledWith("user_claimed");
  });

  it("lets a claim failure propagate so Stripe retries (unchanged contract)", async () => {
    h.claim.mockRejectedValue(new Error("clerk down"));

    await expect(mirrorSubscription(subscription())).rejects.toThrow("clerk down");
    expect(h.inserts).toEqual([]);
  });
});

describe("mirrorSubscription · the tombstone is asked only where a claim could happen", () => {
  it("non-guest subscription with no local user: warn and return, no tombstone lookup", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await mirrorSubscription(subscription({ metadata: {} }));

    expect(h.erased).not.toHaveBeenCalled();
    expect(h.claim).not.toHaveBeenCalled();
    expect(h.inserts).toEqual([]);
    expect(warn.mock.calls[0][0]).toContain("no local user");
  });

  it("existing local user: no tombstone lookup, no claim, mirrored as before", async () => {
    h.rows.users = [[{ id: "user_1", email: "member@example.invalid" }]];

    await mirrorSubscription(subscription());

    expect(h.erased).not.toHaveBeenCalled();
    expect(h.claim).not.toHaveBeenCalled();
    expect(h.inserts.map((i) => i.values.userId)).toEqual(["user_1"]);
  });
});

// #514 — a price the mirror does not recognise. The env var names the price
// checkout sells TODAY; a price change leaves every existing subscription on
// its old price id, which must not freeze their rows.
describe("mirrorSubscription · a price the mirror does not recognise (#514)", () => {
  const RETIRED = "price_dummy_retired";
  const NEXT_PERIOD_END = 4_133_980_800; // 2101-01-01

  function onPrice(
    price: Record<string, unknown>,
    over: Partial<Stripe.Subscription> = {},
  ) {
    return subscription({
      metadata: {},
      items: {
        data: [{ current_period_end: NEXT_PERIOD_END, price }],
      } as never,
      ...over,
    });
  }

  it.each([
    ["a renewal", "active", false, "active"],
    ["a scheduled cancellation", "active", true, "active"],
    ["the cancellation itself", "canceled", false, "canceled"],
  ] as const)(
    "an existing row on a retired price without metadata keeps being mirrored — %s",
    async (_label, status, cancelAtPeriodEnd, written) => {
      h.rows.users = [[{ id: "user_1", email: "member@example.invalid" }]];
      h.rows.subscriptions = [[{ status: "active", plan: "monthly" }]];
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      await mirrorSubscription(
        onPrice(
          { id: RETIRED, unit_amount: 2500, currency: "usd" },
          { status, cancel_at_period_end: cancelAtPeriodEnd },
        ),
      );

      expect(h.inserts).toEqual([
        {
          table: "subscriptions",
          values: expect.objectContaining({
            userId: "user_1",
            stripeSubscriptionId: "sub_1",
            status: written,
            plan: "monthly", // the stored plan
            currentPeriodEnd: new Date(NEXT_PERIOD_END * 1000),
            cancelAtPeriodEnd,
          }),
        },
      ]);
      // Degraded but safe: one warning, by ids; no alert.
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain("unrecognised price");
      expect(warn.mock.calls[0][1]).toEqual({ subId: "sub_1", priceId: RETIRED });
      expect(h.sentryMessage).not.toHaveBeenCalled();
    },
  );

  it("a NEW subscription on an archived price that says metadata.plan=monthly is created", async () => {
    h.rows.users = [[{ id: "user_1", email: "member@example.invalid" }]];
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await mirrorSubscription(
      onPrice({
        id: RETIRED,
        unit_amount: 2500,
        currency: "usd",
        metadata: { plan: "monthly" },
      }),
    );

    expect(h.inserts).toEqual([
      {
        table: "subscriptions",
        values: expect.objectContaining({
          userId: "user_1",
          status: "active",
          plan: "monthly",
          // no tier on the price: today's exact $25 is the legacy premium plan
          tier: "premium",
          currentPeriodEnd: new Date(NEXT_PERIOD_END * 1000),
        }),
      },
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("does not take any other metadata.plan for the membership", async () => {
    h.rows.users = [[{ id: "user_1", email: "member@example.invalid" }]];
    vi.spyOn(console, "error").mockImplementation(() => {});

    await mirrorSubscription(
      onPrice({ id: RETIRED, metadata: { plan: "annual" } }),
    );

    expect(h.inserts).toEqual([]);
  });

  it("a NEW subscription on an unknown price without metadata: a loud alert by ids, nothing written", async () => {
    h.rows.users = [[{ id: "user_1", email: "member@example.invalid" }]];
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      mirrorSubscription(onPrice({ id: RETIRED, unit_amount: 2500 })),
    ).resolves.toBeUndefined();

    expect(h.inserts).toEqual([]);
    expect(h.markConverted).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0][0]).toContain("STRIPE_MIRROR_ALERT unknown price");
    // The event is stamped processed after this return, so the alert must
    // not send the operator to a plain Resend (answered as a duplicate).
    expect(error.mock.calls[0][0]).toContain("stripe_events row before Resend");
    expect(error.mock.calls[0][0]).toContain(
      "a plain Resend is answered as a duplicate",
    );
    const ids = { subId: "sub_1", priceId: RETIRED, customerId: "cus_1" };
    expect(error.mock.calls[0][1]).toEqual(ids);
    expect(h.sentryMessage).toHaveBeenCalledWith(
      "STRIPE_MIRROR_ALERT unknown price — subscription NOT mirrored",
      { level: "error", tags: ids },
    );
    // The users lookup, then the prior row — the price is decided after both.
    expect(h.selects).toEqual(["users", "subscriptions"]);
  });

  it("guest variant: the claim runs BEFORE the price is judged, then the alert", async () => {
    h.rows.users = [[], [{ id: "user_claimed", email: "buyer@example.invalid" }]];
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    await mirrorSubscription(
      onPrice({ id: RETIRED }, { metadata: { guest: "1" } }),
    );

    // The buyer has an account to sign in to once the event is replayed.
    expect(h.claim).toHaveBeenCalledTimes(1);
    expect(h.selects).toEqual(["users", "users", "subscriptions"]);
    expect(h.claim.mock.invocationCallOrder[0]).toBeLessThan(
      error.mock.invocationCallOrder[0],
    );
    expect(error.mock.calls[0][1]).toEqual({
      subId: "sub_1",
      priceId: RETIRED,
      customerId: "cus_1",
    });
    expect(h.inserts).toEqual([]);
  });

  it("reads the membership item wherever it sits — item order is not a Stripe contract", async () => {
    h.rows.users = [[{ id: "user_1", email: "member@example.invalid" }]];

    await mirrorSubscription(
      subscription({
        metadata: {},
        items: {
          data: [
            { current_period_end: 1_000, price: { id: "price_dummy_addon" } },
            { current_period_end: NEXT_PERIOD_END, price: { id: PRICE } },
          ],
        } as never,
      }),
    );

    expect(h.inserts[0].values).toMatchObject({
      plan: "monthly",
      currentPeriodEnd: new Date(NEXT_PERIOD_END * 1000),
    });
  });
});

// #515 №108 — another access-granting row of the same user is asked about at
// Stripe before it is believed: a stale row must not refuse a paying buyer.
describe("mirrorSubscription · the duplicate guard reconciles the other row (#515 №108)", () => {
  const OTHER = { id: "row_other", stripeSubscriptionId: "sub_other" };
  const OTHER_PERIOD_END = 1_700_000_000;

  function otherAtStripe(
    status: Stripe.Subscription.Status,
    priceId = PRICE,
  ) {
    return subscription({
      id: "sub_other",
      status,
      metadata: {},
      items: {
        data: [{ current_period_end: OTHER_PERIOD_END, price: { id: priceId } }],
      } as never,
    });
  }

  function given(meta: Record<string, string>) {
    h.rows.users = [[{ id: "user_1", email: "member@example.invalid" }]];
    h.rows.subscriptions = [[], [OTHER]]; // no own row yet; the other one
    return subscription({ metadata: meta });
  }

  it.each(["canceled", "incomplete", "incomplete_expired", "unpaid"] as const)(
    "the other subscription is %s at Stripe: that row is closed, this one is mirrored",
    async (status) => {
      const sub = given({});
      h.stripeRetrieve.mockResolvedValue(otherAtStripe(status));
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      await mirrorSubscription(sub);

      expect(h.stripeRetrieve).toHaveBeenCalledWith("sub_other");
      expect(h.updates).toEqual([
        {
          table: "subscriptions",
          values: {
            status: "canceled",
            currentPeriodEnd: new Date(OTHER_PERIOD_END * 1000),
            updatedAt: expect.any(Date),
          },
          where: expect.anything(),
        },
      ]);
      expect(h.inserts).toEqual([
        {
          table: "subscriptions",
          values: expect.objectContaining({
            userId: "user_1",
            stripeSubscriptionId: "sub_1",
            status: "active",
          }),
        },
      ]);
      // The close comes before the write it makes room for in the index.
      expect(h.writes).toEqual(["update", "insert"]);
      expect(warn.mock.calls[0][0]).toContain("stale access-granting row closed");
      expect(warn.mock.calls[0][1]).toEqual({
        userId: "user_1",
        rowId: "row_other",
        stripeSubscriptionId: "sub_other",
        stripeStatus: status,
      });
    },
  );

  it("Stripe no longer knows the other subscription (resource_missing): closed at the epoch, this one mirrored", async () => {
    const sub = given({ guest: "1" });
    h.stripeRetrieve.mockRejectedValue(
      Object.assign(new Error("No such subscription"), {
        type: "StripeInvalidRequestError",
        code: "resource_missing",
        statusCode: 404,
      }),
    );
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await mirrorSubscription(sub);

    expect(h.updates).toHaveLength(1);
    expect(h.updates[0].values).toMatchObject({
      status: "canceled",
      currentPeriodEnd: new Date(0),
    });
    expect(h.inserts).toHaveLength(1);
  });

  it("any other failure to ask Stripe throws — nothing closed, nothing written", async () => {
    const sub = given({});
    h.stripeRetrieve.mockRejectedValue(
      Object.assign(new Error("connection reset"), {
        type: "StripeConnectionError",
      }),
    );

    await expect(mirrorSubscription(sub)).rejects.toThrow("connection reset");

    expect(h.updates).toEqual([]);
    expect(h.inserts).toEqual([]);
  });

  it.each(["active", "trialing", "past_due", "paused"] as const)(
    "the other subscription is %s at Stripe: a guest duplicate is alerted, nothing closed or written",
    async (status) => {
      const sub = given({ guest: "1" });
      h.stripeRetrieve.mockResolvedValue(otherAtStripe(status));
      const error = vi.spyOn(console, "error").mockImplementation(() => {});

      await expect(mirrorSubscription(sub)).resolves.toBeUndefined();

      expect(error.mock.calls[0][0]).toContain("PAY_FIRST_ALERT");
      expect(h.updates).toEqual([]);
      expect(h.inserts).toEqual([]);
    },
  );

  it("the other subscription is live on a RETIRED price: still live — no price check, no recursion", async () => {
    const sub = given({ guest: "1" });
    h.stripeRetrieve.mockResolvedValue(otherAtStripe("active", "price_dummy_retired"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    await mirrorSubscription(sub);

    expect(h.stripeRetrieve).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0][0]).toContain("PAY_FIRST_ALERT");
    expect(h.updates).toEqual([]);
    expect(h.inserts).toEqual([]);
  });

  it.each([
    ["signed-in", {}, "0"],
    ["guest", { guest: "1" }, "1"],
  ] as const)(
    "a %s duplicate whose other subscription is live alerts by ids and returns — no throw, nothing written",
    async (_kind, meta, guestTag) => {
      const sub = given(meta);
      h.stripeRetrieve.mockResolvedValue(otherAtStripe("active"));
      const error = vi.spyOn(console, "error").mockImplementation(() => {});

      // Returned, not thrown: the reconcile already handled the ordering
      // case, so this is a real double purchase and a retry cannot heal it.
      await expect(mirrorSubscription(sub)).resolves.toBeUndefined();

      expect(h.updates).toEqual([]);
      expect(h.inserts).toEqual([]);
      expect(h.writes).toEqual([]);
      const ids = {
        userId: "user_1",
        existingRowId: "row_other",
        existingStripeSubId: "sub_other",
        duplicateStripeSubId: "sub_1",
        duplicateCustomerId: "cus_1",
      };
      expect(error).toHaveBeenCalledTimes(1);
      // The wording existing log searches match on.
      expect(error.mock.calls[0][0]).toContain(
        "PAY_FIRST_ALERT SUBSCRIPTION DUPLICATE: user already has an access-granting subscription",
      );
      expect(error.mock.calls[0][0]).not.toContain("signed-in");
      expect(error.mock.calls[0][1]).toEqual(ids);
      // A duplicate needs a manual refund, so it reaches the tracker too.
      expect(h.sentryMessage).toHaveBeenCalledTimes(1);
      expect(h.sentryMessage).toHaveBeenCalledWith(
        expect.stringContaining("PAY_FIRST_ALERT SUBSCRIPTION DUPLICATE"),
        { level: "error", tags: { ...ids, guest: guestTag } },
      );
    },
  );

  it("asks for the other row by the partial unique index's predicate — status only, no period condition", async () => {
    const sub = given({});
    h.stripeRetrieve.mockResolvedValue(otherAtStripe("active"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    await mirrorSubscription(sub);

    const guard = h.selectWheres.filter((s) => s.table === "subscriptions");
    // [0] = this subscription's own row, [1] = the duplicate guard's lookup.
    expect(guard).toHaveLength(2);
    const { sql, params } = render(guard[1].where);
    expect(sql).toMatch(/"subscriptions"\."user_id" = \$\d+/);
    expect(sql).toMatch(
      /"subscriptions"\."status" in \(\$\d+, \$\d+, \$\d+\)/,
    );
    expect(sql).toMatch(/"subscriptions"\."stripe_subscription_id" <> \$\d+/);
    expect(sql).not.toContain("current_period_end");
    expect(params).toEqual([
      "user_1",
      "active",
      "trialing",
      "past_due",
      "sub_1",
    ]);
  });

  it("the reconcile closes exactly the other row by its id", async () => {
    const sub = given({});
    h.stripeRetrieve.mockResolvedValue(otherAtStripe("canceled"));
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await mirrorSubscription(sub);

    expect(h.updates).toHaveLength(1);
    expect(h.updates[0].values.status).toBe("canceled");
    const { sql, params } = render(h.updates[0].where);
    expect(sql).toBe('"subscriptions"."id" = $1');
    expect(params).toEqual(["row_other"]);
  });

  it("no other row: Stripe is not asked", async () => {
    h.rows.users = [[{ id: "user_1", email: "member@example.invalid" }]];

    await mirrorSubscription(subscription({ metadata: {} }));

    expect(h.stripeRetrieve).not.toHaveBeenCalled();
    expect(h.inserts).toHaveLength(1);
  });

  it("a renewal (own row already access-granting) asks neither the guard nor Stripe", async () => {
    h.rows.users = [[{ id: "user_1", email: "member@example.invalid" }]];
    h.rows.subscriptions = [[{ status: "active", plan: "monthly" }], [OTHER]];

    await mirrorSubscription(subscription({ metadata: {} }));

    expect(h.selects).toEqual(["users", "subscriptions"]);
    expect(h.stripeRetrieve).not.toHaveBeenCalled();
    expect(h.updates).toEqual([]);
  });
});
