// The Stripe side of the membership tiers (#537): the Standard and Superfan
// products + prices, the `tier` stamp on the live Premium price, and the
// Customer Portal configuration that lets a subscriber switch plans. Thin
// glue over lib/stripe-tiers-setup.ts; runbook:
// docs/runbooks/subscription-tiers.md.
//
//   STRIPE_SECRET_KEY=sk_test_… pnpm -s stripe:tiers --premium-price price_…           # dry run
//   STRIPE_SECRET_KEY=sk_test_… pnpm -s stripe:tiers --premium-price price_… --apply   # write
//
// Deliberately NOT loading .env.local: that file carries the LIVE key, and a
// change to the live account's catalogue has to be an explicit act. Nothing
// it writes is customer-visible on its own: the new prices are offered only
// once STRIPE_PRICE_STANDARD / STRIPE_PRICE_SUPERFAN are set, the portal
// configuration only once STRIPE_PORTAL_CONFIGURATION names it.
//
// Exit codes: 0 done · 1 a write or a read failed · 2 bad arguments or no
// key (nothing done) · 3 refused (nothing written).
import Stripe from "stripe";

import {
  errorCode,
  parseTierSetupArgs,
  runTierSetup,
  TIER_SETUP_USAGE,
} from "../lib/stripe-tiers-setup";

const parsed = parseTierSetupArgs(process.argv.slice(2));
if (!parsed.ok) {
  console.error(parsed.usage);
  process.exit(2);
}
const secretKey = process.env.STRIPE_SECRET_KEY;
if (!secretKey) {
  console.error(
    "STRIPE_SECRET_KEY must be passed explicitly (this script does not read .env.local on purpose).\n\n" +
      TIER_SETUP_USAGE,
  );
  process.exit(2);
}
const { opts } = parsed;

// No apiVersion: the SDK's own default IS the pinned version
// (lib/stripe-api-version.test.ts holds them together).
const stripe = new Stripe(secretKey);

console.log(
  `${opts.apply ? "APPLY" : "DRY RUN"} — Stripe ${secretKey.startsWith("sk_live_") ? "LIVE" : "test"} mode`,
);
runTierSetup(stripe, opts, (line) => console.log(line))
  .then((code) => process.exit(code))
  .catch((err) => {
    // The class and code only — a Stripe message quotes the request.
    console.error(`failed: ${errorCode(err)}`);
    process.exit(1);
  });
