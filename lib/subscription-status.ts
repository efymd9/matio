// Single source of truth for which subscription statuses grant access.
// past_due is included so a user whose latest invoice failed isn't
// immediately locked out of the product they're paying for — Stripe
// retries the invoice over several days; during that window the user
// should still be able to watch and to update their card via the
// Customer Portal (which is where they'll go to fix the situation).
// Once Stripe gives up retrying (`unpaid`) the mirror writes `canceled`, so
// that state never lands in this set (lib/subscription-mirror.ts).
//
// Universal on purpose (no `server-only`): the constant is read by the
// account-erasure core (lib/erase-user.ts), which `scripts/erase-user.ts`
// runs under tsx — and a tsx script cannot load a `server-only` module
// (docs/gotchas.md). The app keeps importing it from
// lib/subscription-access.ts, which re-exports it next to
// hasActiveSubscription().
export const ACCESS_GRANTING_STATUSES = [
  "active",
  "trialing",
  "past_due",
] as const;

// Stripe statuses under which a subscription still holds its owner's access
// slot — exactly the ones the mirror writes as an access-granting status
// (`paused` → past_due; `unpaid` → canceled, lib/subscription-mirror.ts).
// Asked of ANOTHER subscription before a stale row of it is believed or
// ignored (#515 №108): by the mirror's duplicate guard and by the guest
// claim's rebind check. lib/subscription-mirror.status.test.ts pins it to
// the mirror's mapping, status by status.
const STRIPE_STATUSES_HOLDING_ACCESS: readonly string[] = [
  "active",
  "trialing",
  "past_due",
  "paused",
];

export function liveAtStripe(status: string): boolean {
  return STRIPE_STATUSES_HOLDING_ACCESS.includes(status);
}
