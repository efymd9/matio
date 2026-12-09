import type Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// Which subscription tier the mirror writes (#537): from the price, then the
// stored row, and never guessed upward. The database is faked at the
// query-builder boundary with per-table answer queues (the
// subscription-mirror.status.test.ts harness); the upsert records both its
// insert values and its conflict `set`, since a tier switch in the Customer
// Portal arrives on the conflict path.
const h = vi.hoisted(() => ({
  rows: {} as Record<string, unknown[][]>,
  selects: {} as Record<string, number>,
  upserts: [] as {
    table: string;
    values: Record<string, unknown>;
    set: Record<string, unknown>;
  }[],
  sendCapi: vi.fn(),
  capture: vi.fn(),
  markConverted: vi.fn(),
  sentryMessage: vi.fn(),
}));

vi.mock("@/db", async () => {
  const { getTableName } = await import("drizzle-orm");
  type Table = Parameters<typeof getTableName>[0];
  return {
    db: {
      select: () => ({
        from: (table: Table) => ({
          where: () => ({
            limit: async () => {
              const name = getTableName(table);
              h.selects[name] = (h.selects[name] ?? 0) + 1;
              return h.rows[name]?.shift() ?? [];
            },
          }),
        }),
      }),
      insert: (table: Table) => ({
        values: (values: Record<string, unknown>) => ({
          onConflictDoUpdate: async (cfg: { set: Record<string, unknown> }) => {
            h.upserts.push({ table: getTableName(table), values, set: cfg.set });
          },
        }),
      }),
    },
  };
});
vi.mock("@/lib/stripe", () => ({
  getStripe: () => ({
    subscriptions: {
      update: vi.fn(),
      retrieve: vi.fn().mockRejectedValue(new Error("not expected here")),
    },
  }),
}));
vi.mock("@sentry/nextjs", () => ({ captureMessage: h.sentryMessage }));
vi.mock("@/lib/meta-capi", () => ({ sendCapiEvents: h.sendCapi }));
vi.mock("@/lib/posthog-server", () => ({
  captureServerEvent: h.capture,
  metadataHasPosthogConsent: (m: Record<string, string> | null | undefined) =>
    (m ?? {}).ph_consent === "1",
}));
vi.mock("@/lib/trial", () => ({ markUserTrialsConverted: h.markConverted }));
vi.mock("@/lib/guest-checkout", () => ({
  isGuestSubscription: () => false,
  claimGuestCheckout: vi.fn(),
  isErasedCustomer: async () => false,
}));

import { mirrorSubscription } from "./subscription-mirror";

const STANDARD = "price_dummy_standard";
const PREMIUM = "price_dummy_premium";
const SUPERFAN = "price_dummy_superfan";
const START = 1_800_000_000;
const MONTH = 30 * 24 * 3600;
// Both conversion sinks opted in, so "no conversion" is an observation.
const CONSENTED = { capi_consent: "1", ph_consent: "1" };

type PriceFixture = {
  id: string;
  unit_amount?: number;
  metadata?: Record<string, string>;
};

function stripeSub(
  price: PriceFixture,
  {
    status = "active" as Stripe.Subscription.Status,
    periodStart = START,
    extraItemsFirst = [] as PriceFixture[],
  } = {},
): Stripe.Subscription {
  const item = (p: PriceFixture) => ({
    price: { currency: "usd", ...p },
    current_period_start: periodStart,
    current_period_end: periodStart + MONTH,
  });
  return {
    id: "sub_1",
    customer: "cus_1",
    status,
    start_date: START,
    cancel_at_period_end: false,
    cancel_at: null,
    metadata: CONSENTED,
    items: { data: [...extraItemsFirst.map(item), item(price)] },
  } as unknown as Stripe.Subscription;
}

/** The users row bound to the customer, then the prior subscriptions row. */
function given(prior: Record<string, unknown> | null) {
  h.rows.users = [[{ id: "user_1", email: "buyer@example.invalid" }]];
  h.rows.subscriptions = [prior ? [prior] : []];
}

function writtenTier() {
  const rows = h.upserts.filter((u) => u.table === "subscriptions");
  expect(rows).toHaveLength(1);
  // Insert and conflict paths must agree: a portal switch takes the latter.
  expect(rows[0].set.tier).toBe(rows[0].values.tier);
  return rows[0].values.tier;
}

const subscriptionSelects = () => h.selects.subscriptions ?? 0;

beforeEach(() => {
  vi.stubEnv("STRIPE_PRICE_STANDARD", STANDARD);
  vi.stubEnv("STRIPE_PRICE_MONTHLY", PREMIUM);
  vi.stubEnv("STRIPE_PRICE_SUPERFAN", SUPERFAN);
  h.rows = {};
  h.selects = {};
  h.upserts.length = 0;
  h.sendCapi.mockReset().mockResolvedValue({ ok: true });
  h.capture.mockReset().mockResolvedValue({ ok: true });
  h.markConverted.mockReset().mockResolvedValue(undefined);
  h.sentryMessage.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("mirrorSubscription · a new subscription's tier", () => {
  it.each([
    ["standard", STANDARD, 1499, 14.99],
    ["premium", PREMIUM, 2500, 25],
    ["superfan", SUPERFAN, 4900, 49],
  ] as const)(
    "a purchase on the %s env price writes that tier and reports its real charge once",
    async (tier, priceId, cents, value) => {
      given(null);

      await mirrorSubscription(stripeSub({ id: priceId, unit_amount: cents }));

      expect(writtenTier()).toBe(tier);
      expect(h.sendCapi).toHaveBeenCalledTimes(1);
      expect(h.sendCapi.mock.calls[0][0][0].customData).toMatchObject({
        value,
        currency: "USD",
        // one membership id for every tier (Ads Manager filters on it)
        content_ids: ["matio-membership"],
      });
      expect(h.capture).toHaveBeenCalledTimes(1);
      expect(h.capture.mock.calls[0][0]).toMatchObject({
        event: "subscribe_succeeded",
        properties: { value, plan: "monthly", subscription_tier: tier },
      });
    },
  );

  it("a price that stamps metadata.plan + tier is that tier without an env var", async () => {
    given(null);

    await mirrorSubscription(
      stripeSub({
        id: "price_dummy_new_superfan",
        unit_amount: 4900,
        metadata: { plan: "monthly", tier: "superfan" },
      }),
    );

    expect(writtenTier()).toBe("superfan");
  });

  it("a legacy plan-only price at today's $25 is premium, without a warning", async () => {
    given(null);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await mirrorSubscription(
      stripeSub({
        id: "price_dummy_legacy",
        unit_amount: 2500,
        metadata: { plan: "monthly" },
      }),
    );

    expect(writtenTier()).toBe("premium");
    expect(warn).not.toHaveBeenCalled();
  });

  it("a plan-only price at another amount, with no stored row, lands on the LOWEST tier and warns by ids", async () => {
    given(null);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await mirrorSubscription(
      stripeSub({
        id: "price_dummy_unstamped",
        unit_amount: 1499,
        metadata: { plan: "monthly" },
      }),
    );

    expect(writtenTier()).toBe("standard");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]).toEqual([
      "subscription mirror: membership price carries no tier",
      { subId: "sub_1", priceId: "price_dummy_unstamped" },
    ]);
  });

  it("finds the membership item among several by the tier prices, not by position", async () => {
    given(null);

    await mirrorSubscription(
      stripeSub(
        { id: STANDARD, unit_amount: 1499 },
        { extraItemsFirst: [{ id: "price_dummy_other_product", unit_amount: 300 }] },
      ),
    );

    expect(writtenTier()).toBe("standard");
    expect(h.capture.mock.calls[0][0].properties).toMatchObject({ value: 14.99 });
  });

  it("an unknown price with no stored row is still refused and alerted (#514, unchanged)", async () => {
    given(null);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    await mirrorSubscription(stripeSub({ id: "price_dummy_unknown", unit_amount: 1499 }));

    expect(h.upserts).toEqual([]);
    expect(error.mock.calls[0][0]).toContain("STRIPE_MIRROR_ALERT unknown price");
    expect(h.sentryMessage).toHaveBeenCalledTimes(1);
  });
});

describe("mirrorSubscription · tier changes on an existing row", () => {
  it("a portal upgrade premium → superfan updates the row in place, with no second conversion and no extra read", async () => {
    given({ status: "active", plan: "monthly", tier: "premium" });

    await mirrorSubscription(
      stripeSub({ id: SUPERFAN, unit_amount: 4900 }, { periodStart: START + MONTH }),
    );

    expect(writtenTier()).toBe("superfan");
    expect(h.upserts[0].values.stripeSubscriptionId).toBe("sub_1");
    expect(h.sendCapi).not.toHaveBeenCalled();
    expect(h.capture).not.toHaveBeenCalled();
    // Only the prior row was read: no duplicate guard for a row already in access.
    expect(subscriptionSelects()).toBe(1);
    expect(h.rows.subscriptions).toEqual([]);
  });

  it("a downgrade superfan → standard writes standard", async () => {
    given({ status: "active", plan: "monthly", tier: "superfan" });

    await mirrorSubscription(
      stripeSub({ id: STANDARD, unit_amount: 1499 }, { periodStart: START + MONTH }),
    );

    expect(writtenTier()).toBe("standard");
    expect(h.sendCapi).not.toHaveBeenCalled();
  });

  it("an echo on the same tier writes it again and reports nothing", async () => {
    given({ status: "active", plan: "monthly", tier: "superfan" });

    await mirrorSubscription(
      stripeSub({ id: SUPERFAN, unit_amount: 4900 }, { periodStart: START + MONTH }),
    );

    expect(writtenTier()).toBe("superfan");
    expect(h.sendCapi).not.toHaveBeenCalled();
    expect(h.capture).not.toHaveBeenCalled();
  });

  it("an existing row on an unknown price keeps its stored tier — the one #514 warning, no alert", async () => {
    given({ status: "active", plan: "monthly", tier: "standard" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await mirrorSubscription(
      stripeSub({ id: "price_dummy_unknown", unit_amount: 2500 }, { periodStart: START + MONTH }),
    );

    expect(writtenTier()).toBe("standard");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("unrecognised price");
    expect(h.sentryMessage).not.toHaveBeenCalled();
  });

  it.each(["standard", "premium"] as const)(
    "a plan-only price with no tier keeps the stored %s tier (warned)",
    async (stored) => {
      given({ status: "active", plan: "monthly", tier: stored });
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      await mirrorSubscription(
        stripeSub(
          { id: "price_dummy_unstamped", unit_amount: 1499, metadata: { plan: "monthly" } },
          { periodStart: START + MONTH },
        ),
      );

      expect(writtenTier()).toBe(stored);
      expect(warn.mock.calls.map((c) => c[0])).toEqual([
        "subscription mirror: membership price carries no tier",
      ]);
    },
  );

  it("a stored row read without a tier (an older shape) on the legacy $25 price is premium", async () => {
    given({ status: "active", plan: "monthly" });

    await mirrorSubscription(
      stripeSub(
        { id: "price_dummy_legacy", unit_amount: 2500, metadata: { plan: "monthly" } },
        { periodStart: START + MONTH },
      ),
    );

    expect(writtenTier()).toBe("premium");
  });

  it("unpaid → active on another tier restores access at the new tier without a second conversion", async () => {
    given({ status: "canceled", plan: "monthly", tier: "premium" });

    await mirrorSubscription(
      stripeSub({ id: SUPERFAN, unit_amount: 4900 }, { periodStart: START + 2 * MONTH }),
    );

    expect(writtenTier()).toBe("superfan");
    expect(h.sendCapi).not.toHaveBeenCalled();
    expect(h.capture).not.toHaveBeenCalled();
  });
});
