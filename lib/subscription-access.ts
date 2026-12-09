import "server-only";
import { and, desc, eq, gt, inArray, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { subscriptions } from "@/db/schema";
import { ACCESS_GRANTING_STATUSES } from "@/lib/subscription-status";
import type { SubscriptionTier } from "@/lib/subscription-tiers";

// The status list itself lives in the universal lib/subscription-status.ts
// (the erasure core needs it under tsx); this module stays the app's import
// site for it.
export { ACCESS_GRANTING_STATUSES } from "@/lib/subscription-status";

// "A subscription row that still grants access": an access-granting status
// AND a period that has not ended. The ONE predicate every "does this person
// already hold a live subscription?" question asks — the playback gate below,
// both checkout pre-flights, /subscribe's already-subscribed state and the
// pay-first claim's rebind check (#515 №108). The period half is what keeps a
// stale row (a lost customer.subscription.deleted, a mirror frozen past its
// term) from reading as a live subscriber: such a row grants no playback, so it
// must not block a purchase either. NOT the partial unique index's predicate,
// which is status-only — the mirror's duplicate guard asks that one on purpose
// (lib/subscription-mirror.ts).
export function liveAccessCondition(now: Date = new Date()): SQL {
  return and(
    inArray(subscriptions.status, [...ACCESS_GRANTING_STATUSES]),
    gt(subscriptions.currentPeriodEnd, now),
  ) as SQL;
}

// Returns true if the user currently has an access-granting subscription
// whose current_period_end is still in the future. The period-end check
// is belt-and-braces: if customer.subscription.deleted gets dropped, the
// row stays at status='active' in our DB but the timestamp prevents free
// playback past the user's actual term.
export async function hasActiveSubscription(userId: string): Promise<boolean> {
  const [sub] = await db
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(and(eq(subscriptions.userId, userId), liveAccessCondition()))
    .orderBy(desc(subscriptions.updatedAt))
    .limit(1);
  return !!sub;
}

// The tier of the user's live subscription, or null without one — the SAME
// row hasActiveSubscription() finds (same predicate, same order), so a
// playback gate that asks this instead answers "may they watch?" and "at
// what quality?" in one query. hasActiveSubscription() stays for every
// caller that only needs the yes/no.
export async function activeSubscriptionTier(
  userId: string,
): Promise<SubscriptionTier | null> {
  const [sub] = await db
    .select({ tier: subscriptions.tier })
    .from(subscriptions)
    .where(and(eq(subscriptions.userId, userId), liveAccessCondition()))
    .orderBy(desc(subscriptions.updatedAt))
    .limit(1);
  return sub?.tier ?? null;
}
