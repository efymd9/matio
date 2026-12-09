import type Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// What each Stripe subscription status becomes in our table, and what a row
// moving out of the access-granting set and back in does to the conversion
// events. The database is faked at the query-builder boundary with per-table
// answer queues (the Drizzle schema is real, so selects are routed by table
// name); every vendor call is a spy.
const h = vi.hoisted(() => ({
  rows: {} as Record<string, unknown[][]>,
  upserts: [] as { table: string; values: Record<string, unknown> }[],
  sendCapi: vi.fn(),
  capture: vi.fn(),
  markConverted: vi.fn(),
  claimGuest: vi.fn(),
  stripeRetrieve: vi.fn(),
}));

vi.mock("@/db", async () => {
  const { getTableName } = await import("drizzle-orm");
  type Table = Parameters<typeof getTableName>[0];
  return {
    db: {
      select: () => ({
        from: (table: Table) => ({
          where: () => ({
            limit: async () => h.rows[getTableName(table)]?.shift() ?? [],
          }),
        }),
      }),
      insert: (table: Table) => ({
        values: (values: Record<string, unknown>) => ({
          onConflictDoUpdate: async () => {
            h.upserts.push({ table: getTableName(table), values });
          },
        }),
      }),
    },
  };
});
vi.mock("@/lib/stripe", () => ({
  // `retrieve` is the duplicate guard's question about ANOTHER subscription
  // (#515 №108) — asked only when the guard finds one.
  getStripe: () => ({
    subscriptions: { update: vi.fn(), retrieve: h.stripeRetrieve },
  }),
}));
vi.mock("@/lib/meta-capi", () => ({ sendCapiEvents: h.sendCapi }));
vi.mock("@/lib/posthog-server", () => ({
  captureServerEvent: h.capture,
  metadataHasPosthogConsent: (m: Record<string, string> | null | undefined) =>
    (m ?? {}).ph_consent === "1",
}));
vi.mock("@/lib/trial", () => ({ markUserTrialsConverted: h.markConverted }));
vi.mock("@/lib/guest-checkout", () => ({
  isGuestSubscription: (sub: { metadata?: Record<string, string> }) =>
    (sub.metadata ?? {}).guest === "1",
  claimGuestCheckout: h.claimGuest,
  isErasedCustomer: async () => false,
}));

import { ACCESS_GRANTING_STATUSES, liveAtStripe } from "./subscription-status";
import { mirrorSubscription } from "./subscription-mirror";

const PRICE = "price_dummy_monthly";
const START = 1_800_000_000; // the subscription's start (and period 1's)
const MONTH = 30 * 24 * 3600;
// Both conversion sinks opted in, so "no conversion" is an observation.
const CONSENTED = { capi_consent: "1", ph_consent: "1" };

function stripeSub(
  status: Stripe.Subscription.Status,
  { periodStart = START, metadata = CONSENTED as Record<string, string> } = {},
): Stripe.Subscription {
  return {
    id: "sub_1",
    customer: "cus_1",
    status,
    start_date: START,
    cancel_at_period_end: false,
    cancel_at: null,
    metadata,
    items: {
      data: [
        {
          price: { id: PRICE, unit_amount: 2500, currency: "usd" },
          current_period_start: periodStart,
          current_period_end: periodStart + MONTH,
        },
      ],
    },
  } as unknown as Stripe.Subscription;
}

/** The users row bound to the customer, then the prior subscriptions row. */
function given(prior: { status: string } | null) {
  h.rows.users = [[{ id: "user_1", email: "buyer@example.invalid" }]];
  h.rows.subscriptions = [prior ? [prior] : []];
}

function written() {
  const rows = h.upserts.filter((u) => u.table === "subscriptions");
  expect(rows).toHaveLength(1);
  return rows[0].values.status;
}

function conversionsFired() {
  return h.sendCapi.mock.calls.length + h.capture.mock.calls.length;
}

const granting = (status: string) =>
  (ACCESS_GRANTING_STATUSES as readonly string[]).includes(status);

// Every status the installed SDK can deliver, and what it must become.
const MAP: ReadonlyArray<[Stripe.Subscription.Status, string]> = [
  ["active", "active"],
  ["trialing", "trialing"],
  // Stripe is still retrying the invoice: access stays (CLAUDE.md, gate).
  ["past_due", "past_due"],
  ["paused", "past_due"],
  // Stripe has stopped collecting: no access.
  ["unpaid", "canceled"],
  ["canceled", "canceled"],
  ["incomplete", "canceled"],
  ["incomplete_expired", "canceled"],
];

beforeEach(() => {
  vi.stubEnv("STRIPE_PRICE_MONTHLY", PRICE);
  h.rows = {};
  h.upserts.length = 0;
  h.sendCapi.mockReset().mockResolvedValue({ ok: true });
  h.capture.mockReset().mockResolvedValue({ ok: true });
  h.markConverted.mockReset().mockResolvedValue(undefined);
  h.claimGuest.mockReset();
  h.stripeRetrieve.mockReset().mockRejectedValue(new Error("not expected here"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("mirrorSubscription · Stripe status → our status", () => {
  it("covers every status the installed SDK names", () => {
    // Record<Stripe.Subscription.Status, …> in the mirror makes a missing key
    // a compile error; this keeps the table here in step with it.
    expect(MAP.map(([s]) => s).sort()).toEqual(
      [
        "active",
        "canceled",
        "incomplete",
        "incomplete_expired",
        "past_due",
        "paused",
        "trialing",
        "unpaid",
      ].sort(),
    );
  });

  // The duplicate guard and the guest claim's rebind check ask Stripe about
  // ANOTHER subscription and judge its status with liveAtStripe — which must
  // say "live" exactly where the mirror would write an access-granting row.
  it.each(MAP)("liveAtStripe(%s) agrees with the mirrored %s", (status, ours) => {
    expect(liveAtStripe(status)).toBe(granting(ours));
  });

  it.each(MAP)("first mirror of %s writes %s", async (status, ours) => {
    given(null);

    await mirrorSubscription(stripeSub(status));

    expect(written()).toBe(ours);
    // A conversion is reported exactly when the first row grants access.
    expect(conversionsFired()).toBe(granting(ours) ? 2 : 0);
  });

  it("unpaid does not grant access even though its period is still running", async () => {
    given(null);
    const now = Math.floor(Date.now() / 1000);

    await mirrorSubscription(stripeSub("unpaid", { periodStart: now - 3600 }));

    expect(written()).toBe("canceled");
    expect(granting("canceled")).toBe(false);
  });
});

describe("mirrorSubscription · out of access and back", () => {
  it.each(MAP)(
    "an access-granting row (past_due) moving to %s writes %s and reports no conversion",
    async (status, ours) => {
      given({ status: "past_due" });

      await mirrorSubscription(stripeSub(status, { periodStart: START + 2 * MONTH }));

      expect(written()).toBe(ours);
      expect(conversionsFired()).toBe(0);
    },
  );

  it.each(MAP)(
    "a row last mirrored as %s (%s) coming back to active in a later period restores access without a second conversion",
    async (_from, ours) => {
      given({ status: ours });

      await mirrorSubscription(stripeSub("active", { periodStart: START + 3 * MONTH }));

      expect(written()).toBe("active");
      expect(conversionsFired()).toBe(0);
      expect(h.markConverted).toHaveBeenCalledWith("user_1");
    },
  );

  it("unpaid → paid: the recovery is mirrored as active, the Purchase is not sent again", async () => {
    // Out: the retries ran out.
    given({ status: "past_due" });
    await mirrorSubscription(stripeSub("unpaid", { periodStart: START + MONTH }));
    expect(h.upserts.at(-1)?.values.status).toBe("canceled");

    // Back: the customer paid the open invoice.
    given({ status: "canceled" });
    await mirrorSubscription(stripeSub("active", { periodStart: START + MONTH }));
    expect(h.upserts.at(-1)?.values.status).toBe("active");

    expect(conversionsFired()).toBe(0);
  });

  it("incomplete → active inside the first period is still the purchase, reported once", async () => {
    given({ status: "canceled" }); // created(incomplete) was mirrored first

    await mirrorSubscription(stripeSub("active"));

    expect(written()).toBe("active");
    expect(h.sendCapi).toHaveBeenCalledTimes(1);
    expect(h.sendCapi.mock.calls[0][0][0]).toMatchObject({
      eventName: "Purchase",
      eventId: "sub_1",
    });
    expect(h.capture).toHaveBeenCalledTimes(1);
  });

  it("a first sighting with no prior row still reports, whatever the period", async () => {
    given(null);

    await mirrorSubscription(stripeSub("active", { periodStart: START + 5 * MONTH }));

    expect(written()).toBe("active");
    expect(conversionsFired()).toBe(2);
  });

  it("a guest sub returning from unpaid while its user holds another access-granting row is not mirrored (no index clash)", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    // Stripe confirms the other subscription is live — a real duplicate.
    h.stripeRetrieve.mockResolvedValue(stripeSub("active"));
    h.rows.users = [[{ id: "user_1", email: "buyer@example.invalid" }]];
    h.rows.subscriptions = [
      [{ status: "canceled" }], // this sub's own row, out of access since unpaid
      [{ id: "row_other", stripeSubscriptionId: "sub_other" }], // bought in the meantime
    ];

    await mirrorSubscription(
      stripeSub("active", {
        periodStart: START + 2 * MONTH,
        metadata: { ...CONSENTED, guest: "1" },
      }),
    );

    expect(h.upserts).toHaveLength(0);
    expect(conversionsFired()).toBe(0);
    expect(error.mock.calls[0][0]).toContain("PAY_FIRST_ALERT");
  });

  it("a signed-in (non-guest) sub returning from unpaid while its user holds another LIVE subscription is not mirrored — alerted by ids and returned, no throw, no index clash", async () => {
    // #515 №108: the other row was asked about at Stripe and is live, so this
    // is a real double purchase — the same alert-and-return as a guest one.
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    h.rows.users = [[{ id: "user_1", email: "buyer@example.invalid" }]];
    h.rows.subscriptions = [
      [{ status: "canceled" }], // this sub's own row, out of access since unpaid
      [{ id: "row_other", stripeSubscriptionId: "sub_other" }], // bought meanwhile
    ];
    h.stripeRetrieve.mockResolvedValue(stripeSub("active"));

    await expect(
      mirrorSubscription(stripeSub("active", { periodStart: START + 2 * MONTH })),
    ).resolves.toBeUndefined();

    expect(h.stripeRetrieve).toHaveBeenCalledWith("sub_other");
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0][0]).toContain("PAY_FIRST_ALERT SUBSCRIPTION DUPLICATE");
    expect(error.mock.calls[0][1]).toEqual({
      userId: "user_1",
      existingRowId: "row_other",
      existingStripeSubId: "sub_other",
      duplicateStripeSubId: "sub_1",
      duplicateCustomerId: "cus_1",
    });
    expect(h.upserts).toHaveLength(0);
    expect(conversionsFired()).toBe(0);
    expect(h.markConverted).not.toHaveBeenCalled();
  });

  it("a signed-in sub's renewal (its own row already access-granting) is written in place — the guard looks only at transitions into access", async () => {
    given({ status: "active" });

    await mirrorSubscription(stripeSub("active", { periodStart: START + MONTH }));

    expect(written()).toBe("active");
    // The renewal asked nothing beyond the user and its own prior row.
    expect(h.rows.subscriptions).toEqual([]);
  });
});
