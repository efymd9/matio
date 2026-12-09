import { beforeEach, describe, expect, it, vi } from "vitest";

// The Stripe webhook's dispatch: WHICH subscription object reaches the mirror
// for each event type. The signature check, the event claim and the mirror
// are spies — their own contracts are pinned elsewhere (lib/log-audit.test.ts
// drives the real route for its logging; lib/subscription-mirror*.test.ts
// pin the mirror). What is pinned here: a created/updated event is mirrored
// from Stripe's CURRENT subscription, so an older snapshot delivered late
// cannot overwrite a newer state.

const h = vi.hoisted(() => ({
  constructEvent: vi.fn(),
  retrieve: vi.fn(),
  mirror: vi.fn(),
  claimed: [] as string[],
  released: 0,
}));

vi.mock("@/db", () => ({
  db: {
    insert: () => ({
      values: (v: { eventId: string }) => ({
        onConflictDoNothing: () => ({
          returning: async () => {
            h.claimed.push(v.eventId);
            return [{ eventId: v.eventId }];
          },
        }),
      }),
    }),
    delete: () => ({
      where: async () => {
        h.released += 1;
      },
    }),
  },
}));
vi.mock("@/lib/stripe", () => ({
  getStripe: () => ({
    webhooks: { constructEvent: h.constructEvent },
    subscriptions: { retrieve: h.retrieve },
  }),
}));
vi.mock("@/lib/subscription-mirror", () => ({ mirrorSubscription: h.mirror }));

import { POST } from "./route";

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
  h.claimed.length = 0;
  h.released = 0;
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
    expect(h.claimed).toEqual(["evt_dummy"]);
    expect(h.released).toBe(1);
  });
});
