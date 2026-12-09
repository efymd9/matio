// The Stripe side of the membership tiers (#537), set up by hand and
// idempotently: the Standard and Superfan products and prices, the `tier`
// stamp on the live Premium price, and an API-created Customer Portal
// configuration that lets a subscriber switch plans. The logic behind
// `pnpm stripe:tiers` (scripts/stripe-tiers-setup.ts is the glue); universal
// so a tsx script can load it, the Stripe client handed in.
//
// What it never does: archive a price, move a lookup key, touch the
// account's DEFAULT portal configuration, or change the live Premium price
// beyond adding `metadata.tier`. The default configuration is only READ —
// its cancel / payment-method / invoice / customer settings are copied into
// ours — so nothing a running build shows changes until
// STRIPE_PORTAL_CONFIGURATION names our configuration (the launch switch).
//
// Refusals come first: every read and every check runs before the first
// write, and a refusal (exit 3) writes nothing. A dry run follows the same
// path and skips the writes. Output is ids, tier keys and parameter names —
// never a value copied from the account (the default configuration's
// headline, a customer's address on an audited subscription).
import type Stripe from "stripe";

import {
  SUBSCRIPTION_TIERS,
  TIER_SPECS,
  type SubscriptionTier,
} from "@/lib/subscription-tiers";

export type TierSetupOptions = {
  apply: boolean;
  renamePremium: boolean;
  premiumPriceId: string;
  /** How an upgrade is billed in the portal. */
  proration: "always_invoice" | "create_prorations" | "none";
  /** A downgrade at the end of the paid period, or at once. */
  downgrade: "period_end" | "immediate";
  /** The tiers the portal offers to switch between; always includes premium. */
  portalProducts: SubscriptionTier[];
};

export const TIER_SETUP_USAGE = `Usage: STRIPE_SECRET_KEY=sk_… pnpm -s stripe:tiers --premium-price <price_…> [options]

  --premium-price <id>       the live $25 Premium price (STRIPE_PRICE_MONTHLY) — required
  --apply                    write (default: dry run, nothing written)
  --rename-premium           rename the Premium price's product to "Matio Premium"
  --proration <mode>         upgrades in the portal: always_invoice (default) | create_prorations | none
  --downgrade <when>         downgrades in the portal: period_end (default) | immediate
  --portal-products <list>   tiers the portal offers, comma-separated (default: standard,premium,superfan; must include premium)

Exit codes: 0 done · 1 a write or a read failed · 2 bad arguments · 3 refused (nothing written)`;

const PRORATIONS = ["always_invoice", "create_prorations", "none"] as const;
const DOWNGRADES = ["period_end", "immediate"] as const;

export function parseTierSetupArgs(
  argv: string[],
): { ok: true; opts: TierSetupOptions } | { ok: false; usage: string } {
  const bad = { ok: false as const, usage: TIER_SETUP_USAGE };
  const opts: TierSetupOptions = {
    apply: false,
    renamePremium: false,
    premiumPriceId: "",
    proration: "always_invoice",
    downgrade: "period_end",
    portalProducts: [...SUBSCRIPTION_TIERS],
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--apply") opts.apply = true;
    else if (arg === "--rename-premium") opts.renamePremium = true;
    else {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) return bad;
      i += 1;
      if (arg === "--premium-price") {
        if (!/^price_[A-Za-z0-9]+$/.test(value)) return bad;
        opts.premiumPriceId = value;
      } else if (arg === "--proration") {
        const found = PRORATIONS.find((p) => p === value);
        if (!found) return bad;
        opts.proration = found;
      } else if (arg === "--downgrade") {
        const found = DOWNGRADES.find((d) => d === value);
        if (!found) return bad;
        opts.downgrade = found;
      } else if (arg === "--portal-products") {
        const asked = value.split(",").map((t) => t.trim());
        const tiers = SUBSCRIPTION_TIERS.filter((t) => asked.includes(t));
        // Every name known, none twice, and premium always there: the
        // portal must keep the plan every existing subscriber is on.
        if (tiers.length !== asked.length || !tiers.includes("premium")) {
          return bad;
        }
        opts.portalProducts = tiers;
      } else return bad;
    }
  }
  if (!opts.premiumPriceId) return bad;
  return { ok: true, opts };
}

// The two new tiers' Stripe objects, named by us so a re-run finds them:
// a product id we choose, and a lookup key on the price.
export const TIER_CATALOG = {
  standard: {
    product: "matio_standard",
    name: "Matio Standard",
    lookupKey: "matio_standard_monthly",
  },
  superfan: {
    product: "matio_superfan",
    name: "Matio Superfan",
    lookupKey: "matio_superfan_monthly",
  },
} as const;
type NewTier = keyof typeof TIER_CATALOG;
const NEW_TIERS: readonly NewTier[] = ["standard", "superfan"];

export const PREMIUM_PRODUCT_NAME = "Matio Premium";
const PORTAL_CONFIG_NAME = "Matio — tiers";
/** How a re-run recognises our configuration among the account's. */
const PORTAL_CONFIG_MARKER = { matio_config: "tiers" } as const;

export type TierCatalog = Record<SubscriptionTier, { product: string; price: string }>;

type ConfigParams = Stripe.BillingPortal.ConfigurationCreateParams;

/** `[]` to Stripe is "" — the SDK's encoder drops an empty array entirely. */
function listOrEmpty<T>(list: T[]): T[] | "" {
  return list.length > 0 ? list : "";
}

function withoutNulls<T extends object>(o: T): { [K in keyof T]?: Exclude<T[K], null> } {
  return Object.fromEntries(
    Object.entries(o).filter(([, v]) => v !== null && v !== undefined),
  ) as { [K in keyof T]?: Exclude<T[K], null> };
}

/**
 * Our portal configuration: everything a subscriber sees today (copied from
 * the account's default configuration, nulls dropped), plus plan switching
 * between the chosen tiers. With no default configuration at all, the
 * portal's basics: cancel at period end, payment methods, invoices.
 */
export function buildPortalConfigParams(
  defaults: Stripe.BillingPortal.Configuration | null,
  catalog: TierCatalog,
  opts: Pick<TierSetupOptions, "proration" | "downgrade" | "portalProducts">,
): ConfigParams {
  const subscriptionUpdate: Stripe.BillingPortal.ConfigurationCreateParams.Features.SubscriptionUpdate = {
    enabled: true,
    default_allowed_updates: ["price"],
    products: SUBSCRIPTION_TIERS.filter((t) => opts.portalProducts.includes(t)).map(
      (t) => ({ product: catalog[t].product, prices: [catalog[t].price] }),
    ),
    proration_behavior: opts.proration,
    // The renewal day stays the day the subscriber first paid.
    billing_cycle_anchor: "unchanged",
    // A cheaper plan starts at the next renewal: the subscriber keeps what
    // they paid for. `immediate` leaves the key out — no condition, so every
    // change applies at once.
    ...(opts.downgrade === "period_end"
      ? { schedule_at_period_end: { conditions: [{ type: "decreasing_item_amount" }] } }
      : {}),
  };
  const common = {
    login_page: { enabled: false },
    name: PORTAL_CONFIG_NAME,
    metadata: { ...PORTAL_CONFIG_MARKER },
  };
  if (!defaults) {
    return {
      features: {
        subscription_cancel: { enabled: true, mode: "at_period_end" },
        payment_method_update: { enabled: true },
        invoice_history: { enabled: true },
        subscription_update: subscriptionUpdate,
      },
      ...common,
    };
  }
  const f = defaults.features;
  const reason = f.subscription_cancel.cancellation_reason;
  const businessProfile = withoutNulls(defaults.business_profile);
  return {
    features: {
      subscription_cancel: {
        enabled: f.subscription_cancel.enabled,
        mode: f.subscription_cancel.mode,
        proration_behavior: f.subscription_cancel.proration_behavior,
        ...(reason.enabled
          ? {
              cancellation_reason: {
                enabled: true,
                options: listOrEmpty(reason.options),
                ...(reason.feedback_options?.length
                  ? {
                      feedback_options: reason.feedback_options.map((o) =>
                        typeof o === "string" ? o : o.id,
                      ),
                    }
                  : {}),
              },
            }
          : {}),
      },
      payment_method_update: withoutNulls({
        enabled: f.payment_method_update.enabled,
        payment_method_configuration: f.payment_method_update.payment_method_configuration,
      }) as Stripe.BillingPortal.ConfigurationCreateParams.Features.PaymentMethodUpdate,
      invoice_history: { enabled: f.invoice_history.enabled },
      customer_update: f.customer_update.enabled
        ? {
            enabled: true,
            allowed_updates: listOrEmpty(f.customer_update.allowed_updates),
          }
        : { enabled: false },
      subscription_update: subscriptionUpdate,
    },
    ...(Object.keys(businessProfile).length > 0 ? { business_profile: businessProfile } : {}),
    ...(defaults.default_return_url ? { default_return_url: defaults.default_return_url } : {}),
    ...common,
  };
}

/**
 * The same params as an update. On an update a key left out KEEPS its old
 * value, so everything this module manages is stated — "" clears a value
 * (a condition list, a URL, a headline the default no longer has) and a
 * disabled cancellation reason is said to be disabled.
 */
function asUpdateParams(p: ConfigParams): Stripe.BillingPortal.ConfigurationUpdateParams {
  const {
    subscription_update: update,
    subscription_cancel: cancel,
    payment_method_update: methods,
    ...features
  } = p.features;
  return {
    ...p,
    business_profile: {
      headline: "",
      privacy_policy_url: "",
      terms_of_service_url: "",
      ...p.business_profile,
    },
    default_return_url: p.default_return_url ?? "",
    features: {
      ...features,
      ...(methods ? { payment_method_update: { payment_method_configuration: "", ...methods } } : {}),
      ...(cancel ? { subscription_cancel: { cancellation_reason: { enabled: false }, ...cancel } } : {}),
      ...(update ? { subscription_update: { schedule_at_period_end: { conditions: "" }, ...update } } : {}),
    },
  };
}

type Loose = Record<string, unknown> | undefined;
const obj = (x: unknown): Loose =>
  x && typeof x === "object" ? (x as Record<string, unknown>) : undefined;
const sortedStrings = (x: unknown) =>
  Array.isArray(x)
    ? x.map((v) => (typeof v === "string" ? v : String(obj(v)?.id))).sort()
    : x;

/** Drops null / undefined / "" / [] and the objects left empty by that. */
function prune(x: unknown): unknown {
  if (Array.isArray(x)) {
    const items = x.map(prune).filter((v) => v !== undefined);
    return items.length > 0 ? items : undefined;
  }
  if (x && typeof x === "object") {
    const entries = Object.entries(x)
      .map(([k, v]) => [k, prune(v)] as const)
      .filter(([, v]) => v !== undefined);
    return entries.length > 0 ? Object.fromEntries(entries) : undefined;
  }
  return x === null || x === "" ? undefined : x;
}

/**
 * One comparable form for our configuration params AND for a configuration
 * Stripe returns: only the keys this module writes, nulls and empties
 * dropped, lists sorted. Equal forms = nothing to update.
 */
export function canonicalPortalConfig(x: unknown): string {
  const c = obj(x);
  const f = obj(c?.features);
  const cancel = obj(f?.subscription_cancel);
  const reason = obj(cancel?.cancellation_reason);
  const update = obj(f?.subscription_update);
  const products = Array.isArray(update?.products)
    ? update.products
        .map((p) => ({ product: obj(p)?.product, prices: sortedStrings(obj(p)?.prices) }))
        .sort((a, b) => String(a.product).localeCompare(String(b.product)))
    : undefined;
  const conditions = obj(update?.schedule_at_period_end)?.conditions;
  const bp = obj(c?.business_profile);
  const canonical = {
    business_profile: {
      headline: bp?.headline,
      privacy_policy_url: bp?.privacy_policy_url,
      terms_of_service_url: bp?.terms_of_service_url,
    },
    default_return_url: c?.default_return_url,
    features: {
      customer_update: obj(f?.customer_update)?.enabled
        ? { enabled: true, allowed_updates: sortedStrings(obj(f?.customer_update)?.allowed_updates) }
        : { enabled: false },
      invoice_history: { enabled: obj(f?.invoice_history)?.enabled },
      payment_method_update: {
        enabled: obj(f?.payment_method_update)?.enabled,
        payment_method_configuration: obj(f?.payment_method_update)?.payment_method_configuration,
      },
      subscription_cancel: {
        enabled: cancel?.enabled,
        mode: cancel?.mode,
        proration_behavior: cancel?.proration_behavior,
        cancellation_reason: reason?.enabled
          ? {
              enabled: true,
              options: sortedStrings(reason.options),
              feedback_options: sortedStrings(reason.feedback_options),
            }
          : undefined,
      },
      subscription_update: {
        enabled: update?.enabled,
        billing_cycle_anchor: update?.billing_cycle_anchor,
        default_allowed_updates: sortedStrings(update?.default_allowed_updates),
        proration_behavior: update?.proration_behavior,
        products,
        conditions: Array.isArray(conditions)
          ? conditions.map((k) => obj(k)?.type).sort()
          : undefined,
      },
    },
    login_page: { enabled: obj(c?.login_page)?.enabled },
    marker: obj(c?.metadata)?.matio_config,
    name: c?.name,
  };
  // `false` survives prune (only null / "" / [] / {} go), so an explicit
  // "off" still differs from "on".
  return JSON.stringify(prune(canonical) ?? {});
}

export type TierSetupStripe = Pick<Stripe, "products" | "prices" | "subscriptions"> & {
  billingPortal: Pick<Stripe["billingPortal"], "configurations">;
};

const LIVE_STATUSES = ["active", "trialing", "past_due", "unpaid", "paused"] as const;

const productId = (p: string | { id: string }) => (typeof p === "string" ? p : p.id);
const isMissing = (err: unknown) =>
  (err as { code?: unknown } | null)?.code === "resource_missing";
/** An error by its class and code — never its message, which quotes the request. */
export function errorCode(err: unknown): string {
  const e = err as { type?: unknown; code?: unknown } | null;
  const type = typeof e?.type === "string" ? e.type : err instanceof Error ? err.name : "unknown";
  return typeof e?.code === "string" ? `${type}/${e.code}` : type;
}

type Write = { label: string; run: () => Promise<unknown> };

/**
 * Exit code: 0 done (or nothing to do), 1 a write or the audit failed (the
 * later steps are still reported), 3 refused before any write.
 */
export async function runTierSetup(
  stripe: TierSetupStripe,
  opts: TierSetupOptions,
  log: (line: string) => void,
): Promise<0 | 1 | 3> {
  const refusals: string[] = [];
  const refuse = (line: string) => refusals.push(line);

  // 1. The live Premium price: the plan every subscriber holds. Checked
  // field by field; the only write it may ever get is `metadata.tier`.
  let premium: Stripe.Price;
  try {
    premium = await stripe.prices.retrieve(opts.premiumPriceId);
  } catch (err) {
    log(`refused: premium price ${opts.premiumPriceId} could not be read (${errorCode(err)})`);
    return 3;
  }
  const premiumChecks: [boolean, string][] = [
    [premium.active, "active"],
    [premium.currency === "usd", "currency usd"],
    [premium.recurring?.interval === "month" && premium.recurring.interval_count === 1, "monthly"],
    [premium.unit_amount === TIER_SPECS.premium.priceCents, `unit_amount ${TIER_SPECS.premium.priceCents}`],
    [premium.tax_behavior === "exclusive", "tax_behavior exclusive"],
    [
      premium.metadata?.tier === undefined || premium.metadata.tier === "premium",
      "metadata.tier absent or premium",
    ],
  ];
  for (const [ok, what] of premiumChecks) {
    if (!ok) refuse(`refused: premium price ${premium.id} is not ${what}`);
  }
  const premiumProductId = productId(premium.product);
  let premiumProduct: Stripe.Product | null = null;
  try {
    premiumProduct = await stripe.products.retrieve(premiumProductId);
    const tag = premiumProduct.metadata?.tier;
    if (tag !== undefined && tag !== "premium") {
      refuse(`refused: premium product ${premiumProductId} carries another metadata.tier`);
    }
  } catch (err) {
    refuse(`refused: premium product ${premiumProductId} could not be read (${errorCode(err)})`);
  }
  const taxCode = premiumProduct?.tax_code ? productId(premiumProduct.tax_code) : null;

  // 2. The two new products, by the ids we give them.
  const writes: Write[] = [];
  for (const tier of NEW_TIERS) {
    const spec = TIER_CATALOG[tier];
    try {
      const existing = await stripe.products.retrieve(spec.product);
      if (!existing.active) refuse(`refused: product ${spec.product} exists but is archived`);
      if (existing.metadata?.tier !== tier) {
        refuse(`refused: product ${spec.product} does not carry metadata.tier ${tier}`);
      }
    } catch (err) {
      if (!isMissing(err)) throw err;
      writes.push({
        label: `create product ${spec.product} (${tier})`,
        run: () =>
          stripe.products.create({
            id: spec.product,
            name: spec.name,
            metadata: { tier },
            ...(taxCode ? { tax_code: taxCode } : {}),
          }),
      });
    }
  }

  // 3. Their prices, by lookup key — inactive ones included: a lookup key
  // on an archived price is somebody's earlier decision, and this script
  // never archives a price or moves a key to settle it.
  const listed = await stripe.prices.list({
    lookup_keys: NEW_TIERS.map((t) => TIER_CATALOG[t].lookupKey),
    limit: 10,
  });
  const priceIds: Partial<Record<SubscriptionTier, string>> = { premium: premium.id };
  const createdPrices: NewTier[] = [];
  for (const tier of NEW_TIERS) {
    const spec = TIER_CATALOG[tier];
    const found = listed.data.filter((p) => p.lookup_key === spec.lookupKey);
    if (found.length === 0) {
      createdPrices.push(tier);
      continue;
    }
    const p = found[0];
    const ok =
      found.length === 1 &&
      p.active &&
      productId(p.product) === spec.product &&
      p.unit_amount === TIER_SPECS[tier].priceCents &&
      p.currency === "usd" &&
      p.recurring?.interval === "month" &&
      p.recurring.interval_count === 1 &&
      p.tax_behavior === "exclusive" &&
      p.metadata?.tier === tier &&
      p.metadata?.plan === "monthly";
    if (ok) priceIds[tier] = p.id;
    else refuse(`refused: price ${p.id} (lookup key ${spec.lookupKey}) does not match the ${tier} tier`);
  }

  // 4. The portal: the default configuration is read and copied, never
  // changed. Plan switching already on there would mean every subscriber
  // can switch today — the "ships dark" assumption would be false.
  const defaults =
    (await stripe.billingPortal.configurations.list({ is_default: true, limit: 1 })).data[0] ??
    null;
  if (defaults?.features.subscription_update.enabled) {
    refuse(`refused: the default portal configuration ${defaults.id} already has subscription_update enabled`);
  }
  if (
    defaults &&
    !(
      defaults.features.subscription_cancel.enabled &&
      defaults.features.subscription_cancel.mode === "at_period_end"
    )
  ) {
    refuse(
      `refused: the default portal configuration ${defaults.id} does not cancel at period end`,
    );
  }
  const ours =
    (
      await stripe.billingPortal.configurations.list({
        active: true,
        limit: 100,
        expand: ["data.features.subscription_update.products"],
      })
    ).data.find((c) => c.metadata?.matio_config === PORTAL_CONFIG_MARKER.matio_config) ??
    null;

  if (refusals.length > 0) {
    for (const line of refusals) log(line);
    log("nothing written");
    return 3;
  }

  // 5. The remaining writes, in dependency order.
  for (const tier of createdPrices) {
    const spec = TIER_CATALOG[tier];
    writes.push({
      label: `create price ${spec.lookupKey} (${tier}, ${TIER_SPECS[tier].priceCents} usd / month)`,
      run: async () => {
        const created = await stripe.prices.create({
          product: spec.product,
          unit_amount: TIER_SPECS[tier].priceCents,
          currency: "usd",
          recurring: { interval: "month" },
          tax_behavior: "exclusive",
          lookup_key: spec.lookupKey,
          metadata: { tier, plan: "monthly" },
        });
        priceIds[tier] = created.id;
      },
    });
  }
  if (premium.metadata?.tier !== "premium") {
    writes.push({
      label: `stamp metadata.tier premium on price ${premium.id}`,
      run: () => stripe.prices.update(premium.id, { metadata: { tier: "premium" } }),
    });
  }
  if (opts.renamePremium && premiumProduct?.name !== PREMIUM_PRODUCT_NAME) {
    writes.push({
      label: `rename product ${premiumProductId} to "${PREMIUM_PRODUCT_NAME}"`,
      run: () => stripe.products.update(premiumProductId, { name: PREMIUM_PRODUCT_NAME }),
    });
  }

  let failed = false;
  const runWrites = async (list: Write[]) => {
    for (const w of list) {
      if (!opts.apply) {
        log(`would ${w.label}`);
        continue;
      }
      try {
        await w.run();
        log(`done: ${w.label}`);
      } catch (err) {
        failed = true;
        log(`FAILED: ${w.label} (${errorCode(err)})`);
      }
    }
  };
  await runWrites(writes);

  // 6. Our configuration, once every price it lists exists. In a dry run a
  // price still to be created has no id yet: the configuration is reported
  // as a write without being compared.
  const missing = opts.portalProducts.filter((t) => !priceIds[t]);
  let configId = ours?.id ?? null;
  if (missing.length > 0) {
    if (opts.apply) {
      failed = true;
      log(`FAILED: portal configuration not written — no price for ${missing.join(", ")}`);
    } else {
      log(`would ${ours ? `update portal configuration ${ours.id}` : "create the portal configuration"}`);
    }
  } else {
    const catalog = {
      standard: { product: TIER_CATALOG.standard.product, price: priceIds.standard ?? "" },
      premium: { product: premiumProductId, price: premium.id },
      superfan: { product: TIER_CATALOG.superfan.product, price: priceIds.superfan ?? "" },
    };
    const params = buildPortalConfigParams(defaults, catalog, opts);
    const cancel = params.features.subscription_cancel;
    if (!(cancel?.enabled && cancel.mode === "at_period_end")) {
      // Unreachable through the refusals above; kept as the last word,
      // because a portal without cancel strands every subscriber.
      log("refused: the configuration would not cancel at period end");
      return 3;
    }
    if (!ours) {
      await runWrites([
        {
          label: "create the portal configuration",
          run: async () => {
            configId = (await stripe.billingPortal.configurations.create(params)).id;
          },
        },
      ]);
    } else if (canonicalPortalConfig(ours) !== canonicalPortalConfig(params)) {
      const want = JSON.parse(canonicalPortalConfig(params)) as Record<string, unknown>;
      const have = JSON.parse(canonicalPortalConfig(ours)) as Record<string, unknown>;
      const changed = [...new Set([...Object.keys(want), ...Object.keys(have)])].filter(
        (k) => JSON.stringify(want[k]) !== JSON.stringify(have[k]),
      );
      await runWrites([
        {
          label: `update portal configuration ${ours.id} (${changed.join(", ")})`,
          run: () => stripe.billingPortal.configurations.update(ours.id, asUpdateParams(params)),
        },
      ]);
    } else {
      log(`portal configuration ${ours.id} is up to date`);
    }
  }

  // 7. Read-only audit of the subscriptions that are or may become live:
  // which price they are on. Counts, plus the ids of the ones that do not
  // fit a single tier price — the portal cannot switch those.
  const tierPrices = new Set(Object.values(priceIds));
  const audit = { onTierPrices: 0, other: [] as string[], multiItem: [] as string[], scheduled: [] as string[] };
  try {
    for (const status of LIVE_STATUSES) {
      let startingAfter: string | undefined;
      for (;;) {
        const page = await stripe.subscriptions.list({
          status,
          limit: 100,
          ...(startingAfter ? { starting_after: startingAfter } : {}),
        });
        for (const sub of page.data) {
          const items = sub.items.data;
          if (items.length > 1) audit.multiItem.push(sub.id);
          else if (items[0] && tierPrices.has(items[0].price.id)) audit.onTierPrices += 1;
          else audit.other.push(sub.id);
          if (sub.schedule) audit.scheduled.push(sub.id);
        }
        if (!page.has_more || page.data.length === 0) break;
        startingAfter = page.data[page.data.length - 1].id;
      }
    }
    log(`audit: ${audit.onTierPrices} live subscription(s) on a tier price`);
    log(`audit: ${audit.other.length} on another price${audit.other.length ? ` — ${audit.other.join(", ")}` : ""}`);
    log(`audit: ${audit.multiItem.length} with several items${audit.multiItem.length ? ` — ${audit.multiItem.join(", ")}` : ""}`);
    log(`audit: ${audit.scheduled.length} with a schedule${audit.scheduled.length ? ` — ${audit.scheduled.join(", ")}` : ""}`);
  } catch (err) {
    failed = true;
    log(`FAILED: the subscription audit (${errorCode(err)})`);
  }

  if (opts.apply && !failed) {
    log("set these when the tiers launch (not before):");
    log(`STRIPE_PRICE_STANDARD=${priceIds.standard}`);
    log(`STRIPE_PRICE_SUPERFAN=${priceIds.superfan}`);
    log(`STRIPE_PORTAL_CONFIGURATION=${configId}`);
  }
  if (!opts.apply) log("dry run — nothing written; re-run with --apply");
  return failed ? 1 : 0;
}
