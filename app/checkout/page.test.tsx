import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The /checkout page's gate (#552): with more than one tier on sale it sends
// a request without a choice — or from an anonymous visitor — back to the
// plan chooser on /subscribe, before the client ever mounts and creates a
// session. With one tier it renders as before.
const h = vi.hoisted(() => ({
  userId: "user_1" as string | null,
  payments: true,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: h.userId }),
}));
vi.mock("@/lib/free-mode", () => ({ paymentsEnabled: () => h.payments }));
vi.mock("@/lib/i18n/server", async () => {
  const { en } = await import("@/lib/i18n/dictionaries");
  return { getDict: async () => ({ locale: "en", t: en }) };
});
// The validation the gate reads on its way back: echoes the params, and
// records that the DB would have been asked.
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
// The client half creates the Stripe session on mount — stubbed: the page is
// under test, and a CheckoutClient in the returned tree is what "proceeds"
// means here.
vi.mock("./checkout-client", () => ({ CheckoutClient: () => null }));
vi.mock("@/components/site/matio-logo", () => ({ MatioLogo: () => null }));

import { elements } from "@/lib/test-support/server-tree";
import { CheckoutClient } from "./checkout-client";
import CheckoutPage from "./page";

type Params = Record<string, string | string[] | undefined>;

// Props of every CheckoutClient the page rendered, across visits.
const client = { mock: { calls: [] as Record<string, unknown>[][] } };

async function visit(params: Params): Promise<string | null> {
  try {
    const tree = await CheckoutPage({
      searchParams: Promise.resolve(params as Record<string, string>),
    });
    for (const el of elements(tree)) {
      if (el.type === CheckoutClient) client.mock.calls.push([el.props]);
    }
    return null;
  } catch (e) {
    const m = /^NEXT_REDIRECT (.*)$/.exec((e as Error).message);
    if (!m) throw e;
    return m[1];
  }
}

const WATCH = { show: "the-scarlet-oath", ep: "ep-3", resume: "128" };
const BACK = "show=the-scarlet-oath&ep=ep-3&resume=128";

beforeEach(() => {
  h.userId = "user_1";
  h.payments = true;
  target.resolve.mockClear();
  client.mock.calls = [];
  vi.stubEnv("STRIPE_PRICE_MONTHLY", "price_dummy_monthly");
  vi.stubEnv("STRIPE_PRICE_STANDARD", "");
  vi.stubEnv("STRIPE_PRICE_SUPERFAN", "");
});
afterEach(() => vi.unstubAllEnvs());

describe("/checkout — several tiers on sale (#552)", () => {
  beforeEach(() => {
    vi.stubEnv("STRIPE_PRICE_STANDARD", "price_dummy_standard");
    vi.stubEnv("STRIPE_PRICE_SUPERFAN", "price_dummy_superfan");
  });

  for (const [label, tier] of [
    ["without tier", undefined],
    ["with tier=garbage", "garbage"],
    ["with tier=Standard (case)", "Standard"],
    ["with a repeated tier (array)", ["standard", "premium"]],
  ] as const) {
    it(`signed in, ${label} → /subscribe with show/ep/resume, nothing mounted`, async () => {
      expect(await visit({ ...WATCH, tier: tier as Params["tier"] })).toBe(
        `/subscribe?${BACK}`,
      );
      expect(client.mock.calls).toHaveLength(0);
    });
  }

  it("signed in with an offered tier → the checkout page as before, tier passed on raw", async () => {
    expect(await visit({ ...WATCH, tier: "premium" })).toBeNull();
    expect(client.mock.calls).toHaveLength(1);
    expect(client.mock.calls[0][0]).toMatchObject({ ...WATCH, tier: "premium" });
    // A valid choice costs no extra DB read.
    expect(target.resolve).not.toHaveBeenCalled();
  });

  it("anonymous: /checkout?tier=standard → /subscribe?tier=standard, no guest form", async () => {
    h.userId = null;

    expect(await visit({ tier: "standard" })).toBe("/subscribe?tier=standard");
    expect(await visit({ ...WATCH })).toBe(`/subscribe?${BACK}`);
    expect(client.mock.calls).toHaveLength(0);
  });
});

describe("/checkout — one tier on sale", () => {
  it("renders for a tier-less signed-in and anonymous request alike, with no gate DB read", async () => {
    expect(await visit({ ...WATCH })).toBeNull();
    h.userId = null;
    expect(await visit({ ...WATCH, tier: "garbage" })).toBeNull();

    expect(client.mock.calls).toHaveLength(2);
    expect(target.resolve).not.toHaveBeenCalled();
  });

  it("payments off → home, as before", async () => {
    h.payments = false;

    expect(await visit({ ...WATCH })).toBe("/");
  });
});
