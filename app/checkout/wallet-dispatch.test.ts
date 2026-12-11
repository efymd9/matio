import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// What a real session builder does on its way to a session: Stripe's
// `checkout.sessions.create` and the two checkout-intent events (Meta CAPI
// `InitiateCheckout`, PostHog `checkout_started`). The builder stand-ins below
// fire all three, and the event modules are spied too, so the multi-tier gate
// tests (#552) fail whether a builder is reached past the gate OR an intent
// event is fired straight from the dispatcher.
const intent = vi.hoisted(() => ({
  stripeCreate: vi.fn(),
  sendCapiEvents: vi.fn(async () => undefined),
  captureServerEvent: vi.fn(async () => undefined),
}));
function fireIntent() {
  intent.stripeCreate();
  void intent.sendCapiEvents();
  void intent.captureServerEvent();
}
vi.mock("@/lib/meta-capi", () => ({ sendCapiEvents: intent.sendCapiEvents }));
vi.mock("@/lib/posthog-server", () => ({
  captureServerEvent: intent.captureServerEvent,
}));

// The dispatcher in front of the paywall's wallet button. Tiny, but it owns
// the one thing the client must never decide for itself: WHO the buyer is.
const h = vi.hoisted(() => ({
  authUserId: "user_1" as string | null,
  authCalls: [] as unknown[],
  // The signed-in /checkout builder — a test swaps its answer or its throw.
  createAuthCheckoutSession: vi.fn(async (): Promise<unknown> => ({
    kind: "embedded" as const,
    clientSecret: "x",
    sessionId: "cs_test_1",
  })),
  createGuestCheckoutSession: vi.fn(async (): Promise<unknown> => ({
    kind: "redirect" as const,
    to: "/",
  })),
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: h.authUserId }),
}));

vi.mock("@/app/subscribe/actions", () => ({
  createAuthCheckoutSession: h.createAuthCheckoutSession,
  createAuthWalletCheckoutSession: async (
    input: unknown,
    consentAccepted: boolean,
  ) => {
    h.authCalls.push({ input, consentAccepted });
    fireIntent();
    return {
      kind: "wallet" as const,
      clientSecret: "cs_secret",
      sessionId: "cs_test_1",
      returnUrl: "https://matio.tv/watch/x?cs=cs_test_1",
    };
  },
}));

vi.mock("@/app/subscribe/guest-actions", () => ({
  createGuestCheckoutSession: h.createGuestCheckoutSession,
}));

// The refocus probe (#217): its one Stripe call, the users row it binds a
// signed-in caller to, and the checkout_claim cookie it binds a guest to.
const probe = vi.hoisted(() => ({
  retrieve: vi.fn(async (id: string) => ({ id, status: "open" })),
  // The Stripe session the fake returns — customer + client_reference_id are
  // what the binding compares against.
  session: {
    customer: "cus_mine" as string | { id: string } | null,
    client_reference_id: null as string | null,
    status: "open" as string,
  },
  userCustomerId: "cus_mine" as string | null,
  claimCookie: null as string | null,
}));
// `create` is the same spy the builder stand-ins fire (see `intent` above).
vi.mock("@/lib/stripe", () => ({
  getStripe: () => ({
    checkout: { sessions: { retrieve: probe.retrieve, create: intent.stripeCreate } },
  }),
}));

// The watch-flow validation the multi-tier gate reads on its way back to the
// chooser (#552): it echoes a published show / ready episode, and records
// that it was asked — the DB is read only when the gate redirects.
const target = vi.hoisted(() => ({
  resolve: vi.fn(async (input: { show?: unknown; ep?: unknown; resume?: unknown }) => ({
    showSlug: typeof input.show === "string" ? input.show : null,
    episodeId: typeof input.ep === "string" ? input.ep : null,
    resume: typeof input.resume === "string" && input.resume ? input.resume : null,
  })),
}));
vi.mock("@/lib/checkout-target", () => ({
  resolveCheckoutTarget: target.resolve,
}));
vi.mock("@/db", () => {
  const chain = {
    from: () => chain,
    where: () => chain,
    limit: async () =>
      probe.userCustomerId === undefined
        ? []
        : [{ stripeCustomerId: probe.userCustomerId }],
  };
  return { db: { select: () => chain } };
});
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "checkout_claim" && probe.claimCookie
        ? { value: probe.claimCookie }
        : undefined,
  }),
}));
vi.mock("@/lib/guest-checkout", () => ({ CHECKOUT_CLAIM_COOKIE: "checkout_claim" }));

import { CheckoutRateLimitedError } from "@/lib/checkout-session";
import {
  checkoutSessionState,
  createCheckoutSession,
  createWalletCheckoutSession,
} from "./actions";

const INPUT = { show: "the-scarlet-oath", ep: "ep-3", resume: null };

beforeEach(() => {
  h.authUserId = "user_1";
  h.authCalls = [];
  h.createAuthCheckoutSession.mockReset().mockImplementation(async () => {
    fireIntent();
    return { kind: "embedded", clientSecret: "x", sessionId: "cs_test_1" };
  });
  h.createGuestCheckoutSession.mockReset().mockImplementation(async () => {
    fireIntent();
    return { kind: "redirect", to: "/" };
  });
  probe.session = { customer: "cus_mine", client_reference_id: null, status: "open" };
  probe.userCustomerId = "cus_mine";
  probe.claimCookie = null;
  probe.retrieve.mockReset().mockImplementation(async (id: string) => ({
    id,
    ...probe.session,
  }));
  intent.stripeCreate.mockReset();
  intent.sendCapiEvents.mockClear();
  intent.captureServerEvent.mockClear();
  target.resolve.mockClear();
  vi.stubEnv("PAYMENTS_ENABLED", "1");
  // One tier on sale — production until the tier launch (#537).
  vi.stubEnv("STRIPE_PRICE_MONTHLY", "price_dummy_monthly");
  vi.stubEnv("STRIPE_PRICE_STANDARD", "");
  vi.stubEnv("STRIPE_PRICE_SUPERFAN", "");
});
afterEach(() => vi.unstubAllEnvs());

function sellAllTiers() {
  vi.stubEnv("STRIPE_PRICE_STANDARD", "price_dummy_standard");
  vi.stubEnv("STRIPE_PRICE_SUPERFAN", "price_dummy_superfan");
}

// No Stripe session, no InitiateCheckout, no checkout_started (#552 criteria).
function expectNoIntent() {
  expect(intent.stripeCreate).not.toHaveBeenCalled();
  expect(intent.sendCapiEvents).not.toHaveBeenCalled();
  expect(intent.captureServerEvent).not.toHaveBeenCalled();
}

const WATCH = { show: "the-scarlet-oath", ep: "ep-3", resume: "128" };
const BACK = "show=the-scarlet-oath&ep=ep-3&resume=128";

describe("checkoutSessionState — the /checkout tab's refocus probe (#217)", () => {
  it("answers closed for the signed-in buyer's own session once it is no longer open", async () => {
    probe.session.status = "expired";

    expect(await checkoutSessionState("cs_test_1")).toBe("closed");
    expect(probe.retrieve).toHaveBeenCalledWith("cs_test_1");
  });

  it("answers open for the buyer's own live session", async () => {
    expect(await checkoutSessionState("cs_test_1")).toBe("open");
  });

  it("answers open about SOMEBODY ELSE's session, even when that session is dead", async () => {
    // A signed-in caller probing a foreign `cs_…` learns nothing: the
    // session sits on another customer, so the answer is the neutral one.
    probe.session = { customer: "cus_theirs", client_reference_id: null, status: "expired" };

    expect(await checkoutSessionState("cs_test_1")).toBe("open");
  });

  it("binds a guest through the checkout_claim cookie — their own session answers its real status", async () => {
    // The pay-first buyer has no account and no customer of ours; the
    // session carries their claim token as client_reference_id (the same
    // check /welcome makes before minting a sign-in ticket).
    h.authUserId = null;
    probe.claimCookie = "claim-token-1";
    probe.session = {
      customer: null,
      client_reference_id: "claim-token-1",
      status: "expired",
    };

    expect(await checkoutSessionState("cs_test_1")).toBe("closed");
  });

  it("answers open for a guest whose cookie does not match the session", async () => {
    h.authUserId = null;
    probe.claimCookie = "claim-token-1";
    probe.session = {
      customer: null,
      client_reference_id: "claim-token-2",
      status: "expired",
    };

    expect(await checkoutSessionState("cs_test_1")).toBe("open");
  });

  it("answers open for an anonymous caller with no cookie — WITHOUT asking Stripe", async () => {
    // The cheap checks come first: nobody can use this action to make the
    // server look up arbitrary session ids on their behalf.
    h.authUserId = null;
    probe.claimCookie = null;

    expect(await checkoutSessionState("cs_test_1")).toBe("open");
    expect(probe.retrieve).not.toHaveBeenCalled();
  });

  it("answers open for a signed-in buyer with no Stripe customer yet and no cookie — without asking Stripe", async () => {
    // No customer means no session of ours can be theirs.
    probe.userCustomerId = null;

    expect(await checkoutSessionState("cs_test_1")).toBe("open");
    expect(probe.retrieve).not.toHaveBeenCalled();
  });

  it("answers open — leaving the form alone — when Stripe cannot be reached", async () => {
    // A failed probe must never tear down a form that works; the buyer's own
    // submit still tells the truth.
    probe.retrieve.mockRejectedValue(new Error("stripe down"));

    expect(await checkoutSessionState("cs_test_1")).toBe("open");
  });

  it("refuses an id that is not shaped like a session id, without asking Stripe", async () => {
    expect(await checkoutSessionState("<script>")).toBe("open");
    expect(probe.retrieve).not.toHaveBeenCalled();
  });

  it("answers open while payments are off, without asking Stripe", async () => {
    vi.stubEnv("PAYMENTS_ENABLED", "");

    expect(await checkoutSessionState("cs_test_1")).toBe("open");
    expect(probe.retrieve).not.toHaveBeenCalled();
  });
});

describe("createCheckoutSession — the /checkout dispatcher (#233)", () => {
  it("answers the rate_limited code when the signed-in builder is over its hourly budget", async () => {
    // A thrown message reaches the client masked behind a digest in
    // production, so the rate limit has to travel as a code.
    h.createAuthCheckoutSession.mockRejectedValue(new CheckoutRateLimitedError());

    expect(await createCheckoutSession(INPUT)).toEqual({ kind: "rate_limited" });
    expect(h.createAuthCheckoutSession).toHaveBeenCalledWith(INPUT);
  });

  it("lets every other failure reject as before — the client keeps its retry card for those", async () => {
    const boom = new Error("stripe down");
    h.createAuthCheckoutSession.mockRejectedValue(boom);

    await expect(createCheckoutSession(INPUT)).rejects.toBe(boom);
  });

  it("decides by the error's class, never by its text", async () => {
    // Same words, different class: not the rate limit.
    const lookalike = new Error("checkout rate limited");
    h.createAuthCheckoutSession.mockRejectedValue(lookalike);

    await expect(createCheckoutSession(INPUT)).rejects.toBe(lookalike);
  });

  it("passes the signed-in builder's session through untouched", async () => {
    expect(await createCheckoutSession(INPUT)).toEqual({
      kind: "embedded",
      clientSecret: "x",
      sessionId: "cs_test_1",
    });
    expect(h.createGuestCheckoutSession).not.toHaveBeenCalled();
  });

  it("sends an anonymous buyer to the guest builder and passes its answer through", async () => {
    h.authUserId = null;

    expect(await createCheckoutSession(INPUT)).toEqual({ kind: "redirect", to: "/" });
    expect(h.createGuestCheckoutSession).toHaveBeenCalledWith(INPUT);
    expect(h.createAuthCheckoutSession).not.toHaveBeenCalled();
  });

  it("redirects home while payments are off, without calling either builder", async () => {
    vi.stubEnv("PAYMENTS_ENABLED", "");

    expect(await createCheckoutSession(INPUT)).toEqual({ kind: "redirect", to: "/" });
    expect(h.createAuthCheckoutSession).not.toHaveBeenCalled();
    expect(h.createGuestCheckoutSession).not.toHaveBeenCalled();
  });
});

describe("createWalletCheckoutSession", () => {
  it("redirects home while payments are off, without resolving auth", async () => {
    vi.stubEnv("PAYMENTS_ENABLED", "");

    expect(await createWalletCheckoutSession(INPUT, true)).toEqual({
      kind: "redirect",
      to: "/",
    });
    expect(h.authCalls).toHaveLength(0);
  });

  it("answers unavailable for an anonymous buyer — v1 has no guest wallet path", async () => {
    // A signed-out wallet purchase would also mint a Clerk account and a
    // sign-in ticket from the wallet's email; that is a separate PR.
    h.authUserId = null;

    expect(await createWalletCheckoutSession(INPUT, true)).toEqual({
      kind: "unavailable",
    });
    expect(h.authCalls).toHaveLength(0);
  });

  it("dispatches a signed-in buyer to the wallet builder, consent flag intact", async () => {
    const res = await createWalletCheckoutSession(INPUT, true);

    expect(res).toMatchObject({ kind: "wallet", sessionId: "cs_test_1" });
    expect(h.authCalls).toEqual([{ input: INPUT, consentAccepted: true }]);
  });

  it("forwards a FALSE consent rather than quietly upgrading it", async () => {
    // The server-side builder is what refuses; the dispatcher must not paper
    // over an unticked box on the way through.
    await createWalletCheckoutSession(INPUT, false);

    expect(h.authCalls).toEqual([{ input: INPUT, consentAccepted: false }]);
  });
});

describe("several tiers on sale: no checkout without a choice (#552)", () => {
  beforeEach(sellAllTiers);

  for (const [label, tier] of [
    ["no tier", undefined],
    ["tier=garbage", "garbage"],
    ["tier=Standard (case)", "Standard"],
    ["a repeated tier param (array)", ["standard", "premium"]],
  ] as const) {
    it(`createCheckoutSession, signed in, ${label} → the chooser, no builder, no Stripe, no intent event`, async () => {
      const res = await createCheckoutSession({
        ...WATCH,
        ...(tier === undefined ? {} : { tier: tier as unknown as string }),
      });

      expect(res).toEqual({ kind: "redirect", to: `/subscribe?${BACK}` });
      expect(h.createAuthCheckoutSession).not.toHaveBeenCalled();
      expect(h.createGuestCheckoutSession).not.toHaveBeenCalled();
      expectNoIntent();
    });

    it(`createWalletCheckoutSession, signed in, ${label} → the chooser, no builder, no Stripe, no intent event`, async () => {
      const res = await createWalletCheckoutSession(
        { ...WATCH, ...(tier === undefined ? {} : { tier: tier as unknown as string }) },
        true,
      );

      expect(res).toEqual({ kind: "redirect", to: `/subscribe?${BACK}` });
      expect(h.authCalls).toHaveLength(0);
      expectNoIntent();
    });
  }

  it("the way back carries only the VALIDATED watch-flow params", async () => {
    // An unpublished show resolves to nothing — nothing of it rides along.
    target.resolve.mockResolvedValueOnce({ showSlug: null, episodeId: null, resume: null });

    expect(await createCheckoutSession({ show: "draft-show", ep: "x" })).toEqual({
      kind: "redirect",
      to: "/subscribe",
    });
    expect(target.resolve).toHaveBeenCalledWith({ show: "draft-show", ep: "x" });
  });

  it("a signed-in buyer with an offered tier proceeds to the builder as before — without a DB read for the gate", async () => {
    const input = { ...WATCH, tier: "premium" };

    expect(await createCheckoutSession(input)).toMatchObject({ kind: "embedded" });
    expect(h.createAuthCheckoutSession).toHaveBeenCalledWith(input);
    // The control for expectNoIntent(): a builder that runs does fire them.
    expect(intent.stripeCreate).toHaveBeenCalledTimes(1);
    expect(intent.sendCapiEvents).toHaveBeenCalledTimes(1);
    expect(intent.captureServerEvent).toHaveBeenCalledTimes(1);
    expect(target.resolve).not.toHaveBeenCalled();

    await createWalletCheckoutSession({ ...WATCH, tier: "standard" }, true);
    expect(h.authCalls).toEqual([
      { input: { ...WATCH, tier: "standard" }, consentAccepted: true },
    ]);
  });

  it("an anonymous visitor gets no guest checkout: /subscribe, keeping the offered tier", async () => {
    h.authUserId = null;

    expect(await createCheckoutSession({ tier: "standard" })).toEqual({
      kind: "redirect",
      to: "/subscribe?tier=standard",
    });
    expect(await createCheckoutSession({ ...WATCH, tier: "superfan" })).toEqual({
      kind: "redirect",
      to: `/subscribe?${BACK}&tier=superfan`,
    });
    expect(await createWalletCheckoutSession({ tier: "standard" }, true)).toEqual({
      kind: "redirect",
      to: "/subscribe?tier=standard",
    });
    expect(h.createGuestCheckoutSession).not.toHaveBeenCalled();
    expect(h.createAuthCheckoutSession).not.toHaveBeenCalled();
    expectNoIntent();
  });

  it("payments off still answers home first", async () => {
    vi.stubEnv("PAYMENTS_ENABLED", "");

    expect(await createCheckoutSession(WATCH)).toEqual({ kind: "redirect", to: "/" });
    expect(target.resolve).not.toHaveBeenCalled();
  });
});

describe("one tier on sale: the gate never fires (#552)", () => {
  it("a tier-less signed-in checkout and an anonymous one dispatch exactly as before, with no DB read", async () => {
    await createCheckoutSession(WATCH);
    expect(h.createAuthCheckoutSession).toHaveBeenCalledWith(WATCH);

    h.authUserId = null;
    await createCheckoutSession({ ...WATCH, tier: "garbage" });
    expect(h.createGuestCheckoutSession).toHaveBeenCalledWith({ ...WATCH, tier: "garbage" });
    expect(await createWalletCheckoutSession(WATCH, true)).toEqual({ kind: "unavailable" });

    expect(target.resolve).not.toHaveBeenCalled();
  });
});
