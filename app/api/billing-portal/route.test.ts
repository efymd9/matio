import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// /api/billing-portal answers with a redirect on EVERY branch, and every one
// of them is a statement about one person — signed in or not, has a Stripe
// customer or not. None of that may be stored: not by the browser, not by
// anything between it and us. Before #266 only the Stripe branch said so.
//
// Everything the route reaches for is faked; what is under test is where each
// branch sends the viewer and the Cache-Control it carries. No Stripe call is
// ever made — `create` and `list` are vi.fns, and the one database read (the
// person's subscription rows, any status) answers `h.rows`.
const h = vi.hoisted(() => ({
  user: null as { id: string; stripeCustomerId: string | null } | null,
  getUser: vi.fn(),
  paymentsOn: true,
  rows: [] as { id: string }[],
  /** The live row a `?flow=plan` deep link opens on (#537). */
  liveRows: [] as { stripeSubscriptionId: string }[],
  select: vi.fn(),
  /** The where argument of every subscriptions read. */
  wheres: [] as unknown[],
  /** The where argument of the live-subscription read (#537). */
  liveWheres: [] as unknown[],
  create: vi.fn(),
  list: vi.fn(),
  sentry: vi.fn(),
  sentryMessage: vi.fn(),
}));

vi.mock("@/lib/admin", () => ({
  getOrSyncCurrentUser: h.getUser,
}));
vi.mock("@/lib/free-mode", () => ({
  paymentsEnabled: () => h.paymentsOn,
}));
vi.mock("@/lib/stripe", () => ({
  getStripe: () => ({
    billingPortal: { sessions: { create: h.create } },
    subscriptions: { list: h.list },
  }),
}));
vi.mock("@/db", () => ({ db: { select: h.select } }));
vi.mock("@sentry/nextjs", () => ({
  captureException: h.sentry,
  captureMessage: h.sentryMessage,
}));

import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { NextRequest } from "next/server";
import Stripe from "stripe";

import { GET as route } from "./route";

const ORIGIN = "https://matio.test";

/** The route called the way Next calls it — `query` is the search string. */
function GET(query = "") {
  return route(new NextRequest(`${ORIGIN}/api/billing-portal${query}`));
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
  h.user = null;
  h.getUser.mockReset().mockImplementation(async () => h.user);
  h.paymentsOn = true;
  h.rows = [];
  h.liveRows = [];
  // Two reads, told apart by what they select: any row of the person (`id`)
  // and, for a deep link only, the live one (`stripeSubscriptionId`).
  h.select.mockReset().mockImplementation((fields: object) => ({
    from: () => ({
      where: (where: unknown) => {
        const live = "stripeSubscriptionId" in fields;
        (live ? h.liveWheres : h.wheres).push(where);
        return { limit: async () => (live ? h.liveRows : h.rows) };
      },
    }),
  }));
  h.wheres.length = 0;
  h.liveWheres.length = 0;
  h.create.mockReset();
  h.list.mockReset().mockResolvedValue({ data: [] });
  h.sentry.mockReset();
  h.sentryMessage.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("GET /api/billing-portal — no redirect is ever cacheable (#266)", () => {
  it("anonymous: home, no-store, and Stripe is never asked", async () => {
    const res = await GET();

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/`);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(h.create).not.toHaveBeenCalled();
  });

  it("signed in without a Stripe customer, payments on: /subscribe, no-store", async () => {
    h.user = { id: "user_1", stripeCustomerId: null };

    const res = await GET();

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/subscribe`);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(h.create).not.toHaveBeenCalled();
  });

  it("signed in without a Stripe customer, payments off: home (no double hop), no-store", async () => {
    // /subscribe itself bounces home in free mode — the route skips that hop.
    h.user = { id: "user_1", stripeCustomerId: null };
    h.paymentsOn = false;

    const res = await GET();

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/`);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(h.create).not.toHaveBeenCalled();
  });

  it("with a Stripe customer and a subscription row: the portal session's own URL, no-store", async () => {
    h.user = { id: "user_1", stripeCustomerId: "cus_dummy" };
    h.rows = [{ id: "row_active" }];
    h.create.mockResolvedValue({
      url: "https://billing.stripe.test/p/session/dummy",
    });

    const res = await GET();

    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.create).toHaveBeenCalledWith({
      customer: "cus_dummy",
      return_url: `${ORIGIN}/`,
    });
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "https://billing.stripe.test/p/session/dummy",
    );
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});

// A customer id is no proof there is anything to manage: the signed-in
// checkout creates the Stripe Customer when /checkout mounts, before any
// payment (#515 №100). The portal opens only for someone with a subscription —
// in our rows, or, when the mirror has none, at Stripe.
describe("GET /api/billing-portal — a customer id alone does not open the portal (#515)", () => {
  const portal = "https://billing.stripe.test/p/session/dummy";

  beforeEach(() => {
    h.user = { id: "user_1", stripeCustomerId: "cus_dummy" };
    h.create.mockResolvedValue({ url: portal });
  });

  it("no rows and nothing at Stripe, payments on: /subscribe, no-store, no portal session", async () => {
    const res = await GET();

    expect(h.list).toHaveBeenCalledWith({
      customer: "cus_dummy",
      status: "all",
      limit: 1,
    });
    expect(res.headers.get("location")).toBe(`${ORIGIN}/subscribe`);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(h.create).not.toHaveBeenCalled();
  });

  it("no rows and nothing at Stripe, payments off: home, no-store, no portal session", async () => {
    h.paymentsOn = false;

    const res = await GET();

    expect(res.headers.get("location")).toBe(`${ORIGIN}/`);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(h.create).not.toHaveBeenCalled();
  });

  it("no rows but a subscription at Stripe (the mirror lagged or refused it): the portal", async () => {
    h.list.mockResolvedValue({ data: [{ id: "sub_dummy" }] });

    const res = await GET();

    expect(h.create).toHaveBeenCalledTimes(1);
    expect(res.headers.get("location")).toBe(portal);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("a canceled row is enough — a former subscriber still reaches their invoices, and Stripe is not asked", async () => {
    h.rows = [{ id: "row_canceled" }];

    const res = await GET();

    // Any row of this person, whatever its status or period: the read must
    // carry no status and no period condition, or a canceled row would not
    // be found.
    expect(h.wheres).toHaveLength(1);
    const read = new PgDialect().sqlToQuery(h.wheres[0] as SQL);
    expect(read.sql).toBe('"subscriptions"."user_id" = $1');
    expect(read.params).toEqual([h.user?.id]);
    expect(h.list).not.toHaveBeenCalled();
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(res.headers.get("location")).toBe(portal);
  });
});

describe("GET /api/billing-portal — a failure lands on /support, never a bare 500 (#515)", () => {
  it("the portal session cannot be created: /support, no-store, logged by class, reported to Sentry, tried once", async () => {
    h.user = { id: "user_1", stripeCustomerId: "cus_dummy" };
    h.rows = [{ id: "row_active" }];
    h.create.mockRejectedValue(
      Object.assign(new Error("No such customer: 'cus_dummy'"), {
        name: "StripeInvalidRequestError",
        code: "resource_missing",
        statusCode: 404,
      }),
    );

    const res = await GET();

    expect(h.create).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/support`);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(console.error).toHaveBeenCalledWith("billing-portal: failed", {
      userId: "user_1",
      name: "StripeInvalidRequestError",
      code: "resource_missing",
      statusCode: 404,
    });
    expect(h.sentry).toHaveBeenCalledTimes(1);
    expect(h.sentry.mock.calls[0][1]).toEqual({
      level: "error",
      tags: {
        userId: "user_1",
        name: "StripeInvalidRequestError",
        code: "resource_missing",
      },
    });
  });

  it("the user sync throws: /support, no-store, reported with no user id", async () => {
    h.getUser.mockRejectedValue(new Error("clerk unavailable"));

    const res = await GET();

    expect(res.headers.get("location")).toBe(`${ORIGIN}/support`);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(h.sentry).toHaveBeenCalledTimes(1);
    expect(h.sentry.mock.calls[0][1].tags).toMatchObject({
      userId: "none",
      code: "none",
    });
    expect(h.select).not.toHaveBeenCalled();
    expect(h.create).not.toHaveBeenCalled();
  });

  it("the subscription read throws: /support, and Stripe is never asked", async () => {
    h.user = { id: "user_1", stripeCustomerId: "cus_dummy" };
    h.select.mockImplementation(() => {
      throw new Error("connection terminated");
    });

    const res = await GET();

    expect(res.headers.get("location")).toBe(`${ORIGIN}/support`);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(h.list).not.toHaveBeenCalled();
    expect(h.create).not.toHaveBeenCalled();
  });
});

// The tiers configuration (#537): an API-created portal configuration named
// by STRIPE_PORTAL_CONFIGURATION, plus an optional plan-switch deep link.
// Unset, the call must be today's exactly — the launch switch is the env var,
// and unsetting it is the rollback.
describe("GET /api/billing-portal — the tiers configuration (#537)", () => {
  const portal = "https://billing.stripe.test/p/session/dummy";
  const CONFIG = "bpc_dummy_tiers";
  const base = { customer: "cus_dummy", return_url: `${ORIGIN}/` };
  const planFlow = {
    type: "subscription_update",
    subscription_update: { subscription: "sub_live" },
    after_completion: {
      type: "redirect",
      redirect: { return_url: `${ORIGIN}/` },
    },
  };
  /** A refusal the way the SDK builds one from Stripe's answer. */
  const refusal = () =>
    new Stripe.errors.StripeInvalidRequestError({
      message: "This subscription cannot be updated through the portal",
      code: "parameter_invalid",
      statusCode: 400,
    } as never);

  beforeEach(() => {
    h.user = { id: "user_1", stripeCustomerId: "cus_dummy" };
    h.rows = [{ id: "row_active" }];
    h.liveRows = [{ stripeSubscriptionId: "sub_live" }];
    h.create.mockResolvedValue({ url: portal });
  });

  it("unset: exactly { customer, return_url } — no configuration key, no deep link, even when one is asked for", async () => {
    vi.stubEnv("STRIPE_PORTAL_CONFIGURATION", undefined);

    const res = await GET("?flow=plan");

    expect(h.create).toHaveBeenCalledTimes(1);
    expect(Object.keys(h.create.mock.calls[0][0]).sort()).toEqual([
      "customer",
      "return_url",
    ]);
    expect(h.create.mock.calls[0][0]).toEqual(base);
    // No configuration, no reason to look for the live row.
    expect(h.liveWheres).toHaveLength(0);
    expect(res.headers.get("location")).toBe(portal);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("whitespace only counts as unset", async () => {
    vi.stubEnv("STRIPE_PORTAL_CONFIGURATION", "   ");

    await GET();

    expect(h.create.mock.calls[0][0]).toEqual(base);
  });

  it("set: the session names the configuration, trimmed", async () => {
    vi.stubEnv("STRIPE_PORTAL_CONFIGURATION", ` ${CONFIG} `);

    const res = await GET();

    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.create.mock.calls[0][0]).toEqual({ ...base, configuration: CONFIG });
    expect(h.liveWheres).toHaveLength(0);
    expect(res.headers.get("location")).toBe(portal);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("payments off: the default configuration even when the variable is set — the tiers are a payment surface", async () => {
    vi.stubEnv("STRIPE_PORTAL_CONFIGURATION", CONFIG);
    h.paymentsOn = false;

    await GET("?flow=plan");

    expect(h.create.mock.calls[0][0]).toEqual(base);
    expect(h.liveWheres).toHaveLength(0);
  });

  it("?flow=plan with a live row: the plan-switch deep link on that subscription, read by the access gate's own predicate", async () => {
    vi.stubEnv("STRIPE_PORTAL_CONFIGURATION", CONFIG);

    const res = await GET("?flow=plan");

    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.create.mock.calls[0][0]).toEqual({
      ...base,
      configuration: CONFIG,
      flow_data: planFlow,
    });
    expect(h.liveWheres).toHaveLength(1);
    const read = new PgDialect().sqlToQuery(h.liveWheres[0] as SQL);
    expect(read.sql).toBe(
      '("subscriptions"."user_id" = $1 and ("subscriptions"."status" in ($2, $3, $4) and "subscriptions"."current_period_end" > $5))',
    );
    expect(read.params.slice(0, 4)).toEqual([
      "user_1",
      "active",
      "trialing",
      "past_due",
    ]);
    expect(res.headers.get("location")).toBe(portal);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("?flow=plan without a live row: the configuration, no deep link", async () => {
    vi.stubEnv("STRIPE_PORTAL_CONFIGURATION", CONFIG);
    h.liveRows = [];

    await GET("?flow=plan");

    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.create.mock.calls[0][0]).toEqual({ ...base, configuration: CONFIG });
  });

  it("any other flow value is ignored — no read, no deep link", async () => {
    vi.stubEnv("STRIPE_PORTAL_CONFIGURATION", CONFIG);

    await GET("?flow=cancel");

    expect(h.liveWheres).toHaveLength(0);
    expect(h.create.mock.calls[0][0]).toEqual({ ...base, configuration: CONFIG });
  });

  it("a refused deep link steps down to the configuration alone — a warning by id and code, not a Sentry event", async () => {
    vi.stubEnv("STRIPE_PORTAL_CONFIGURATION", CONFIG);
    h.create.mockRejectedValueOnce(refusal()).mockResolvedValueOnce({ url: portal });

    const res = await GET("?flow=plan");

    expect(h.create).toHaveBeenCalledTimes(2);
    expect(h.create.mock.calls[1][0]).toEqual({ ...base, configuration: CONFIG });
    expect(console.warn).toHaveBeenCalledWith("billing-portal: plan flow refused", {
      userId: "user_1",
      name: "Error",
      code: "parameter_invalid",
      statusCode: 400,
    });
    expect(h.sentry).not.toHaveBeenCalled();
    expect(h.sentryMessage).not.toHaveBeenCalled();
    expect(res.headers.get("location")).toBe(portal);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("refused again: the default configuration, with a Sentry warning — never /support", async () => {
    vi.stubEnv("STRIPE_PORTAL_CONFIGURATION", CONFIG);
    h.create
      .mockRejectedValueOnce(refusal())
      .mockRejectedValueOnce(refusal())
      .mockResolvedValueOnce({ url: portal });

    const res = await GET("?flow=plan");

    expect(h.create).toHaveBeenCalledTimes(3);
    expect(h.create.mock.calls[2][0]).toEqual(base);
    expect(console.warn).toHaveBeenCalledWith(
      "billing-portal: fallback to default configuration",
      { userId: "user_1", name: "Error", code: "parameter_invalid", statusCode: 400 },
    );
    expect(h.sentryMessage).toHaveBeenCalledTimes(1);
    expect(h.sentryMessage).toHaveBeenCalledWith(
      "billing-portal: fallback to default configuration",
      {
        level: "warning",
        tags: { userId: "user_1", fallback: "portal_default", code: "parameter_invalid" },
      },
    );
    expect(h.sentry).not.toHaveBeenCalled();
    expect(res.headers.get("location")).toBe(portal);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("a refused configuration without a deep link goes straight to the default configuration", async () => {
    vi.stubEnv("STRIPE_PORTAL_CONFIGURATION", CONFIG);
    h.create.mockRejectedValueOnce(refusal()).mockResolvedValueOnce({ url: portal });

    const res = await GET();

    expect(h.create).toHaveBeenCalledTimes(2);
    expect(h.create.mock.calls[1][0]).toEqual(base);
    expect(h.sentryMessage).toHaveBeenCalledTimes(1);
    expect(res.headers.get("location")).toBe(portal);
  });

  it("the default configuration refusing too: /support, as before", async () => {
    vi.stubEnv("STRIPE_PORTAL_CONFIGURATION", CONFIG);
    h.create.mockRejectedValue(refusal());

    const res = await GET("?flow=plan");

    expect(h.create).toHaveBeenCalledTimes(3);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/support`);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(h.sentry).toHaveBeenCalledTimes(1);
  });

  it("a failure that is not a refusal is not retried: /support", async () => {
    vi.stubEnv("STRIPE_PORTAL_CONFIGURATION", CONFIG);
    h.create.mockRejectedValue(
      new Stripe.errors.StripeAPIError({ message: "boom", statusCode: 500 } as never),
    );

    const res = await GET("?flow=plan");

    expect(h.create).toHaveBeenCalledTimes(1);
    expect(console.warn).not.toHaveBeenCalled();
    expect(h.sentryMessage).not.toHaveBeenCalled();
    expect(res.headers.get("location")).toBe(`${ORIGIN}/support`);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});
