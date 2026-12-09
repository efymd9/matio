import "server-only";
import { paymentsEnabled } from "@/lib/free-mode";

// The Stripe Customer Portal configuration with plan switching (#537) and
// the rule for offering a plan change. One reader of
// STRIPE_PORTAL_CONFIGURATION, shared by /api/billing-portal and the pages
// that decide whether to show "Change plan".
//
// A payment surface: with payments off, legacy subscribers keep the
// default configuration they always had (cancel and invoices, no plan to
// switch to). Unset or blank = the default configuration.
export function portalConfiguration(): string | undefined {
  if (!paymentsEnabled()) return undefined;
  return process.env.STRIPE_PORTAL_CONFIGURATION?.trim() || undefined;
}

// Switching is possible only through our configuration, and only means
// something while there is more than one plan on sale.
export function planSwitchAvailable(offeredCount: number): boolean {
  return portalConfiguration() !== undefined && offeredCount > 1;
}

// A subscriber is offered "Change plan" only on a subscription that is
// running normally: not past due (the card comes first) and not already
// set to end.
export function canChangePlan(
  offeredCount: number,
  sub: { status: string; cancelAtPeriodEnd: boolean },
): boolean {
  return (
    planSwitchAvailable(offeredCount) &&
    (sub.status === "active" || sub.status === "trialing") &&
    !sub.cancelAtPeriodEnd
  );
}
