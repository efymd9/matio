import { beforeEach, describe, expect, it, vi } from "vitest";

// The Stripe webhook's dispatch: WHICH subscription object reaches the mirror
// for each event type. The signature check, the event claim and the mirror
// are spies — their own contracts are pinned elsewhere (lib/log-audit.test.ts
// drives the real route for its logging; lib/subscription-mirror*.test.ts
// pin the mirror). What is pinned here: a created/updated event is mirrored
// from Stripe's CURRENT subscription, so an older snapshot delivered late
// cannot overwrite a newer state; and the claim itself (#515) — processed_at,
// the lease, the release on failure — against a db fake that answers each
// statement from the state seeded per case.

const h = vi.hoisted(() => ({
  constructEvent: vi.fn(),
  retrieve: vi.fn(),
  mirror: vi.fn(),
  sentryException: vi.fn(),
  /** What each claim INSERT carried. */
  claimed: [] as Array<Record<string, unknown>>,
  /** The INSERT conflicts (an existing row) instead of returning one. */
  conflict: false,
  /** What the conflict's SELECT finds: the row, or nothing. */
  existing: [] as Array<{ processedAt: Date | null }>,
  /** Whether the lease takeover UPDATE gets the row back. */
  takeover: false,
  /** The SET of every UPDATE, in order. */
  updates: [] as Array<Record<string, unknown>>,
  /** The where argument of every UPDATE, in the same order. */
  updateWheres: [] as unknown[],
  /** The processed stamp UPDATE fails. */
  stampFails: false,
  /** DELETE attempts, and how many of the first ones fail. */
  released: 0,
  deleteFailures: 0,
}));

vi.mock("@/db", () => ({
  db: {
    insert: () => ({
      values: (v: Record<string, unknown>) => ({
        onConflictDoNothing: () => ({
          returning: async () => {
            h.claimed.push(v);
            return h.conflict ? [] : [{ eventId: v.eventId }];
          },
        }),
      }),
    }),
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => h.existing }) }),
    }),
    update: () => ({
      set: (v: Record<string, unknown>) => ({
        where: (where: unknown) => {
          h.updates.push(v);
          h.updateWheres.push(where);
          if (h.stampFails && "processedAt" in v) {
            return Promise.reject(new Error("connection ended"));
          }
          // Awaited directly (the processed stamp) or through .returning()
          // (the lease takeover).
          return Object.assign(Promise.resolve(), {
            returning: async () => (h.takeover ? [{ eventId: "evt_dummy" }] : []),
          });
        },
      }),
    }),
    delete: () => ({
      where: async () => {
        h.released += 1;
        if (h.released <= h.deleteFailures) {
          throw Object.assign(new Error("connection ended"), { code: "57P01" });
        }
      },
    }),
  },
}));
vi.mock("@sentry/nextjs", () => ({ captureException: h.sentryException }));
vi.mock("@/lib/stripe", () => ({
  getStripe: () => ({
    webhooks: { constructEvent: h.constructEvent },
    subscriptions: { retrieve: h.retrieve },
  }),
}));
vi.mock("@/lib/subscription-mirror", () => ({ mirrorSubscription: h.mirror }));

import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

import { POST } from "./route";

/** A captured drizzle condition, rendered the way Postgres would receive it. */
function render(where: unknown) {
  return new PgDialect().sqlToQuery(where as SQL);
}

const SNAPSHOT_UNPAID = { id: "sub_dummy", object: "subscription", status: "unpaid" };
const CURRENT_ACTIVE = { id: "sub_dummy", object: "subscription", status: "active" };

function deliver(type: string, object: unknown) {
  h.constructEvent.mockReturnValue({ id: "evt_dummy", type, data: { object } });
  return POST(
    new Request("https://matio.test/api/webhooks/stripe", {
      method: "POST",
      headers: { "stripe-signature": "t=1,v1=dummy" },
      body: "{}",
    }) as never,
  );
}

beforeEach(() => {
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_test_dummy");
  h.constructEvent.mockReset();
  h.retrieve.mockReset().mockResolvedValue(CURRENT_ACTIVE);
  h.mirror.mockReset().mockResolvedValue(undefined);
  h.sentryException.mockReset();
  h.claimed.length = 0;
  h.conflict = false;
  h.existing = [];
  h.takeover = false;
  h.stampFails = false;
  h.updates.length = 0;
  h.updateWheres.length = 0;
  h.released = 0;
  h.deleteFailures = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("Stripe webhook · which subscription state is mirrored", () => {
  it.each(["customer.subscription.created", "customer.subscription.updated"])(
    "%s mirrors Stripe's current subscription, not the event's snapshot — a late `unpaid` snapshot cannot overwrite an `active` one",
    async (type) => {
      const res = await deliver(type, SNAPSHOT_UNPAID);

      expect(res.status).toBe(200);
      expect(h.retrieve).toHaveBeenCalledWith("sub_dummy");
      expect(h.mirror).toHaveBeenCalledTimes(1);
      expect(h.mirror).toHaveBeenCalledWith(CURRENT_ACTIVE);
      expect(h.released).toBe(0);
    },
  );

  it("customer.subscription.deleted mirrors its own snapshot — a canceled subscription is terminal", async () => {
    const deleted = { id: "sub_dummy", object: "subscription", status: "canceled" };

    const res = await deliver("customer.subscription.deleted", deleted);

    expect(res.status).toBe(200);
    expect(h.retrieve).not.toHaveBeenCalled();
    expect(h.mirror).toHaveBeenCalledWith(deleted);
  });

  it("a failed retrieve answers 500 and releases the event claim, so Stripe retries", async () => {
    h.retrieve.mockRejectedValue(
      Object.assign(new Error("connection reset"), { type: "StripeConnectionError" }),
    );

    const res = await deliver("customer.subscription.updated", SNAPSHOT_UNPAID);

    expect(res.status).toBe(500);
    expect(h.mirror).not.toHaveBeenCalled();
    expect(h.claimed.map((v) => v.eventId)).toEqual(["evt_dummy"]);
    expect(h.released).toBe(1);
  });
});

/** The UPDATE that stamps the event finished. */
const stamped = () => h.updates.filter((v) => "processedAt" in v);
/** The UPDATE that takes an expired claim over. */
const takenOver = () => h.updates.filter((v) => "receivedAt" in v);

describe("Stripe webhook · the event claim survives a crash (#515)", () => {
  it("claims a new event with processed_at NULL and stamps it once the handler finished", async () => {
    const res = await deliver("customer.subscription.updated", SNAPSHOT_UNPAID);

    expect(res.status).toBe(200);
    // Explicit NULL: an omitted value would take the column's default, which
    // reads as "processed" before the work has run.
    expect(h.claimed).toEqual([{ eventId: "evt_dummy", processedAt: null }]);
    expect(h.mirror).toHaveBeenCalledTimes(1);
    expect(stamped()).toHaveLength(1);
    expect(takenOver()).toHaveLength(0);
    expect(h.released).toBe(0);
  });

  it.each([
    ["an event type the route ignores", "customer.created", { id: "cus_dummy" }],
    [
      "a checkout session the mirror has nothing to do for",
      "checkout.session.completed",
      { id: "cs_test_dummy", mode: "payment" },
    ],
  ])("stamps processed_at after %s too", async (_label, type, object) => {
    const res = await deliver(type, object);

    expect(res.status).toBe(200);
    expect(h.mirror).not.toHaveBeenCalled();
    expect(stamped()).toHaveLength(1);
  });

  it("a duplicate of a processed event answers 200 without running the handler", async () => {
    h.conflict = true;
    h.existing = [{ processedAt: new Date("2026-12-01T00:00:00Z") }];

    const res = await deliver("customer.subscription.updated", SNAPSHOT_UNPAID);

    expect(res.status).toBe(200);
    expect(h.retrieve).not.toHaveBeenCalled();
    expect(h.mirror).not.toHaveBeenCalled();
    expect(h.updates).toHaveLength(0);
    expect(h.released).toBe(0);
  });

  it("a fresh unfinished claim answers 503 and leaves the event to its owner", async () => {
    h.conflict = true;
    h.existing = [{ processedAt: null }];
    h.takeover = false; // younger than the lease: the conditional UPDATE matches nothing

    const res = await deliver("customer.subscription.updated", SNAPSHOT_UNPAID);

    expect(res.status).toBe(503);
    expect(takenOver()).toHaveLength(1);
    expect(h.retrieve).not.toHaveBeenCalled();
    expect(h.mirror).not.toHaveBeenCalled();
    expect(stamped()).toHaveLength(0);
    expect(h.released).toBe(0);
  });

  it("a claim released between the insert and the read answers 503, so Stripe's retry claims it afresh", async () => {
    h.conflict = true;
    h.existing = [];

    const res = await deliver("customer.subscription.updated", SNAPSHOT_UNPAID);

    expect(res.status).toBe(503);
    expect(h.updates).toHaveLength(0);
    expect(h.mirror).not.toHaveBeenCalled();
  });

  it("an unfinished claim older than the lease is taken over, processed and stamped", async () => {
    h.conflict = true;
    h.existing = [{ processedAt: null }];
    h.takeover = true;

    const res = await deliver("customer.subscription.updated", SNAPSHOT_UNPAID);

    expect(res.status).toBe(200);
    expect(takenOver()).toHaveLength(1);
    expect(h.mirror).toHaveBeenCalledWith(CURRENT_ACTIVE);
    expect(stamped()).toHaveLength(1);
    expect(h.released).toBe(0);
  });

  it("the takeover UPDATE matches only this event, still unprocessed, claimed longer ago than the 10-minute lease; the stamp targets this event", async () => {
    h.conflict = true;
    h.existing = [{ processedAt: null }];
    h.takeover = true;

    const res = await deliver("customer.subscription.updated", SNAPSHOT_UNPAID);

    expect(res.status).toBe(200);
    expect(h.updates).toHaveLength(2);
    expect("receivedAt" in h.updates[0]).toBe(true);
    expect("processedAt" in h.updates[1]).toBe(true);

    const takeover = render(h.updateWheres[0]);
    // Each half is load-bearing: without the processed_at check a finished
    // event would run again; without the age check a live claim would be
    // taken from its owner.
    expect(takeover.sql).toBe(
      '("stripe_events"."event_id" = $1 and "stripe_events"."processed_at" is null and "stripe_events"."received_at" < now() - make_interval(mins => $2::int))',
    );
    expect(takeover.params).toEqual(["evt_dummy", 10]);

    const stamp = render(h.updateWheres[1]);
    expect(stamp.sql).toBe('"stripe_events"."event_id" = $1');
    expect(stamp.params).toEqual(["evt_dummy"]);
  });

  it("a handler error releases the claim and answers 500, without a processed stamp", async () => {
    h.mirror.mockRejectedValue(new Error("mirror failed for sub_dummy"));

    const res = await deliver("customer.subscription.updated", SNAPSHOT_UNPAID);

    expect(res.status).toBe(500);
    expect(stamped()).toHaveLength(0);
    expect(h.released).toBe(1);
    expect(h.sentryException).not.toHaveBeenCalled();
  });

  it("a release that fails once is retried and succeeds — no alert", async () => {
    h.mirror.mockRejectedValue(new Error("mirror failed for sub_dummy"));
    h.deleteFailures = 1;

    const res = await deliver("customer.subscription.updated", SNAPSHOT_UNPAID);

    expect(res.status).toBe(500);
    expect(h.released).toBe(2);
    expect(h.sentryException).not.toHaveBeenCalled();
    expect(vi.mocked(console.error).mock.calls.flat().join(" ")).not.toContain(
      "STRIPE_WEBHOOK_ALERT",
    );
  });

  it("a release that fails twice answers 500, reports to Sentry and prints the alert by event id and type", async () => {
    h.mirror.mockRejectedValue(new Error("mirror failed for sub_dummy"));
    h.deleteFailures = 2;

    const res = await deliver("customer.subscription.updated", SNAPSHOT_UNPAID);

    expect(res.status).toBe(500);
    expect(h.released).toBe(2);
    expect(h.sentryException).toHaveBeenCalledTimes(1);
    expect(h.sentryException.mock.calls[0][1]).toMatchObject({
      tags: { eventId: "evt_dummy", eventType: "customer.subscription.updated" },
    });
    const alert = vi
      .mocked(console.error)
      .mock.calls.find((call) => String(call[0]).startsWith("STRIPE_WEBHOOK_ALERT claim stuck"));
    expect(alert).toBeDefined();
    expect(alert?.[1]).toEqual({
      eventId: "evt_dummy",
      eventType: "customer.subscription.updated",
    });
  });

  it("a failed processed stamp releases the claim, so the finished event is retried rather than left unfinished", async () => {
    h.stampFails = true;

    const res = await deliver("customer.subscription.updated", SNAPSHOT_UNPAID);

    expect(res.status).toBe(500);
    expect(h.mirror).toHaveBeenCalledTimes(1);
    expect(h.released).toBe(1);
  });
});
