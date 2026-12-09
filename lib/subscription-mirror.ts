import "server-only";
import crypto from "node:crypto";
import * as Sentry from "@sentry/nextjs";
import type Stripe from "stripe";
import { and, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/db";
import { subscriptions, users } from "@/db/schema";
import {
  fromStripeMetadata,
  toFirstColumns,
  toLastColumns,
} from "@/lib/attribution";
import {
  CAPI_IDENTITY_SCRUB,
  fromCapiMetadata,
  metadataHasCapiConsent,
  metadataHasCapiIdentity,
} from "@/lib/capi-identity";
import {
  claimGuestCheckout,
  isErasedCustomer,
  isGuestSubscription,
} from "@/lib/guest-checkout";
import { sendCapiEvents } from "@/lib/meta-capi";
import { describeError } from "@/lib/observability";
import {
  captureServerEvent,
  metadataHasPosthogConsent,
} from "@/lib/posthog-server";
import { getStripe } from "@/lib/stripe";
import { ACCESS_GRANTING_STATUSES } from "@/lib/subscription-access";
import { liveAtStripe } from "@/lib/subscription-status";
import {
  classifyPrice,
  type SubscriptionTier,
  tierPriceIds,
} from "@/lib/subscription-tiers";
import { markUserTrialsConverted } from "@/lib/trial";

// mirrorSubscription used to live inside app/api/webhooks/stripe/route.ts.
// It moved here (unchanged in behavior for non-guest subscriptions) so the
// /welcome success page can run the SAME idempotent mirror inline and close
// the webhook-vs-redirect race for guest (pay-first) checkouts without
// polling — whichever writer commits first wins; the other's upsert is a
// no-op keyed on stripe_subscription_id. The data source is always a
// server-side Stripe retrieve/webhook payload, never client state, so the
// "all payment state flows through Stripe webhooks" rule keeps its meaning:
// Stripe remains the single source of truth.
//
// Failure contract: THROWS on errors. The webhook caller rolls back its
// stripe_events claim so Stripe retries; /welcome catches and renders a
// degraded state while the webhook retry heals.

const STATUS_MAP: Record<
  Stripe.Subscription.Status,
  "active" | "past_due" | "canceled" | "trialing"
> = {
  active: "active",
  trialing: "trialing",
  past_due: "past_due",
  // `unpaid` is where Stripe leaves a subscription once every payment retry
  // has failed (with the "mark as unpaid" recovery setting): Stripe no
  // longer collects, so the status is what ends access. past_due
  // grants access BECAUSE Stripe is still retrying; unpaid is the state where
  // it has stopped, so it grants none. Paying the open invoice later moves the
  // sub back to `active`, and that update restores access (without a second
  // conversion — see `reentersAccess` below).
  unpaid: "canceled",
  canceled: "canceled",
  incomplete: "canceled",
  incomplete_expired: "canceled",
  // Stripe's Customer Portal "pause payment collection" feature drops the
  // sub into paused. We map to past_due (access-granting) so a customer
  // who pauses for a trip doesn't lose playback the moment they pause —
  // they're still a subscriber, billing is just suspended.
  paused: "past_due",
};

// Three tiers, one interval (#537): every membership is monthly, and the
// TIER is what the price sells. The 'annual' enum value is retained in
// db/schema/subscriptions.ts for historical rows (pre-launch test data) but
// isn't issued for any new subscription.
//
// A price is the membership when it is one a tier's env var names
// (STRIPE_PRICE_STANDARD / _MONTHLY / _SUPERFAN) OR it says so itself:
// scripts/stripe-setup.ts stamps `metadata.plan` on every price it creates,
// and a price change leaves every existing subscription on its OLD price id
// (#514) — the env vars alone would stop recognising them the moment they
// move. Deliberately NOT "any monthly recurring price": that would grant the
// membership for whatever else the Stripe account ever bills. The rules, and
// which tier a price sells, are lib/subscription-tiers.ts:classifyPrice.

// The item the mirror reads price, period and amount from. Item order is not
// a Stripe contract, so the membership item is looked for rather than assumed
// to be first; with none recognised, the first item still supplies the period
// (an existing row keeps being mirrored on its stored plan — below).
function membershipItem(
  sub: Stripe.Subscription,
  ids: Partial<Record<SubscriptionTier, string>>,
): Stripe.SubscriptionItem | undefined {
  const items = sub.items.data;
  return items.find((i) => classifyPrice(i.price, ids) !== null) ?? items[0];
}

// Stable UUID-shaped string from a seed, so PostHog can de-dupe an event
// fired by both guest-checkout writers (welcome page + webhook) for the
// same subscription.
function deterministicUuid(seed: string): string {
  const h = crypto.createHash("sha256").update(seed).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

export async function mirrorSubscription(sub: Stripe.Subscription) {
  const customerId =
    typeof sub.customer === "string" ? sub.customer : sub.customer.id;

  let [user] = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(eq(users.stripeCustomerId, customerId))
    .limit(1);
  if (!user) {
    if (isGuestSubscription(sub)) {
      // "No user" has two meanings for a guest sub, and only one of them is
      // the pay-first design. The other is an ERASED account (art. 17): the
      // users row is gone on purpose, and the claim below would bring it —
      // and the Clerk user, and the address — back. The tombstone written by
      // the erasure handler tells them apart. Consume the event (return, not
      // throw): a retry could never change the answer.
      if (await isErasedCustomer(customerId)) {
        console.warn(
          "Stripe webhook: customer belongs to an erased account — guest checkout NOT re-claimed",
          { customerId, subId: sub.id },
        );
        return;
      }
      // Pay-first checkout: no user existed before payment by design.
      // Claim creates the Clerk user from the checkout email and binds
      // the customer to the users mirror row; a failure here throws so
      // the event is retried rather than consumed (a paid customer with
      // no account is the one outcome this flow must never produce).
      const claim = await claimGuestCheckout(sub);
      const [claimed] = await db
        .select({ id: users.id, email: users.email })
        .from(users)
        .where(eq(users.id, claim.userId))
        .limit(1);
      if (!claimed) {
        throw new Error(
          `guest checkout: users row missing right after claim (user ${claim.userId}, sub ${sub.id})`,
        );
      }
      user = claimed;
    } else {
      console.warn("Stripe webhook: no local user for customer", {
        customerId,
      });
      return;
    }
  }

  const ids = tierPriceIds(process.env);
  const item = membershipItem(sub, ids);
  const priced = classifyPrice(item?.price, ids);
  const resolvedPlan = priced ? "monthly" : null;

  const mappedStatus = STATUS_MAP[sub.status];

  // current_period_end moved to per-item in newer Stripe API versions.
  // For access-granting statuses it is mandatory: defaulting to now()
  // would make the gate `currentPeriodEnd > now()` evaluate false the
  // instant we wrote the row, locking a just-paid user out of the
  // product they paid for. Throw so Stripe retries — and every caller
  // mirrors a fresh retrieve except customer.subscription.deleted, whose
  // snapshot is terminal (so never access-granting), so a retry reads the
  // subscription again rather than the same payload. For canceled-track
  // statuses (canceled / incomplete / incomplete_expired) the field
  // may legitimately be absent — store the epoch so the gate is
  // definitely false without an explicit branch.
  const grantsAccess =
    mappedStatus === "active" ||
    mappedStatus === "trialing" ||
    mappedStatus === "past_due";
  if (grantsAccess && !item?.current_period_end) {
    throw new Error(
      `Stripe subscription ${sub.id} status=${sub.status} missing current_period_end`,
    );
  }
  const periodEnd = item?.current_period_end
    ? new Date(item.current_period_end * 1000)
    : new Date(0);

  // The Customer Portal sets sub.cancel_at (a timestamp), not the legacy
  // cancel_at_period_end boolean — treat either as "scheduled to cancel".
  const cancelScheduled = sub.cancel_at_period_end || sub.cancel_at != null;

  // Stripe metadata is string-only; null / undefined slots simply aren't
  // present so fromStripeMetadata returns nulls for missing keys.
  // attribution lives on subscription_data.metadata, set by startCheckout.
  const attribution = fromStripeMetadata(sub.metadata);

  // Read the prior status BEFORE the upsert so we can fire the Meta Purchase
  // event exactly once — on the transition INTO an access-granting state.
  // mirrorSubscription runs on every renewal / invoice.paid / update too, so
  // firing unconditionally here would double-count subscriptions in Ads
  // Manager.
  const [priorRow] = await db
    .select({
      status: subscriptions.status,
      plan: subscriptions.plan,
      tier: subscriptions.tier,
    })
    .from(subscriptions)
    .where(eq(subscriptions.stripeSubscriptionId, sub.id))
    .limit(1);
  const priorWasAccessGranting = priorRow
    ? (ACCESS_GRANTING_STATUSES as readonly string[]).includes(priorRow.status)
    : false;

  // A price the mirror does not recognise (#514). A row that already exists
  // keeps being mirrored — status, period, cancellation — on the plan stored
  // when it was created: freezing it would lock a subscriber out at the end
  // of the period while Stripe goes on charging them. Only CREATING a row
  // for an unrecognised price is refused, and loudly: Stripe took the money
  // and nobody gets access until an operator looks (Sentry + the log, ids
  // only). The guest claim above has already run on purpose — the buyer has
  // an account to sign in to once the price is recognised.
  //
  // The route stamps the event processed after this return, so a plain
  // Dashboard Resend of it is answered as a duplicate and does nothing. The
  // recovery the alert names: recognise the price (metadata.plan=monthly, or
  // STRIPE_PRICE_MONTHLY), then touch the subscription in Stripe — any
  // metadata edit fires a fresh customer.subscription.updated, mirrored from
  // a retrieve — or delete that event's stripe_events row before Resend.
  const plan = resolvedPlan ?? priorRow?.plan ?? null;
  if (!plan) {
    const ids = {
      subId: sub.id,
      priceId: item?.price.id,
      customerId,
    };
    console.error(
      "STRIPE_MIRROR_ALERT unknown price — subscription NOT mirrored (paid without access). Recognise the price, then edit the subscription in Stripe (fires a fresh customer.subscription.updated) or delete the event's stripe_events row before Resend — a plain Resend is answered as a duplicate.",
      ids,
    );
    Sentry.captureMessage(
      "STRIPE_MIRROR_ALERT unknown price — subscription NOT mirrored",
      { level: "error", tags: ids },
    );
    return;
  }
  if (!resolvedPlan) {
    console.warn(
      "Stripe webhook: unrecognised price — mirrored on the row's stored plan",
      { subId: sub.id, priceId: item?.price.id },
    );
  }

  // The tier follows the price, so a plan switch in the Customer Portal (same
  // subscription, new price) updates the row in place. A recognised price
  // that says nothing about its tier keeps the row's stored one (an unknown
  // price does too — the guard above); only a NEW row with no tier
  // information at all lands on the lowest tier, never the highest — what the
  // tier unlocks must never be guessed upward. Ids only in the warn.
  if (priced && priced.tier === null) {
    console.warn("subscription mirror: membership price carries no tier", {
      subId: sub.id,
      priceId: item?.price.id,
    });
  }
  const tier: SubscriptionTier = priced?.tier ?? priorRow?.tier ?? "standard";

  // Guest checkouts bypass the signed-in flow's two duplicate-purchase
  // guards (there was no user to check), so the guard moves here: if this
  // user already holds a DIFFERENT access-granting subscription, do NOT
  // mirror this one — the upsert would push this row into the partial
  // unique index predicate and 500 the webhook forever. It guards EVERY
  // transition into access, guest or not: a signed-in subscription can
  // come back too — `unpaid` (stored `canceled`, no access) returns to
  // `active` when its open invoice is paid, and by then the same user may
  // hold another access-granting row (bought while the first one granted
  // nothing).
  //
  // The other row is RECONCILED before it is believed (#515 №108): its status
  // may be stale (a lost customer.subscription.deleted, a webhook outage past
  // Stripe's retries), and a stale row would otherwise refuse a paying buyer
  // forever. So Stripe is asked about it by id. Not live there → that row is
  // closed (one UPDATE) and this subscription is mirrored as usual. Live there
  // → a real duplicate, guest or signed-in alike: alert and return, by
  // deliberate choice (LIVE Stripe, solo operator) — the duplicate keeps
  // charging in Stripe until manually refunded/canceled, but the customer
  // keeps access via their original row and nothing crashes. Never
  // auto-refund from a webhook. No throw for the signed-in kind either: the
  // ordering case a retry could heal (a new subscription's `created` landing
  // before the old one's `deleted`) is already handled above — the reconcile
  // asks Stripe and closes the stale row itself — so what reaches the alert
  // is a real double purchase, and a throw would only make Stripe redeliver
  // the same event for days. The alert also goes to Sentry (ids only), since
  // a duplicate needs a manual refund.
  // The query asks the INDEX's predicate (status only), not
  // liveAccessCondition: a row past its period still occupies the index, and
  // is exactly the row that has to be reconciled.
  //
  // Keyed on !priorWasAccessGranting (NOT !priorRow): the dangerous write
  // is any TRANSITION into an access-granting status — including the UPDATE
  // path where a non-access-granting row for this sub already exists
  // (e.g. created(incomplete)→'canceled' mirrored first, then a later
  // active edge). !priorRow would skip the guard there and let the
  // onConflictDoUpdate flip it into the index → permanent 500. A sub
  // whose OWN row is already access-granting (priorWasAccessGranting=true,
  // i.e. a renewal/update) is safe to update in place — it's the user's
  // single row inside the index predicate — and costs no extra read.
  if (grantsAccess && !priorWasAccessGranting) {
    const [other] = await db
      .select({
        id: subscriptions.id,
        stripeSubscriptionId: subscriptions.stripeSubscriptionId,
      })
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.userId, user.id),
          inArray(subscriptions.status, [...ACCESS_GRANTING_STATUSES]),
          ne(subscriptions.stripeSubscriptionId, sub.id),
        ),
      )
      .limit(1);
    if (other && (await otherSubscriptionStillLive(user.id, other))) {
      const ids = {
        userId: user.id,
        existingRowId: other.id,
        existingStripeSubId: other.stripeSubscriptionId,
        duplicateStripeSubId: sub.id,
        duplicateCustomerId: customerId,
      };
      console.error(
        "PAY_FIRST_ALERT SUBSCRIPTION DUPLICATE: user already has an access-granting subscription — this Stripe sub NOT mirrored. User keeps access via the existing row; the duplicate Stripe sub needs a manual refund/cancel.",
        ids,
      );
      Sentry.captureMessage(
        "PAY_FIRST_ALERT SUBSCRIPTION DUPLICATE — not mirrored, needs a manual refund",
        {
          level: "error",
          tags: { ...ids, guest: isGuestSubscription(sub) ? "1" : "0" },
        },
      );
      return;
    }
  }

  await db
    .insert(subscriptions)
    .values({
      userId: user.id,
      stripeSubscriptionId: sub.id,
      status: mappedStatus,
      plan,
      tier,
      currentPeriodEnd: periodEnd,
      cancelAtPeriodEnd: cancelScheduled,
      ...toFirstColumns(attribution.first),
      ...toLastColumns(attribution.last),
    })
    .onConflictDoUpdate({
      target: subscriptions.stripeSubscriptionId,
      set: {
        status: mappedStatus,
        plan,
        tier,
        currentPeriodEnd: periodEnd,
        cancelAtPeriodEnd: cancelScheduled,
        updatedAt: new Date(),
        // Attribution is intentionally NOT updated on conflict — the
        // row was first written at checkout-creation time with the cookies
        // present then. Later subscription updates (renewals, status
        // changes) might land months later with no cookies; we don't
        // want a renewal to erase the original conversion attribution.
      },
    });

  // Meta Conversions API: fire Purchase on the transition INTO an
  // access-granting status. The predicate is derived from the SAME
  // ACCESS_GRANTING_STATUSES set as priorWasAccessGranting (above) — so a sub
  // whose first mirrored status is past_due (e.g. an initial payment that
  // failed then recovered, or a delayed/SCA settlement) still fires exactly
  // once, instead of being dropped because the later active edge sees an
  // already-access-granting prior row.
  //
  // Fired BEFORE markUserTrialsConverted: that step can throw (transient DB
  // error), and on Stripe's retry the prior-status read would then observe the
  // already-committed access-granting row and permanently suppress the
  // Purchase. Firing first — with only pure code between the upsert commit and
  // here — closes that window; event_id=sub.id de-dupes at Meta if a retry
  // ever re-fires. (With the /welcome inline mirror there is additionally a
  // milliseconds-wide two-writer race where BOTH writers see no prior row:
  // Meta still dedupes on event_id; the PostHog event below can in theory
  // double-fire in that window — accepted, posthog-node's captureImmediate
  // has no dedup key.)
  //
  // Gated on the capi_consent sentinel startCheckout writes only with marketing
  // consent. Best-effort: sendCapiEvents never throws and the block is
  // try/caught, so a Meta failure can't roll back the idempotency claim.
  //
  // One row CAN leave the access-granting set and come back: `unpaid` (no
  // access) → the customer pays the open invoice → `active`. That is a
  // recovery, not a purchase, and must not report a second conversion. Every
  // other way back from a non-granting row starts inside the first billing
  // period — `incomplete` resolves within 23 hours of creation; `canceled` and
  // `incomplete_expired` are terminal at Stripe — whereas a subscription can
  // only reach `unpaid` after a later period's renewal failed (no trials are
  // sold, so period 1 is paid at creation or the sub expires). So a row we
  // have mirrored before, entering access in a period that began after the
  // subscription started, is a re-entry.
  const periodStart = item?.current_period_start;
  const reentersAccess =
    priorRow !== undefined &&
    typeof periodStart === "number" &&
    periodStart > sub.start_date;
  const becameAccessGranting =
    !priorWasAccessGranting &&
    !reentersAccess &&
    (ACCESS_GRANTING_STATUSES as readonly string[]).includes(mappedStatus);
  if (becameAccessGranting) {
    // The conversion is reported at what the subscription actually charges:
    // since #207 there is no intro fee and no trial, so the first invoice IS
    // the chosen tier's real charge and the item's unit_amount is the honest
    // number. `becameAccessGranting` fires once per subscription, so neither
    // a renewal nor a tier switch in the portal (the row is already
    // access-granting) reports a second Purchase.
    const amount =
      typeof item?.price.unit_amount === "number"
        ? item.price.unit_amount / 100
        : undefined;
    const currency = item?.price.currency?.toUpperCase();

    // Meta CAPI Purchase — gated on the Meta capi_consent sentinel.
    if (metadataHasCapiConsent(sub.metadata)) {
      try {
        const identity = fromCapiMetadata(sub.metadata);
        const result = await sendCapiEvents([
          {
            eventName: "Purchase",
            eventId: sub.id,
            actionSource: "website",
            eventSourceUrl:
              process.env.NEXT_PUBLIC_APP_URL ?? "https://matio.tv",
            user: {
              email: user.email,
              externalId: user.id,
              fbp: identity.fbp,
              fbc: identity.fbc,
              clientIpAddress: identity.ip,
              clientUserAgent: identity.ua,
            },
            customData: {
              ...(amount !== undefined ? { value: amount } : {}),
              ...(currency ? { currency } : {}),
              content_type: "product",
              content_ids: ["matio-membership"],
            },
          },
        ]);
        if (!result.ok && !result.skipped) {
          console.warn("Meta CAPI Purchase failed", {
            subId: sub.id,
            error: result.error,
          });
        }
      } catch (err) {
        // Class and codes only: what the CAPI client throws can carry the
        // request it was sending (hashed identity, the event's URL).
        console.warn("Meta CAPI Purchase threw", {
          subId: sub.id,
          error: describeError(err),
        });
      }
    }

    // PostHog bottom-of-funnel conversion. Gated on its OWN ph_consent sentinel
    // (NOT capi_consent) so a CAPI-identity capture failure — which would drop
    // capi_consent — can't also blind the first-party funnel. Same transition
    // guard so it still fires exactly once. distinctId = Clerk user id, which
    // the browser already identify()'d — so this server event stitches onto the
    // same person. The deterministic uuid (derived from sub.id) lets PostHog
    // de-dupe the milliseconds-wide guest-checkout double-fire (welcome page
    // and webhook both seeing no prior row). Best-effort: never throws, can't
    // roll back the webhook idempotency claim.
    if (metadataHasPosthogConsent(sub.metadata)) {
      try {
        const result = await captureServerEvent({
          distinctId: user.id,
          event: "subscribe_succeeded",
          uuid: deterministicUuid(`subscribe_succeeded:${sub.id}`),
          properties: {
            ...(amount !== undefined ? { value: amount } : {}),
            ...(currency ? { currency } : {}),
            plan,
            subscription_tier: tier,
            // First-touch UTM (mirrored from Stripe metadata) so bottom-of-funnel
            // conversion is sliceable by campaign without person props.
            ...(attribution.first.source
              ? { utm_source: attribution.first.source }
              : {}),
            ...(attribution.first.medium
              ? { utm_medium: attribution.first.medium }
              : {}),
            ...(attribution.first.campaign
              ? { utm_campaign: attribution.first.campaign }
              : {}),
          },
        });
        if (!result.ok && !result.skipped) {
          console.warn("PostHog subscribe_succeeded failed", {
            subId: sub.id,
            error: result.error,
          });
        }
      } catch (err) {
        console.warn("PostHog subscribe_succeeded threw", {
          subId: sub.id,
          error: describeError(err),
        });
      }
    }
  }

  // Once the user has an active (or trialing) subscription, flip every trial
  // session they own to converted = true so the playback path stops gating.
  if (mappedStatus === "active" || mappedStatus === "trialing") {
    await markUserTrialsConverted(user.id);
  }

  // Minimisation (#165): the _fbp/_fbc/raw-IP/UA snapshot in the metadata
  // exists for exactly one moment — the Purchase above — and must not outlive
  // it at Stripe. Erased once that moment is behind us: this mirror fired it
  // (becameAccessGranting), an earlier one did (the row was already
  // access-granting), or it can never come (terminal at Stripe). A sub still on
  // its way there (`incomplete`, SCA pending) keeps its keys — erasing early
  // would cost the real Purchase its match signals. Runs LAST so the money
  // path is fully written before the best-effort vendor call.
  const purchaseMomentPassed =
    priorWasAccessGranting ||
    grantsAccess ||
    sub.status === "canceled" ||
    sub.status === "incomplete_expired";
  if (purchaseMomentPassed) {
    await scrubCapiIdentity(sub);
  }
}

// Asks Stripe whether the subscription behind ANOTHER access-granting row of
// the same user is still live (#515 №108). Not live — Stripe stopped it, or no
// longer knows it (`resource_missing`) — closes that row with one UPDATE so
// the caller's upsert fits the partial unique index, and answers false. Any
// other failure to ask throws: guessing either way is wrong (closing a live
// row hands out a second subscription; keeping a dead one refuses a buyer), so
// the event goes back to Stripe for a retry. No recursion into
// mirrorSubscription: the old subscription may sit on another customer or an
// unrecognised price, and the only fact needed here is whether it is live.
async function otherSubscriptionStillLive(
  userId: string,
  other: { id: string; stripeSubscriptionId: string },
): Promise<boolean> {
  let stripeSub: Stripe.Subscription | null = null;
  try {
    stripeSub = await getStripe().subscriptions.retrieve(
      other.stripeSubscriptionId,
    );
  } catch (err) {
    if (describeError(err).code !== "resource_missing") throw err;
  }
  if (stripeSub && liveAtStripe(stripeSub.status)) return true;

  const periodEnd = stripeSub
    ? membershipItem(stripeSub, tierPriceIds(process.env))?.current_period_end
    : undefined;
  await db
    .update(subscriptions)
    .set({
      status: "canceled",
      currentPeriodEnd: periodEnd ? new Date(periodEnd * 1000) : new Date(0),
      updatedAt: new Date(),
    })
    .where(eq(subscriptions.id, other.id));
  console.warn("Stripe webhook: stale access-granting row closed — not live at Stripe", {
    userId,
    rowId: other.id,
    stripeSubscriptionId: other.stripeSubscriptionId,
    stripeStatus: stripeSub?.status ?? "missing",
  });
  return false;
}

// Best-effort and self-healing, like CAPI itself: a Stripe failure is logged
// by id and swallowed (it must never roll back the webhook's idempotency
// claim), and the next event for the same subscription — whose payload still
// carries the keys — simply tries again. Idempotent by construction: Stripe
// deletes a metadata key set to "", and deleting an absent key is a no-op. The
// predicate is "keys present", not "consent present", so a genuine renewal
// months later costs no Stripe call. Ids only in the log — the metadata IS the
// data being erased. Cost: the update itself raises one extra
// customer.subscription.updated per purchase — that echo reaches this mirror
// with the keys already gone, so the predicate stops it before any Stripe call
// (no loop, one redundant upsert).
async function scrubCapiIdentity(sub: Stripe.Subscription): Promise<void> {
  if (!metadataHasCapiIdentity(sub.metadata)) return;
  try {
    await getStripe().subscriptions.update(sub.id, {
      metadata: { ...CAPI_IDENTITY_SCRUB },
    });
  } catch (err) {
    console.warn("CAPI identity scrub failed", {
      subId: sub.id,
      error: err instanceof Error ? err.name : "unknown",
    });
  }
}
