import Stripe from "stripe";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildPortalConfigParams,
  canonicalPortalConfig,
  parseTierSetupArgs,
  runTierSetup,
  TIER_SETUP_USAGE,
  type TierCatalog,
  type TierSetupOptions,
  type TierSetupStripe,
} from "./stripe-tiers-setup";

// `pnpm stripe:tiers` against an in-memory Stripe account. The fixtures are
// shaped like what Stripe RETURNS (nulls, ids, livemode, defaults the API
// fills in), not like what the script sends — the idempotency question is
// whether a second run, reading back real-shaped objects, finds nothing to do.

const MARKER_EMAIL = "tiers.marker@example.invalid";
const MARKER_HEADLINE = "Headline marker of the default portal";

type Obj = Record<string, unknown>;

function premiumPrice(overrides: Obj = {}): Obj {
  return {
    id: "price_dummy_premium",
    object: "price",
    active: true,
    currency: "usd",
    unit_amount: 2500,
    tax_behavior: "exclusive",
    recurring: {
      interval: "month",
      interval_count: 1,
      usage_type: "licensed",
      meter: null,
      trial_period_days: null,
    },
    product: "prod_dummy_premium",
    metadata: { plan: "monthly" },
    lookup_key: null,
    nickname: null,
    livemode: false,
    type: "recurring",
    ...overrides,
  };
}

function tierPrice(tier: "standard" | "superfan", overrides: Obj = {}): Obj {
  return {
    ...premiumPrice(),
    id: `price_dummy_${tier}`,
    unit_amount: tier === "standard" ? 1499 : 4900,
    product: `matio_${tier}`,
    lookup_key: `matio_${tier}_monthly`,
    metadata: { tier, plan: "monthly" },
    ...overrides,
  };
}

function product(id: string, overrides: Obj = {}): Obj {
  return {
    id,
    object: "product",
    active: true,
    name: "Matio Membership",
    metadata: {},
    tax_code: "txcd_10103001",
    livemode: false,
    ...overrides,
  };
}

function defaultConfig(overrides: Obj = {}, features: Obj = {}): Obj {
  return {
    id: "bpc_dummy_default",
    object: "billing_portal.configuration",
    active: true,
    application: null,
    is_default: true,
    livemode: false,
    created: 1,
    updated: 1,
    business_profile: {
      headline: MARKER_HEADLINE,
      privacy_policy_url: "https://matio.test/privacy",
      terms_of_service_url: null,
    },
    default_return_url: null,
    features: {
      customer_update: { allowed_updates: ["email", "address"], enabled: true },
      invoice_history: { enabled: true },
      payment_method_update: { enabled: true, payment_method_configuration: null },
      subscription_cancel: {
        cancellation_reason: {
          enabled: true,
          options: ["too_expensive", "unused"],
          feedback_options: null,
        },
        enabled: true,
        mode: "at_period_end",
        proration_behavior: "none",
      },
      subscription_update: {
        billing_cycle_anchor: null,
        default_allowed_updates: [],
        enabled: false,
        proration_behavior: "none",
        schedule_at_period_end: { conditions: [] },
        trial_update_behavior: "end_trial",
      },
      ...features,
    },
    login_page: { enabled: false, url: null },
    metadata: {},
    name: null,
    ...overrides,
  };
}

/** Our configuration as Stripe returns it after the first apply (default products expanded). */
function ourConfig(subscriptionUpdate: Obj = {}): Obj {
  const base = defaultConfig();
  const features = base.features as Obj;
  const quantity = { enabled: false, maximum: null, minimum: 1 };
  return {
    ...base,
    id: "bpc_dummy_tiers",
    is_default: false,
    login_page: { enabled: false, url: null },
    metadata: { matio_config: "tiers" },
    name: "Matio — tiers",
    features: {
      ...features,
      // Stripe returns the lists in its own order.
      customer_update: { allowed_updates: ["address", "email"], enabled: true },
      subscription_cancel: {
        ...(features.subscription_cancel as Obj),
        cancellation_reason: {
          enabled: true,
          options: ["unused", "too_expensive"],
          feedback_options: [],
        },
      },
      subscription_update: {
        billing_cycle_anchor: "unchanged",
        default_allowed_updates: ["price"],
        enabled: true,
        products: [
          { adjustable_quantity: quantity, prices: ["price_dummy_superfan"], product: "matio_superfan" },
          { adjustable_quantity: quantity, prices: ["price_dummy_premium"], product: "prod_dummy_premium" },
          { adjustable_quantity: quantity, prices: ["price_dummy_standard"], product: "matio_standard" },
        ],
        proration_behavior: "always_invoice",
        schedule_at_period_end: { conditions: [{ type: "decreasing_item_amount" }] },
        trial_update_behavior: "end_trial",
        ...subscriptionUpdate,
      },
    },
  };
}

function sub(id: string, priceIds: string[], overrides: Obj = {}): Obj {
  return {
    id,
    object: "subscription",
    status: "active",
    schedule: null,
    customer: { id: "cus_dummy", email: MARKER_EMAIL },
    items: { data: priceIds.map((p) => ({ id: `si_${p}`, price: { id: p } })) },
    ...overrides,
  };
}

const missing = () =>
  new Stripe.errors.StripeInvalidRequestError({
    message: "No such object",
    code: "resource_missing",
    statusCode: 404,
  } as never);

type Account = {
  products: Record<string, Obj>;
  prices: Record<string, Obj>;
  configs: Obj[];
  subs: Obj[];
};

let account: Account;
/** Every write the script made, in order: [method, ...args]. */
let writes: unknown[][];
let lines: string[];
const failWrite = vi.fn<(method: string) => boolean>();

function fakeStripe(): TierSetupStripe {
  const write = (method: string, args: unknown[]) => {
    if (failWrite(method)) {
      throw new Stripe.errors.StripeAPIError({ message: "boom", statusCode: 500 } as never);
    }
    writes.push([method, ...args]);
  };
  return {
    products: {
      retrieve: async (id: string) => {
        const p = account.products[id];
        if (!p) throw missing();
        return p;
      },
      create: async (params: Obj) => {
        write("products.create", [params]);
        const p = product(params.id as string, { ...params });
        account.products[p.id as string] = p;
        return p;
      },
      update: async (id: string, params: Obj) => {
        write("products.update", [id, params]);
        return { ...account.products[id], ...params };
      },
    },
    prices: {
      retrieve: async (id: string) => {
        const p = account.prices[id];
        if (!p) throw missing();
        return p;
      },
      list: async (params: { lookup_keys: string[]; active?: boolean }) => ({
        data: Object.values(account.prices).filter(
          (p) =>
            params.lookup_keys.includes(p.lookup_key as string) &&
            (params.active === undefined || p.active === params.active),
        ),
        has_more: false,
      }),
      create: async (params: Obj) => {
        write("prices.create", [params]);
        const tier = (params.metadata as Obj).tier as "standard" | "superfan";
        const p = tierPrice(tier);
        account.prices[p.id as string] = p;
        return p;
      },
      update: async (id: string, params: Obj) => {
        write("prices.update", [id, params]);
        return account.prices[id];
      },
    },
    billingPortal: {
      configurations: {
        list: async (params: { is_default?: boolean; active?: boolean }) => ({
          data: account.configs.filter(
            (c) =>
              (params.is_default === undefined || c.is_default === params.is_default) &&
              (params.active === undefined || c.active === params.active),
          ),
          has_more: false,
        }),
        create: async (params: Obj) => {
          write("configurations.create", [params]);
          return { id: "bpc_dummy_created", ...params };
        },
        update: async (id: string, params: Obj) => {
          write("configurations.update", [id, params]);
          return { id, ...params };
        },
      },
    },
    subscriptions: {
      list: async (params: { status: string; starting_after?: string }) => {
        const all = account.subs.filter((s) => s.status === params.status);
        const from = params.starting_after
          ? all.findIndex((s) => s.id === params.starting_after) + 1
          : 0;
        // Pages of two, so the audit's paging is exercised.
        const data = all.slice(from, from + 2);
        return { data, has_more: from + 2 < all.length };
      },
    },
  } as unknown as TierSetupStripe;
}

const OPTS: TierSetupOptions = {
  apply: false,
  renamePremium: false,
  premiumPriceId: "price_dummy_premium",
  proration: "always_invoice",
  downgrade: "period_end",
  portalProducts: ["standard", "premium", "superfan"],
};

function run(opts: Partial<TierSetupOptions> = {}) {
  return runTierSetup(fakeStripe(), { ...OPTS, ...opts }, (l) => lines.push(l));
}

/** A sandbox where the tiers are already set up — what a second run reads. */
function alreadySetUp() {
  account.prices.price_dummy_premium = premiumPrice({
    metadata: { plan: "monthly", tier: "premium" },
  });
  account.prices.price_dummy_standard = tierPrice("standard");
  account.prices.price_dummy_superfan = tierPrice("superfan");
  account.products.matio_standard = product("matio_standard", {
    name: "Matio Standard",
    metadata: { tier: "standard" },
  });
  account.products.matio_superfan = product("matio_superfan", {
    name: "Matio Superfan",
    metadata: { tier: "superfan" },
  });
  account.configs.push(ourConfig());
}

beforeEach(() => {
  account = {
    products: { prod_dummy_premium: product("prod_dummy_premium") },
    prices: { price_dummy_premium: premiumPrice() },
    configs: [defaultConfig()],
    subs: [],
  };
  writes = [];
  lines = [];
  failWrite.mockReset().mockReturnValue(false);
});

describe("parseTierSetupArgs", () => {
  it("needs --premium-price; everything else has a default", () => {
    expect(parseTierSetupArgs([])).toEqual({ ok: false, usage: TIER_SETUP_USAGE });
    expect(parseTierSetupArgs(["--premium-price", "price_dummy1"])).toEqual({
      ok: true,
      opts: { ...OPTS, premiumPriceId: "price_dummy1" },
    });
  });

  it("reads every option", () => {
    expect(
      parseTierSetupArgs([
        "--apply",
        "--rename-premium",
        "--premium-price",
        "price_dummy1",
        "--proration",
        "create_prorations",
        "--downgrade",
        "immediate",
        "--portal-products",
        "premium,standard",
      ]),
    ).toEqual({
      ok: true,
      opts: {
        apply: true,
        renamePremium: true,
        premiumPriceId: "price_dummy1",
        proration: "create_prorations",
        downgrade: "immediate",
        // In display order, whatever order they were typed in.
        portalProducts: ["standard", "premium"],
      },
    });
  });

  it.each([
    ["an unknown flag", ["--premium-price", "price_dummy1", "--force"]],
    ["an unknown flag with a value", ["--premium-price", "price_dummy1", "--force", "yes"]],
    ["a flag without its value", ["--premium-price"]],
    ["a flag followed by another flag", ["--premium-price", "--apply"]],
    ["a price id that is not one", ["--premium-price", "prod_dummy1"]],
    ["a bad proration", ["--premium-price", "price_dummy1", "--proration", "sometimes"]],
    ["a bad downgrade", ["--premium-price", "price_dummy1", "--downgrade", "later"]],
    ["portal tiers without premium", ["--premium-price", "price_dummy1", "--portal-products", "standard,superfan"]],
    ["an unknown portal tier", ["--premium-price", "price_dummy1", "--portal-products", "premium,gold"]],
    ["a portal tier twice", ["--premium-price", "price_dummy1", "--portal-products", "premium,premium"]],
  ])("%s → usage", (_, argv) => {
    expect(parseTierSetupArgs(argv)).toEqual({ ok: false, usage: TIER_SETUP_USAGE });
  });
});

describe("buildPortalConfigParams", () => {
  const catalog: TierCatalog = {
    standard: { product: "matio_standard", price: "price_dummy_standard" },
    premium: { product: "prod_dummy_premium", price: "price_dummy_premium" },
    superfan: { product: "matio_superfan", price: "price_dummy_superfan" },
  };
  const defaults = defaultConfig() as unknown as Stripe.BillingPortal.Configuration;

  it("copies what the default configuration shows today, nulls dropped, and adds plan switching", () => {
    expect(buildPortalConfigParams(defaults, catalog, OPTS)).toEqual({
      business_profile: {
        headline: MARKER_HEADLINE,
        privacy_policy_url: "https://matio.test/privacy",
      },
      features: {
        subscription_cancel: {
          enabled: true,
          mode: "at_period_end",
          proration_behavior: "none",
          cancellation_reason: { enabled: true, options: ["too_expensive", "unused"] },
        },
        payment_method_update: { enabled: true },
        invoice_history: { enabled: true },
        customer_update: { enabled: true, allowed_updates: ["email", "address"] },
        subscription_update: {
          enabled: true,
          default_allowed_updates: ["price"],
          products: [
            { product: "matio_standard", prices: ["price_dummy_standard"] },
            { product: "prod_dummy_premium", prices: ["price_dummy_premium"] },
            { product: "matio_superfan", prices: ["price_dummy_superfan"] },
          ],
          proration_behavior: "always_invoice",
          billing_cycle_anchor: "unchanged",
          schedule_at_period_end: { conditions: [{ type: "decreasing_item_amount" }] },
        },
      },
      login_page: { enabled: false },
      name: "Matio — tiers",
      metadata: { matio_config: "tiers" },
    });
  });

  it("`immediate` downgrades carry no period-end condition; the proration is passed through; a subset of tiers", () => {
    const params = buildPortalConfigParams(defaults, catalog, {
      proration: "create_prorations",
      downgrade: "immediate",
      portalProducts: ["standard", "premium"],
    });
    const update = params.features.subscription_update;
    expect(update).not.toHaveProperty("schedule_at_period_end");
    expect(update?.proration_behavior).toBe("create_prorations");
    expect(update?.products).toEqual([
      { product: "matio_standard", prices: ["price_dummy_standard"] },
      { product: "prod_dummy_premium", prices: ["price_dummy_premium"] },
    ]);
  });

  it("an empty list goes as \"\" (the SDK drops an empty array), and a disabled reason and customer update are not copied", () => {
    const params = buildPortalConfigParams(
      defaultConfig({}, {
        customer_update: { allowed_updates: [], enabled: false },
        subscription_cancel: {
          cancellation_reason: { enabled: true, options: [], feedback_options: [{ id: "fbo_1" }] },
          enabled: true,
          mode: "at_period_end",
          proration_behavior: "none",
        },
      }) as unknown as Stripe.BillingPortal.Configuration,
      catalog,
      OPTS,
    );
    expect(params.features.customer_update).toEqual({ enabled: false });
    expect(params.features.subscription_cancel?.cancellation_reason).toEqual({
      enabled: true,
      options: "",
      feedback_options: ["fbo_1"],
    });
  });

  it("without a default configuration: cancel at period end, payment methods and invoices on", () => {
    expect(buildPortalConfigParams(null, catalog, OPTS).features).toMatchObject({
      subscription_cancel: { enabled: true, mode: "at_period_end" },
      payment_method_update: { enabled: true },
      invoice_history: { enabled: true },
    });
  });
});

describe("canonicalPortalConfig", () => {
  it("reads our params and Stripe's answer for them as the same configuration", () => {
    const catalog: TierCatalog = {
      standard: { product: "matio_standard", price: "price_dummy_standard" },
      premium: { product: "prod_dummy_premium", price: "price_dummy_premium" },
      superfan: { product: "matio_superfan", price: "price_dummy_superfan" },
    };
    const params = buildPortalConfigParams(
      defaultConfig() as unknown as Stripe.BillingPortal.Configuration,
      catalog,
      OPTS,
    );
    expect(canonicalPortalConfig(ourConfig())).toBe(canonicalPortalConfig(params));
    // …and tells a real difference apart.
    expect(
      canonicalPortalConfig(ourConfig({ proration_behavior: "create_prorations" })),
    ).not.toBe(canonicalPortalConfig(params));
    expect(
      canonicalPortalConfig(ourConfig({ schedule_at_period_end: { conditions: [] } })),
    ).not.toBe(canonicalPortalConfig(params));
  });
});

describe("runTierSetup · a fresh sandbox", () => {
  it("a dry run reads, plans and writes nothing", async () => {
    const code = await run();

    expect(code).toBe(0);
    expect(writes).toEqual([]);
    expect(lines).toEqual(
      expect.arrayContaining([
        "would create product matio_standard (standard)",
        "would create product matio_superfan (superfan)",
        "would create price matio_standard_monthly (standard, 1499 usd / month)",
        "would create price matio_superfan_monthly (superfan, 4900 usd / month)",
        "would stamp metadata.tier premium on price price_dummy_premium",
        "would create the portal configuration",
        "dry run — nothing written; re-run with --apply",
      ]),
    );
  });

  it("--apply creates exactly the catalogue — and the live price only gains its tier", async () => {
    const code = await run({ apply: true });

    expect(code).toBe(0);
    expect(writes.map((w) => w[0])).toEqual([
      "products.create",
      "products.create",
      "prices.create",
      "prices.create",
      "prices.update",
      "configurations.create",
    ]);
    expect(writes[0][1]).toEqual({
      id: "matio_standard",
      name: "Matio Standard",
      metadata: { tier: "standard" },
      tax_code: "txcd_10103001",
    });
    expect(writes[2][1]).toEqual({
      product: "matio_standard",
      unit_amount: 1499,
      currency: "usd",
      recurring: { interval: "month" },
      tax_behavior: "exclusive",
      lookup_key: "matio_standard_monthly",
      metadata: { tier: "standard", plan: "monthly" },
    });
    expect(writes[3][1]).toMatchObject({ unit_amount: 4900, lookup_key: "matio_superfan_monthly" });
    expect(writes[4]).toEqual([
      "prices.update",
      "price_dummy_premium",
      { metadata: { tier: "premium" } },
    ]);
    // Never an archive, never a moved lookup key, never a lookup key on the live price.
    const sent = JSON.stringify(writes);
    expect(sent).not.toContain('"active":false');
    expect(sent).not.toContain("transfer_lookup_key");
    expect(writes[4][2]).not.toHaveProperty("lookup_key");
    // The default configuration is never written to.
    expect(sent).not.toContain("bpc_dummy_default");
    expect(lines.slice(-3)).toEqual([
      "STRIPE_PRICE_STANDARD=price_dummy_standard",
      "STRIPE_PRICE_SUPERFAN=price_dummy_superfan",
      "STRIPE_PORTAL_CONFIGURATION=bpc_dummy_created",
    ]);
  });

  it("no tax code on the premium product: none is copied", async () => {
    account.products.prod_dummy_premium = product("prod_dummy_premium", { tax_code: null });

    await run({ apply: true });

    expect(writes[0][1]).not.toHaveProperty("tax_code");
  });

  it("renames the premium product only when asked", async () => {
    await run({ apply: true });
    expect(writes.some((w) => w[0] === "products.update")).toBe(false);

    writes = [];
    alreadySetUp();
    await run({ apply: true, renamePremium: true });
    expect(writes).toEqual([
      ["products.update", "prod_dummy_premium", { name: "Matio Premium" }],
    ]);
  });

  it("a failed write is reported, the later steps still run, and the exit code is 1", async () => {
    failWrite.mockImplementation((method) => method === "products.create");

    const code = await run({ apply: true });

    expect(code).toBe(1);
    expect(lines).toContain("FAILED: create product matio_standard (standard) (StripeAPIError)");
    expect(lines.some((l) => l.startsWith("audit: "))).toBe(true);
    expect(lines.some((l) => l.startsWith("STRIPE_PRICE_STANDARD="))).toBe(false);
  });
});

describe("runTierSetup · reads that fail", () => {
  it("a tier product that cannot be read for another reason stops the run before any write", async () => {
    const stripe = fakeStripe();
    stripe.products.retrieve = (async (id: string) => {
      if (id === "matio_standard") {
        throw new Stripe.errors.StripeAPIError({ message: "boom", statusCode: 500 } as never);
      }
      return account.products[id];
    }) as never;

    await expect(runTierSetup(stripe, { ...OPTS, apply: true }, (l) => lines.push(l))).rejects.toBeInstanceOf(
      Stripe.errors.StripeAPIError,
    );
    expect(writes).toEqual([]);
  });

  it("a price that could not be created leaves the configuration unwritten, said so, exit 1", async () => {
    failWrite.mockImplementation((method) => method === "prices.create");

    const code = await run({ apply: true });

    expect(code).toBe(1);
    expect(writes.some((w) => w[0] === "configurations.create")).toBe(false);
    expect(lines).toContain(
      "FAILED: portal configuration not written — no price for standard, superfan",
    );
  });

  it("a failing audit is a failure too", async () => {
    alreadySetUp();
    const stripe = fakeStripe();
    stripe.subscriptions.list = (async () => {
      throw new Stripe.errors.StripeAPIError({ message: "boom", statusCode: 500 } as never);
    }) as never;

    const code = await runTierSetup(stripe, OPTS, (l) => lines.push(l));

    expect(code).toBe(1);
    expect(lines).toContain("FAILED: the subscription audit (StripeAPIError)");
  });
});

describe("runTierSetup · a second run", () => {
  it("against Stripe's real-shaped answers: nothing to write", async () => {
    alreadySetUp();

    const code = await run({ apply: true });

    expect(code).toBe(0);
    expect(writes).toEqual([]);
    expect(lines).toContain("portal configuration bpc_dummy_tiers is up to date");
  });

  it("a changed option updates OUR configuration by id, says which part changed, and clears what it no longer wants", async () => {
    alreadySetUp();

    const code = await run({ apply: true, downgrade: "immediate" });

    expect(code).toBe(0);
    expect(writes).toHaveLength(1);
    expect(writes[0][0]).toBe("configurations.update");
    expect(writes[0][1]).toBe("bpc_dummy_tiers");
    const params = writes[0][2] as Stripe.BillingPortal.ConfigurationUpdateParams;
    expect(params.features?.subscription_update?.schedule_at_period_end).toEqual({
      conditions: "",
    });
    expect(params.business_profile?.terms_of_service_url).toBe("");
    expect(lines).toContain("done: update portal configuration bpc_dummy_tiers (features)");
  });
});

describe("runTierSetup · refusals write nothing", () => {
  async function expectRefused(opts: Partial<TierSetupOptions> = {}) {
    const code = await run({ apply: true, ...opts });
    expect(code).toBe(3);
    expect(writes).toEqual([]);
    expect(lines).toContain("nothing written");
  }

  it.each([
    ["archived", { active: false }],
    ["in another currency", { currency: "eur" }],
    ["yearly", { recurring: { interval: "year", interval_count: 1 } }],
    ["every two months", { recurring: { interval: "month", interval_count: 2 } }],
    ["another amount", { unit_amount: 3800 }],
    ["tax-inclusive", { tax_behavior: "inclusive" }],
    ["stamped as another tier", { metadata: { plan: "monthly", tier: "standard" } }],
  ])("the premium price is %s", async (_, overrides) => {
    account.prices.price_dummy_premium = premiumPrice(overrides);
    await expectRefused();
  });

  it("the premium product carries another tier, or cannot be read", async () => {
    account.products.prod_dummy_premium = product("prod_dummy_premium", {
      metadata: { tier: "superfan" },
    });
    await expectRefused();

    lines = [];
    delete account.products.prod_dummy_premium;
    await expectRefused();
    expect(lines).toContain(
      "refused: premium product prod_dummy_premium could not be read (StripeInvalidRequestError/resource_missing)",
    );
  });

  it("the premium price does not exist", async () => {
    const code = await run({ apply: true, premiumPriceId: "price_dummy_absent" });
    expect(code).toBe(3);
    expect(writes).toEqual([]);
  });

  it("an existing tier product carries another tier, or is archived", async () => {
    account.products.matio_standard = product("matio_standard", { metadata: { tier: "superfan" } });
    await expectRefused();

    lines = [];
    account.products.matio_standard = product("matio_standard", {
      active: false,
      metadata: { tier: "standard" },
    });
    await expectRefused();
  });

  it("an inactive price holds the lookup key — never archived around, never moved", async () => {
    alreadySetUp();
    account.configs = [defaultConfig()];
    account.prices.price_dummy_standard = tierPrice("standard", { active: false });
    await expectRefused();
  });

  it("a price under the lookup key with another amount", async () => {
    alreadySetUp();
    account.prices.price_dummy_superfan = tierPrice("superfan", { unit_amount: 3900 });
    await expectRefused();
  });

  it.each([
    [
      "already lets subscribers switch plans",
      { subscription_update: { ...(defaultConfig().features as Obj).subscription_update as Obj, enabled: true } },
    ],
    [
      "does not offer cancel",
      { subscription_cancel: { cancellation_reason: { enabled: false, options: [] }, enabled: false, mode: "at_period_end", proration_behavior: "none" } },
    ],
    [
      "cancels immediately",
      { subscription_cancel: { cancellation_reason: { enabled: false, options: [] }, enabled: true, mode: "immediately", proration_behavior: "none" } },
    ],
  ])("the default portal configuration %s", async (_, features) => {
    account.configs = [defaultConfig({}, features)];
    await expectRefused();
  });
});

describe("runTierSetup · the audit and what is printed", () => {
  it("counts the live subscriptions by price and names the ones that do not fit, across pages", async () => {
    alreadySetUp();
    account.subs = [
      sub("sub_a", ["price_dummy_premium"]),
      sub("sub_b", ["price_dummy_premium"]),
      sub("sub_c", ["price_dummy_standard"], { status: "past_due" }),
      sub("sub_d", ["price_legacy_dummy"]),
      sub("sub_e", ["price_dummy_premium", "price_addon_dummy"], { status: "trialing" }),
      sub("sub_f", ["price_dummy_premium"], { schedule: "sub_sched_dummy" }),
      sub("sub_gone", ["price_legacy_dummy"], { status: "canceled" }),
    ];

    const code = await run();

    expect(code).toBe(0);
    expect(lines).toEqual(
      expect.arrayContaining([
        "audit: 4 live subscription(s) on a tier price",
        "audit: 1 on another price — sub_d",
        "audit: 1 with several items — sub_e",
        "audit: 1 with a schedule — sub_f",
      ]),
    );
  });

  it("prints ids, tier keys and parameter names — never the account's text or a customer's address", async () => {
    account.subs = [sub("sub_a", ["price_dummy_premium"])];

    await run({ apply: true });
    alreadySetUp();
    account.configs = [defaultConfig(), ourConfig({ proration_behavior: "none" })];
    await run({ apply: true });

    const printed = lines.join("\n");
    expect(printed).not.toContain(MARKER_EMAIL);
    expect(printed).not.toContain(MARKER_HEADLINE);
    expect(printed).not.toContain("matio.test/privacy");
  });
});
