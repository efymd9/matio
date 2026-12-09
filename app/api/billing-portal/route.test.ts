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
  select: vi.fn(),
  /** The where argument of every subscriptions read. */
  wheres: [] as unknown[],
  create: vi.fn(),
  list: vi.fn(),
  sentry: vi.fn(),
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
vi.mock("@sentry/nextjs", () => ({ captureException: h.sentry }));

import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

import { GET } from "./route";

const ORIGIN = "https://matio.test";

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
  h.user = null;
  h.getUser.mockReset().mockImplementation(async () => h.user);
  h.paymentsOn = true;
  h.rows = [];
  h.select.mockReset().mockImplementation(() => ({
    from: () => ({
      where: (where: unknown) => {
        h.wheres.push(where);
        return { limit: async () => h.rows };
      },
    }),
  }));
  h.wheres.length = 0;
  h.create.mockReset();
  h.list.mockReset().mockResolvedValue({ data: [] });
  h.sentry.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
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
