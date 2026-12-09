import * as Sentry from "@sentry/nextjs";
import { and, count, eq, gt, inArray, lt, or } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import Stripe from "stripe";
import type * as schema from "@/db/schema";
import {
  erasedCustomers,
  ideaSubmissions,
  jobApplications,
  marketingLinks,
  showReminders,
  subscriptions,
  trialSessions,
  users,
  visitors,
  watchDays,
  watchProgress,
} from "@/db/schema";
import { withRedactedFailure } from "@/lib/db-errors";
import { describeError } from "@/lib/observability";
import {
  erasePosthogPerson,
  lookupPosthogPersons,
  type PosthogEraseResult,
  type PosthogLookupResult,
} from "@/lib/posthog-erase";
import type { PosthogQueryConfig } from "@/lib/posthog-hogql";
import { ACCESS_GRANTING_STATUSES } from "@/lib/subscription-status";
import { isSubjectId } from "@/lib/user-export";

// Art. 17 GDPR for our database and the processors we can reach — the ONE
// erasure mechanism, run by three callers with the same code: the Clerk
// `user.deleted` webhook (app/api/webhooks/clerk/route.ts), the app's
// «Delete account» (app/api/v1/account/delete/route.ts, #309 — it runs this
// FIRST and deletes the Clerk account only after it) and
// `pnpm erase-user <id> --apply` (scripts/erase-user.ts) for the day the
// webhook did not arrive or a restore from backup resurrected what it had
// erased (docs/runbooks/db-restore.md §7). A fourth caller runs it late:
// the users mirror (lib/user-mirror.ts, #380), when a new account's address
// is held by the row of an account Clerk no longer knows (404) — the
// erasure user.deleted would have run, minus what is found BY THE ADDRESS,
// which by then is the new account's (EraseUserOptions). Clerk is the
// source of truth for the account: deleting it there (UserProfile → "Delete
// account", the dashboard, or our own hand-run erasure request) is the
// trigger; the script repeats the effect, it does not replace the trigger.
//
// Order, since #161/#179 (step 4 since #297, 4b since #376) and pinned by
// the tests:
//   1. a live Stripe subscription is set to cancel at period end — and so
//      is one the mirror stored as `canceled` that Stripe still holds open
//      (`unpaid`), found by asking Stripe (best-effort — the erasure never
//      waits for Stripe);
//   2. EVERY Stripe customer the account can be reached through is
//      tombstoned in erased_customers BEFORE the users row goes — the id
//      the row holds plus every customer Stripe itself finds for the
//      address (the Stripe customer search, best-effort, #223) — so a customer's
//      later webhooks cannot re-create the account through
//      claimGuestCheckout (a failure of the INSERT throws — the tombstone
//      is what makes the erasure stick);
//   3. DELETE show_reminders by the account's address and by user_id
//      (a PII table keyed on the address rather than the account);
//   4. DELETE idea_submissions by the account's address alone (#297) — the
//      story ideas sent through /ideas carry no user_id and no FK on
//      `users` at all, on purpose (an idea needs no account), so the FK map
//      route.test.ts pins cannot take them: only this explicit step does,
//      and it has to run while the address is still readable;
//   4b. DELETE job_applications by the account's address alone (#376) — the
//      /careers applications, keyed like the ideas (no user_id, no FK) and
//      erased for the same reason, right after them;
//   5. DELETE users — the FK actions declared in db/schema/* take the rest
//      (route.test.ts pins the map): CASCADE — subscriptions,
//      watch_progress, watch_days; SET NULL — trial_sessions, visitors
//      (visit history stays, de-identified), marketing_links.created_by;
//   6. the PostHog person behind the Clerk id, with its events
//      (best-effort, #180) — after the local rows, keyed by the id alone,
//      and ALSO when the local row was already gone: a redelivery or a
//      script re-run is how a processor step that failed gets retried.
// Idempotent: a re-run for an erased account writes nothing locally.
//
// Universal on purpose (no `server-only`, no env read, no module singleton):
// the database client, the Stripe client and the PostHog credentials are
// handed in, because a tsx script cannot load a `server-only` module
// (docs/gotchas.md) and the webhook must run the SAME code the script does.
// The Stripe Customer itself is NOT deleted here — whether to
// `customers.del` (invoices are Stripe's own tax records either way) is the
// owner's call, tracked in docs/registry.md.

export type EraseDb = Pick<
  PostgresJsDatabase<typeof schema>,
  "select" | "insert" | "delete"
>;

export type EraseStripeLike = {
  subscriptions: {
    retrieve: (
      id: string,
      params: Record<string, never>,
      options: { timeout: number; maxNetworkRetries: number },
    ) => Promise<{ status: string; schedule?: string | { id: string } | null }>;
    update: (
      id: string,
      params: { cancel_at_period_end: true },
      options: { timeout: number; maxNetworkRetries: number },
    ) => Promise<unknown>;
  };
  /** A pending plan change (#537) is a schedule; it is released only on a refused cancel. */
  subscriptionSchedules: {
    release: (
      id: string,
      params: Record<string, never>,
      options: { timeout: number; maxNetworkRetries: number },
    ) => Promise<unknown>;
  };
  customers: {
    search: (
      params: { query: string; limit: number },
      options: { timeout: number; maxNetworkRetries: number },
    ) => Promise<{
      data: { id: string; email?: string | null }[];
      has_more: boolean;
    }>;
  };
};

export type EraseUserDeps = {
  db: EraseDb;
  /**
   * Lazy on purpose: the client is built only when there is something to
   * ask Stripe — a live subscription to cancel, or an address to find the
   * customers for. Both callers' getters throw only for a missing key
   * (lib/stripe.ts:getStripe, scripts/erase-user.ts), and the two steps
   * read that throw differently: the cancellation, which HAS a subscription
   * to cancel, reports it exactly like a Stripe outage — the loud "cancel it
   * at Stripe by hand" line by id; the customer search reports
   * `skipped_unconfigured` and tombstones the id the users row holds.
   */
  getStripe: () => EraseStripeLike;
  /** null → PostHog is skipped with `skipped_unconfigured`, no request made. */
  posthog: PosthogQueryConfig | null;
};

export type EraseUserOptions = {
  /**
   * LATE erasure (#380, lib/user-mirror.ts): the account is already gone at
   * Clerk, and its address has since passed to ANOTHER, newer account — the
   * one whose sign-up found this row still holding it — created at this
   * moment. Almost certainly the same person, back with a new account; so
   * what the erasure finds BY ADDRESS is no longer only the old account's:
   *   · the Stripe customer search by address is skipped
   *     (`skipped_address_reassigned`): it would also find — and tombstone
   *     forever — a customer the NEW account's own checkout created (a guest
   *     checkout mints its customer before the account exists), i.e. "paid,
   *     no account". The customer id the row itself names is still
   *     tombstoned, and a live subscription still set to cancel;
   *   · reminders, story ideas and job applications matched by the address
   *     are only those created BEFORE this moment — later ones were written while the
   *     address belonged to the new account. Reminder rows linked to the old
   *     account by user_id go regardless.
   * Every other step is unchanged. The webhook `user.deleted`, the script and
   * the app's «Delete account» never pass it: they erase at deletion time,
   * when the address is still the account's own.
   */
  addressReassignedAt?: Date;
};

export type EraseUserResult =
  | {
      /** Already erased or never mirrored — nothing written locally. */
      status: "not_found";
      posthog: PosthogEraseResult;
    }
  | {
      status: "erased";
      reminderRows: number;
      /** Story ideas (/ideas) sent from the account's address — a count, nothing else. */
      ideaSubmissionRows: number;
      /** Job applications (/careers) sent from the account's address — a count, nothing else. */
      jobApplicationRows: number;
      stripeCustomer: boolean;
      liveSubscription: boolean;
      cancelRequested: boolean;
      /** What the Stripe customer search by the account's address did (#223). */
      stripeSearch: StripeSearchStatus;
      /** Every id written to erased_customers: the users row's, then the found ones. */
      stripeCustomersTombstoned: string[];
      posthog: PosthogEraseResult;
    };

// Per-request ceiling for the cancel-at-period-end call. Stripe answers in
// well under a second; the ceiling exists so a Stripe stall cannot consume
// the whole function budget before the local DELETEs run.
export const STRIPE_CANCEL_TIMEOUT_MS = 5_000;
// The SDK retries connection failures, timeouts and 5xx; the count is stated
// here so the worst case is a decision, not a surprise: 3 attempts × 5s plus
// backoff ≈ 17s, well inside the function budget. Retries are safe (stripe-node
// keys every POST with an idempotency key) and worth having: Svix's own
// redelivery cannot repeat THIS call — by then the local rows are gone and the
// handler finds no user — so after the last attempt the loud error log below
// is the only recovery path.
export const STRIPE_CANCEL_RETRIES = 2;

// ── The customers behind the address (#223) ─────────────────────────────
// The users row knows ONE Stripe customer id. A guest checkout followed by
// a signed-in purchase leaves an older customer behind: Stripe created it
// from the address typed on the checkout form, the signed-in purchase
// overwrote users.stripe_customer_id with a new one, and nothing local
// remembers the first (subscriptions carries no customer id). Its later
// webhook — a guest sub's `guest = "1"` metadata never expires — would pass
// isErasedCustomer and re-create the account through claimGuestCheckout.
// Only Stripe still knows that id, so the erasure asks Stripe by the
// address: the Search API (`GET /v1/customers/search`), one page, the same
// request ceiling as the cancellation, no retries, never throws — the
// erasure never waits for Stripe. Search is eventually consistent (Stripe:
// under a minute after a write), which for an erasure is noise — a
// customer minted in the last minute before the account was deleted has
// no subscription to fire a webhook from yet. The address goes as stored
// (Stripe matches case-insensitively). One page IS the whole answer: an
// address with more than STRIPE_SEARCH_LIMIT customers does not happen
// (one guest checkout mints one customer), so `has_more` is a warning by
// id, not a second request.
//
// Two guards, because a tombstone is forever and a wrong one costs a
// stranger their account (isErasedCustomer → the mirror warns-and-returns,
// /welcome sends the buyer home: "paid, no account"):
//   · `:` on a STRING field is not equality at Stripe — the docs' own
//     example: `name:"one two three"` matches "one two three four"
//     (docs.stripe.com/search#search-query-language), so `email:'a@b.com'`
//     can return a@b.com.mx. Every customer the page returns is therefore
//     compared to the address itself, lowercased on both sides; one with
//     another address, or none, is skipped and only COUNTED by id.
//   · The search runs only for an account with a Stripe footprint — a
//     customer id on the row, or any subscriptions row. A free/gate-era
//     account that never checked out has never given Stripe its address,
//     and the erasure must not be the first time it does: the search goes
//     only where the address already is (`skipped_no_stripe_footprint`).
export const STRIPE_SEARCH_LIMIT = 100;

export type StripeSearchStatus =
  | "ok"
  | "skipped_no_stripe_footprint"
  | "skipped_unconfigured"
  /** A late erasure: the address belongs to a newer account (EraseUserOptions). */
  | "skipped_address_reassigned"
  | "failed";

export type StripeCustomerSearch = {
  status: StripeSearchStatus;
  /** Customer ids Stripe holds for EXACTLY this address — ids only, never the address. */
  customerIds: string[];
  /** A second page exists: only the first STRIPE_SEARCH_LIMIT ids are here. */
  hasMore: boolean;
  /** Customers the page returned that are NOT the address (a superstring, or none) — a count, nothing else. */
  skipped: number;
  /** For a failed search: class and code only — Stripe quotes the query, i.e. the address. */
  error?: ReturnType<typeof describeError>;
};

/**
 * A value for the Stripe Search Query Language, to sit between single
 * quotes: the backslash first, then the quote — `\` → `\\`, `'` → `\'`.
 */
export function escapeStripeSearchValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

/** The one place the address is turned into a Stripe query. */
export function stripeCustomerSearchQuery(email: string): string {
  return `email:'${escapeStripeSearchValue(email)}'`;
}

async function searchStripeCustomers(
  userId: string,
  email: string,
  getStripe: () => EraseStripeLike,
): Promise<StripeCustomerSearch> {
  let stripe: EraseStripeLike;
  try {
    stripe = getStripe();
  } catch {
    return skippedSearch("skipped_unconfigured");
  }
  try {
    const page = await stripe.customers.search(
      { query: stripeCustomerSearchQuery(email), limit: STRIPE_SEARCH_LIMIT },
      { timeout: STRIPE_CANCEL_TIMEOUT_MS, maxNetworkRetries: 0 },
    );
    if (page.has_more) {
      console.warn(
        `erase user: more than ${STRIPE_SEARCH_LIMIT} Stripe customers carry the address — only the first page is tombstoned`,
        { userId },
      );
    }
    // The exact-address check (see the module comment): a superstring
    // match or an address-less customer is somebody else's record.
    const wanted = email.toLowerCase();
    const matches = page.data.filter(
      (customer) => customer.email?.toLowerCase() === wanted,
    );
    return {
      status: "ok",
      customerIds: matches.map((customer) => customer.id),
      hasMore: page.has_more,
      skipped: page.data.length - matches.length,
    };
  } catch (err) {
    // Never the message: Stripe echoes the query, and the query is the
    // address. Name, code and HTTP status tell an outage from a bad key.
    return { ...skippedSearch("failed"), error: describeError(err) };
  }
}

function skippedSearch(
  status: Exclude<StripeSearchStatus, "ok">,
): StripeCustomerSearch {
  return { status, customerIds: [], hasMore: false, skipped: 0 };
}

/** Any subscriptions row at all — live or long cancelled — for the account. */
async function hasAnySubscription(db: EraseDb, userId: string) {
  const [row] = await db
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(eq(subscriptions.userId, userId))
    .limit(1);
  return row !== undefined;
}

// The erasure's reporting for a failed search: the address is about to leave
// `users` and Clerk's payload never had it, so this step CANNOT be repeated
// by the script — a human finds the address in the Stripe Dashboard
// (runbook §4). Shouted by id to the log AND to Sentry, like the PostHog
// step. `skipped_unconfigured` and `ok` ride the info line only.
async function searchStripeCustomersAndReport(
  userId: string,
  email: string,
  getStripe: () => EraseStripeLike,
): Promise<StripeCustomerSearch> {
  const result = await searchStripeCustomers(userId, email, getStripe);
  if (result.status === "failed") {
    console.error(
      "erase user: Stripe customer search FAILED — find the address in the Stripe Dashboard and tombstone every customer by hand (docs/runbooks/gdpr-requests.md §4)",
      { userId, error: result.error },
    );
    Sentry.captureMessage(
      "erase user: Stripe customers NOT searched — tombstone by hand",
      { level: "error", tags: { userId, stripeSearch: "failed" } },
    );
  }
  return result;
}

/** The one predicate for "a subscription Stripe is still billing". */
function liveSubscriptionWhere(userId: string) {
  return and(
    eq(subscriptions.userId, userId),
    inArray(subscriptions.status, [...ACCESS_GRANTING_STATUSES]),
    gt(subscriptions.currentPeriodEnd, new Date()),
  );
}

/**
 * Rows stored as `canceled` whose period has not ended. The local status
 * cannot tell "cancelled at Stripe" from "Stripe holds it `unpaid`": the
 * mirror writes `canceled` for both (lib/subscription-mirror.ts STATUS_MAP),
 * because an unpaid subscription grants no access. But an unpaid
 * subscription is still open at Stripe — paying its open invoice brings it
 * back to `active`, and from then on it renews. Only Stripe can say which
 * of the two a row is, so the erasure asks it for these rows (and only
 * these: an open subscription's period is kept current at Stripe, so a
 * period that has ended is a subscription that did end).
 */
function stoppedButNotEndedWhere(userId: string) {
  return and(
    eq(subscriptions.userId, userId),
    eq(subscriptions.status, "canceled"),
    gt(subscriptions.currentPeriodEnd, new Date()),
  );
}

// How many such rows one erasure checks at Stripe. One account holds one
// subscription at a time; a handful is every case there is, and the bound
// keeps the calls inside the function budget the DELETEs still need.
export const STOPPED_SUBSCRIPTION_CHECKS = 3;

// Stripe statuses under which a subscription can still charge the customer
// (now, or after its open invoice is paid). Everything else — `canceled`,
// `incomplete_expired`, `incomplete` — has nothing left to stop.
const OPEN_AT_STRIPE = new Set(["active", "trialing", "past_due", "unpaid", "paused"]);

/**
 * The subscriptions among `stoppedButNotEndedWhere`'s rows that Stripe still
 * holds open. A failed retrieve is not guessed at: it is reported by id (the
 * log AND Sentry, like the cancellation itself) and counted, so the result
 * says a step was left for a human.
 */
async function openStoppedSubscriptions(
  userId: string,
  db: EraseDb,
  getStripe: () => EraseStripeLike,
): Promise<{ open: string[]; uncheckedIds: string[] }> {
  const rows = await db
    .select({ stoppedSubscriptionId: subscriptions.stripeSubscriptionId })
    .from(subscriptions)
    .where(stoppedButNotEndedWhere(userId))
    .limit(STOPPED_SUBSCRIPTION_CHECKS);
  const open: string[] = [];
  const uncheckedIds: string[] = [];
  for (const { stoppedSubscriptionId } of rows) {
    try {
      const sub = await getStripe().subscriptions.retrieve(
        stoppedSubscriptionId,
        {},
        {
          timeout: STRIPE_CANCEL_TIMEOUT_MS,
          maxNetworkRetries: STRIPE_CANCEL_RETRIES,
        },
      );
      if (OPEN_AT_STRIPE.has(sub.status)) open.push(stoppedSubscriptionId);
    } catch (err) {
      uncheckedIds.push(stoppedSubscriptionId);
      console.error(
        "erase user: could NOT check a subscription stored as canceled at Stripe — check it and cancel it at Stripe by hand",
        { userId, stripeSubscriptionId: stoppedSubscriptionId, error: describeError(err) },
      );
      Sentry.captureMessage(
        "erase user: subscription stored as canceled NOT checked at Stripe — check by hand",
        {
          level: "error",
          tags: { userId, stripeSubscriptionId: stoppedSubscriptionId },
        },
      );
    }
  }
  return { open, uncheckedIds };
}

/**
 * A cancellation Stripe refused, retried once without the subscription's
 * schedule (#537). A plan change the customer scheduled in the portal (a
 * downgrade at period end) is a subscription schedule; releasing it drops
 * the pending change and leaves the subscription as it is — which is then
 * set to cancel at period end like any other. Without a schedule the refusal
 * was something else and the caller reports it as before. Both extra calls
 * are single attempts: they run only after a refusal, which Stripe answers
 * fast, and the function budget still has the DELETEs to run. A release
 * Stripe refuses (the schedule was released or completed in the meantime) is
 * not judged here: the retried update is the arbiter, and it fails loudly if
 * the schedule still holds the subscription.
 */
async function releaseScheduleAndCancel(
  getStripe: () => EraseStripeLike,
  stripeSubscriptionId: string,
  ids: { userId: string; stripeCustomerId: string | null; stripeSubscriptionId: string },
): Promise<boolean> {
  const once = { timeout: STRIPE_CANCEL_TIMEOUT_MS, maxNetworkRetries: 0 };
  let scheduleId: string | null = null;
  // Which step failed decides the line: once the release went through, the
  // schedule is gone at Stripe and only the cancellation is missing.
  let released = false;
  try {
    const stripe = getStripe();
    const sub = await stripe.subscriptions.retrieve(stripeSubscriptionId, {}, once);
    scheduleId =
      typeof sub.schedule === "string" ? sub.schedule : (sub.schedule?.id ?? null);
    if (!scheduleId) return false;
    try {
      await stripe.subscriptionSchedules.release(scheduleId, {}, once);
    } catch (err) {
      if (!(err instanceof Stripe.errors.StripeInvalidRequestError)) throw err;
    }
    released = true;
    await stripe.subscriptions.update(
      stripeSubscriptionId,
      { cancel_at_period_end: true },
      { timeout: STRIPE_CANCEL_TIMEOUT_MS, maxNetworkRetries: STRIPE_CANCEL_RETRIES },
    );
    return true;
  } catch (err) {
    if (scheduleId) {
      console.error(
        released
          ? "erase user: subscription schedule released, cancellation still failed"
          : "erase user: could not release the subscription schedule",
        { ...ids, scheduleId, error: describeError(err) },
      );
    }
    return false;
  }
}

/**
 * Reminder rows the account owns: by its (lowercased) address OR by user_id.
 * `before` (a late erasure, EraseUserOptions) bounds the address arm only.
 */
function reminderRowsWhere(userId: string, email: string, before?: Date) {
  const byAddress = eq(showReminders.email, email.toLowerCase());
  return or(
    before ? and(byAddress, lt(showReminders.createdAt, before)) : byAddress,
    eq(showReminders.userId, userId),
  );
}

/**
 * Story ideas the account's address sent (#297): by the address ALONE —
 * the table has no user_id. Idea addresses are stored lowercased
 * (app/(public)/ideas/actions.ts), `users.email` is mirrored from Clerk as
 * typed, so the account's side is lowercased here.
 */
function ideaSubmissionRowsWhere(email: string, before?: Date) {
  const byAddress = eq(ideaSubmissions.email, email.toLowerCase());
  return before ? and(byAddress, lt(ideaSubmissions.createdAt, before)) : byAddress;
}

/**
 * Job applications the account's address sent (#376): by the address ALONE,
 * like the ideas — the table has no user_id and stores the address
 * lowercased (app/(public)/careers/actions.ts).
 */
function jobApplicationRowsWhere(email: string, before?: Date) {
  const byAddress = eq(jobApplications.email, email.toLowerCase());
  return before ? and(byAddress, lt(jobApplications.createdAt, before)) : byAddress;
}

export async function eraseUser(
  userId: string,
  deps: EraseUserDeps,
  options: EraseUserOptions = {},
): Promise<EraseUserResult> {
  const { db } = deps;
  const reassignedAt = options.addressReassignedAt;

  const [user] = await db
    .select({ email: users.email, stripeCustomerId: users.stripeCustomerId })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!user) {
    // Already erased (Clerk redelivers on timeouts; the script is re-run
    // after a restore) or never mirrored — the local end state holds. The
    // processor step still runs: it needs only the id, and this is the
    // retry path for a PostHog failure on the first pass.
    return {
      status: "not_found",
      posthog: await erasePosthogAndReport(userId, deps.posthog),
    };
  }

  // Money guard. A live Stripe subscription outlives the account — Stripe
  // keeps billing a customer who can no longer sign in. The subscription is
  // set to cancel at the end of the paid period (the viewer keeps what they
  // paid for; nothing is charged after). `cancel_at_period_end: true` is
  // idempotent at Stripe — a Clerk redelivery that reaches this point again
  // re-sets the same flag. Best-effort: a Stripe failure must not stop the
  // erasure (the account is the thing the user asked to be rid of), but it
  // must not be silent either — the ids (never the address) go to the log
  // AND to Sentry, because Vercel logs live a day and Sentry drops console
  // breadcrumbs wholesale. A short request timeout keeps a slow Stripe from
  // eating the function budget the DELETEs below still need.
  const [liveSub] = await db
    .select({ stripeSubscriptionId: subscriptions.stripeSubscriptionId })
    .from(subscriptions)
    .where(liveSubscriptionWhere(userId))
    .limit(1);
  // Without a live row, a row stored as `canceled` may still be open at
  // Stripe (`unpaid` — see stoppedButNotEndedWhere); Stripe is asked, and
  // an open one gets the same cancel-at-period-end as a live one: paying its
  // open invoice then ends at the period's end instead of restarting renewals.
  const stopped = liveSub
    ? { open: [], uncheckedIds: [] }
    : await openStoppedSubscriptions(userId, db, deps.getStripe);
  const toCancel = liveSub ? [liveSub.stripeSubscriptionId] : stopped.open;
  let cancelled = 0;
  for (const stripeSubscriptionId of toCancel) {
    const ids = {
      userId,
      stripeCustomerId: user.stripeCustomerId,
      stripeSubscriptionId,
    };
    let requested = false;
    try {
      await deps.getStripe().subscriptions.update(
        stripeSubscriptionId,
        { cancel_at_period_end: true },
        {
          timeout: STRIPE_CANCEL_TIMEOUT_MS,
          maxNetworkRetries: STRIPE_CANCEL_RETRIES,
        },
      );
      requested = true;
    } catch (err) {
      // A refusal may be a pending plan change (#537): Stripe keeps a
      // scheduled downgrade as a subscription schedule, which then owns the
      // subscription. Only a refusal is looked into — never the happy path.
      if (err instanceof Stripe.errors.StripeInvalidRequestError) {
        requested = await releaseScheduleAndCancel(
          deps.getStripe,
          stripeSubscriptionId,
          ids,
        );
      }
      // Stripe's error text is not echoed: it quotes request parameters,
      // and the log-audit only allows ids and statuses through. Name, code
      // and HTTP status are enough to tell "no such subscription" from
      // "Stripe is down".
      if (!requested) {
        console.error(
          "erase user: could NOT schedule the live Stripe subscription's cancellation — cancel it at Stripe by hand",
          { ...ids, error: describeError(err) },
        );
      }
    }
    if (requested) {
      cancelled += 1;
      console.info(
        "erase user: live Stripe subscription set to cancel at period end",
        ids,
      );
    }
    Sentry.captureMessage(
      requested
        ? "erase user: live Stripe subscription set to cancel at period end"
        : "erase user: live Stripe subscription NOT cancelled — cancel by hand",
      {
        level: requested ? "info" : "error",
        tags: {
          userId,
          stripeSubscriptionId,
          cancelRequested: String(requested),
        },
      },
    );
  }
  // What the result reports as "the live subscription": one found locally,
  // one Stripe holds open behind a `canceled` row, or one that could not be
  // checked — the last two are why a dry run's "no" was not the whole answer.
  const liveSubscription = toCancel.length > 0 || stopped.uncheckedIds.length > 0;
  const cancelRequested =
    liveSubscription && cancelled === toCancel.length && stopped.uncheckedIds.length === 0;

  // Tombstone EVERY Stripe customer BEFORE the users row goes: from here on
  // a customer's webhooks (the cancel-at-period-end update just requested,
  // a renewal, the final subscription.deleted) find no local user, and a
  // guest sub's `guest = "1"` metadata would otherwise send them into
  // claimGuestCheckout to re-create the account. The row's id plus what
  // Stripe finds for the address (see searchStripeCustomers) — this is the
  // last moment the address is readable, so the search runs here, and a
  // failed one changes nothing about the order: the erasure goes on with
  // the id the row holds, because the address must leave `users` either
  // way. One write-if-absent INSERT for all of them, so a redelivery is a
  // no-op; a failure here throws (500 → Clerk retries) — unlike the Stripe
  // calls, this row is what makes the erasure stick. The search goes only
  // where the address already is (the footprint rule in the module
  // comment): a customer id on the row, the live subscription found
  // above, or — one cheap read — any subscriptions row at all.
  // A late erasure never searches by the address (EraseUserOptions).
  const hasStripeFootprint =
    reassignedAt === undefined &&
    (user.stripeCustomerId !== null ||
      liveSub !== undefined ||
      (await hasAnySubscription(db, userId)));
  const search =
    reassignedAt !== undefined
      ? skippedSearch("skipped_address_reassigned")
      : hasStripeFootprint
        ? await searchStripeCustomersAndReport(userId, user.email, deps.getStripe)
        : skippedSearch("skipped_no_stripe_footprint");
  const stripeCustomersTombstoned = [
    ...new Set([
      ...(user.stripeCustomerId ? [user.stripeCustomerId] : []),
      ...search.customerIds,
    ]),
  ];
  if (stripeCustomersTombstoned.length > 0) {
    await db
      .insert(erasedCustomers)
      .values(
        stripeCustomersTombstoned.map((stripeCustomerId) => ({ stripeCustomerId })),
      )
      .onConflictDoNothing({ target: erasedCustomers.stripeCustomerId });
  }

  // No transaction around the four DELETEs — on purpose: the only partial
  // states a crash between them can leave are "reminders (ideas, applications)
  // gone, users row still here", i.e. too much erased, never a surviving
  // address; the 500 makes Clerk retry and the retry converges (those rows
  // already gone, users found and deleted). The order matters: reminders
  // first, or SET NULL would cut the user_id link before the explicit delete
  // can use it; ideas and applications before users, because the users row
  // is the only place the address is read from. All three bind the address, so a failure
  // leaves here without the driver's text (#350, withRedactedFailure) — every
  // caller (the two routes, the users mirror, the script) prints or reports
  // what escapes, and the address must not ride along.

  // "Delete my account" erases the reminder requests too: every row for the
  // account's address (the same reach as unsubscribeEmail — the address IS
  // the subscription) plus any row the account linked under another
  // address. This runs BEFORE the users DELETE, because the FK's SET NULL
  // would drop that link first. Reminder addresses are stored lowercased.
  const reminders = await withRedactedFailure(
    "erase user: delete show_reminders by address",
    () =>
      db
        .delete(showReminders)
        .where(reminderRowsWhere(userId, user.email, reassignedAt))
        .returning({ id: showReminders.id }),
  );

  // "Delete my account" erases the story ideas sent from the account's
  // address too (#297) — including an idea whose licence the fan granted;
  // v1 has no exception for it (registry). No FK does this: the table has
  // no user_id, so this explicit step is the whole mechanism.
  const ideas = await withRedactedFailure(
    "erase user: delete idea_submissions by address",
    () =>
      db
        .delete(ideaSubmissions)
        .where(ideaSubmissionRowsWhere(user.email, reassignedAt))
        .returning({ id: ideaSubmissions.id }),
  );

  // …and the job applications sent from it (#376), the same way: no FK, so
  // this explicit step is the whole mechanism.
  const applications = await withRedactedFailure(
    "erase user: delete job_applications by address",
    () =>
      db
        .delete(jobApplications)
        .where(jobApplicationRowsWhere(user.email, reassignedAt))
        .returning({ id: jobApplications.id }),
  );

  await db.delete(users).where(eq(users.id, userId));

  const posthog = await erasePosthogAndReport(userId, deps.posthog);

  console.info("erase user: local data erased", {
    userId,
    reminderRows: reminders.length,
    ideaSubmissionRows: ideas.length,
    jobApplicationRows: applications.length,
    stripeCustomer: user.stripeCustomerId !== null,
    liveSubscription,
    cancelRequested,
    stripeSearch: search.status,
    stripeCustomersTombstoned,
    stripeCustomersSkipped: search.skipped,
    posthog: posthog.status,
    posthogPersons: posthog.personIds.length,
  });
  return {
    status: "erased",
    reminderRows: reminders.length,
    ideaSubmissionRows: ideas.length,
    jobApplicationRows: applications.length,
    stripeCustomer: user.stripeCustomerId !== null,
    liveSubscription,
    cancelRequested,
    stripeSearch: search.status,
    stripeCustomersTombstoned,
    posthog,
  };
}

// The processor half, with its reporting: a person left standing at PostHog
// is a human's task (runbook §4 — the dashboard's "Delete person" button),
// so both outcomes that leave one are shouted by id to the log AND to
// Sentry, like the Stripe cancellation above. `skipped_forbidden` is the
// key lacking person:write; `failed` is an outage, a timeout or an
// unexpected answer. `deleted` / `not_found` / `skipped_unconfigured` ride
// the info line only.
async function erasePosthogAndReport(
  userId: string,
  cfg: PosthogQueryConfig | null,
): Promise<PosthogEraseResult> {
  const result = await erasePosthogPerson(cfg, userId);
  if (result.status === "skipped_forbidden" || result.status === "failed") {
    console.error(
      "erase user: PostHog person NOT erased — delete it by hand (docs/runbooks/gdpr-requests.md §4)",
      {
        userId,
        posthog: result.status,
        personIds: result.personIds,
        httpStatus: result.httpStatus,
        error: result.error,
      },
    );
    Sentry.captureMessage(
      "erase user: PostHog person NOT erased — delete by hand",
      {
        level: "error",
        tags: { userId, posthogStatus: result.status },
      },
    );
  }
  return result;
}

// ── Dry run (scripts/erase-user.ts) ─────────────────────────────────────
// What an --apply would touch, as COUNTS by the same predicates the erasure
// uses — every clause a Drizzle expression the tests render and read.
// Reads only; the script prints this and stops unless told otherwise.

export type ErasePreview = {
  /** false → nothing to erase locally (already erased or never mirrored). */
  found: boolean;
  /** Rows the erasure deletes (explicitly or through CASCADE). */
  deleted: {
    users: number;
    show_reminders: number;
    /** By the account's address only — 0 without a users row (no address to match). */
    idea_submissions: number;
    /** By the account's address only, like the ideas (#376). */
    job_applications: number;
    subscriptions: number;
    watch_progress: number;
    watch_days: number;
  };
  /** Rows that survive with user_id → NULL (SET NULL). */
  deidentified: {
    trial_sessions: number;
    visitors: number;
    marketing_links: number;
  };
  stripeCustomer: boolean;
  /** The customer id is already in erased_customers. */
  tombstoned: boolean;
  /** A subscription Stripe is still billing — --apply asks Stripe to cancel it. */
  liveSubscription: boolean;
  /**
   * Rows stored as `canceled` whose period has not ended — Stripe may still
   * hold one open (`unpaid`); without a live row, --apply asks Stripe and
   * cancels an open one at period end. The dry run counts them, it does not ask.
   */
  stoppedSubscriptions: number;
  /**
   * The Stripe customer search by the account's address, read-only — the
   * only way to see the tombstone's scope before --apply. null without a
   * users row: there is no address to search by.
   */
  stripeSearch: StripeCustomerSearch | null;
  posthog: PosthogLookupResult;
};

export async function previewErasure(
  userId: string,
  deps: {
    db: EraseDb;
    getStripe: () => EraseStripeLike;
    posthog: PosthogQueryConfig | null;
  },
): Promise<ErasePreview> {
  const { db } = deps;
  const total = async (
    where: ReturnType<typeof eq> | ReturnType<typeof or>,
    table:
      | typeof users
      | typeof showReminders
      | typeof ideaSubmissions
      | typeof jobApplications
      | typeof subscriptions
      | typeof watchProgress
      | typeof watchDays
      | typeof trialSessions
      | typeof visitors
      | typeof marketingLinks
      | typeof erasedCustomers,
  ) => {
    const [row] = await db.select({ n: count() }).from(table).where(where);
    return Number(row?.n ?? 0);
  };

  const [user] = await db
    .select({ email: users.email, stripeCustomerId: users.stripeCustomerId })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  const [reminders, ideas, applications, subs, progress, days, trials, visits, links, live, stopped] =
    await Promise.all([
      total(
        user
          ? reminderRowsWhere(userId, user.email)
          : eq(showReminders.userId, userId),
        showReminders,
      ),
      // By address only, like the erasure: without a users row there is no
      // address to match, and nothing else links an idea to the account —
      // such rows go by the runbook's by-address path (§2), not this script.
      user
        ? total(ideaSubmissionRowsWhere(user.email), ideaSubmissions)
        : Promise.resolve(0),
      // The job applications the same way (#376).
      user
        ? total(jobApplicationRowsWhere(user.email), jobApplications)
        : Promise.resolve(0),
      total(eq(subscriptions.userId, userId), subscriptions),
      total(eq(watchProgress.userId, userId), watchProgress),
      total(eq(watchDays.userId, userId), watchDays),
      total(eq(trialSessions.userId, userId), trialSessions),
      total(eq(visitors.userId, userId), visitors),
      total(eq(marketingLinks.createdBy, userId), marketingLinks),
      total(liveSubscriptionWhere(userId), subscriptions),
      total(stoppedButNotEndedWhere(userId), subscriptions),
    ]);
  const tombstoned = user?.stripeCustomerId
    ? (await total(
        eq(erasedCustomers.stripeCustomerId, user.stripeCustomerId),
        erasedCustomers,
      )) > 0
    : false;

  return {
    found: user !== undefined,
    deleted: {
      users: user ? 1 : 0,
      show_reminders: reminders,
      idea_submissions: ideas,
      job_applications: applications,
      subscriptions: subs,
      watch_progress: progress,
      watch_days: days,
    },
    deidentified: {
      trial_sessions: trials,
      visitors: visits,
      marketing_links: links,
    },
    stripeCustomer: Boolean(user?.stripeCustomerId),
    tombstoned,
    liveSubscription: live > 0,
    stoppedSubscriptions: stopped,
    // The same footprint rule as the erasure, from the counts above: a
    // customer id on the row, or any subscriptions row.
    stripeSearch: user
      ? user.stripeCustomerId || subs > 0
        ? await searchStripeCustomers(userId, user.email, deps.getStripe)
        : skippedSearch("skipped_no_stripe_footprint")
      : null,
    posthog: await lookupPosthogPersons(deps.posthog, userId),
  };
}

// ── The script's stdout ─────────────────────────────────────────────────
// Ids, counts and statuses — never a value. The log audit pins it.

/** `customers=<n> (ids …)` — the search's scope, ids only. */
function customersSummary(ids: string[]): string {
  return `customers=${ids.length}${ids.length > 0 ? ` (ids ${ids.join(", ")})` : ""}`;
}

function searchSummary(s: StripeCustomerSearch): string {
  if (s.status === "ok") {
    return `search=ok ${customersSummary(s.customerIds)}${s.skipped > 0 ? ` skipped=${s.skipped} (other or no address)` : ""}${s.hasMore ? ` has_more=yes (first ${STRIPE_SEARCH_LIMIT} only)` : ""}`;
  }
  return `search=${s.status}${s.error ? ` error=${s.error.name}` : ""}`;
}

export function summarizeErasePreview(
  userId: string,
  p: ErasePreview,
): string {
  const counts = (o: Record<string, number>) =>
    Object.entries(o)
      .map(([k, v]) => `${k}=${v}`)
      .join(" ");
  return [
    `subject: ${userId}${p.found ? "" : " (no users row — already erased or never mirrored)"}`,
    `would delete: ${counts(p.deleted)}`,
    `would de-identify (user_id → NULL): ${counts(p.deidentified)}`,
    `stripe: customer=${p.stripeCustomer ? (p.tombstoned ? "yes (tombstoned)" : "yes") : "none"} live_subscription=${p.liveSubscription ? "yes (would be set to cancel at period end)" : "no"}${!p.liveSubscription && p.stoppedSubscriptions > 0 ? ` stored_canceled_not_ended=${p.stoppedSubscriptions} (would be checked at Stripe; an open one set to cancel at period end)` : ""}${p.stripeSearch ? ` ${searchSummary(p.stripeSearch)}` : ""}`,
    `posthog: ${p.posthog.status}${p.posthog.personIds.length > 0 ? ` persons=${p.posthog.personIds.length}` : ""}${p.posthog.httpStatus ? ` http=${p.posthog.httpStatus}` : ""}${p.posthog.error ? ` error=${p.posthog.error.name}` : ""}`,
  ].join("\n");
}

export function summarizeEraseResult(
  userId: string,
  r: EraseUserResult,
): string {
  const posthog = `posthog: ${r.posthog.status}${r.posthog.personIds.length > 0 ? ` persons=${r.posthog.personIds.length}` : ""}${r.posthog.httpStatus ? ` http=${r.posthog.httpStatus}` : ""}${r.posthog.error ? ` error=${r.posthog.error.name}` : ""}`;
  if (r.status === "not_found") {
    return [`subject: ${userId}`, "local: nothing to erase (no users row)", posthog].join("\n");
  }
  return [
    `subject: ${userId}`,
    `local: erased (show_reminders=${r.reminderRows}, idea_submissions=${r.ideaSubmissionRows}, job_applications=${r.jobApplicationRows}, users=1 + cascades)`,
    `stripe: customer=${r.stripeCustomer ? "tombstoned" : "none"} live_subscription=${r.liveSubscription ? (r.cancelRequested ? "cancel at period end requested" : "NOT cancelled — cancel by hand") : "no"} search=${r.stripeSearch} tombstoned ${customersSummary(r.stripeCustomersTombstoned)}`,
    posthog,
  ].join("\n");
}

/** Vendor steps an --apply left for a human (the script's exit code 3). */
export function stepsLeftByHand(r: EraseUserResult): string[] {
  const left: string[] = [];
  if (r.status === "erased" && r.liveSubscription && !r.cancelRequested) {
    left.push("stripe: cancel the live subscription by hand");
  }
  if (r.status === "erased" && r.stripeSearch === "failed") {
    left.push(
      "stripe: the customer search failed — find the address in the Dashboard and tombstone every customer by hand (runbook §4)",
    );
  }
  if (r.posthog.status === "skipped_forbidden" || r.posthog.status === "failed") {
    left.push("posthog: delete the person by hand (runbook §4)");
  }
  return left;
}

// ── CLI arguments ───────────────────────────────────────────────────────

export const ERASE_USAGE =
  "usage: DATABASE_URL=<host> pnpm erase-user <userId> [--apply]\n" +
  "  userId   — the Clerk id (users.id), e.g. user_2abc…; the account must already be deleted in Clerk\n" +
  "  --apply  — actually erase; without it the script prints what WOULD be erased and changes nothing\n" +
  "  Optional, best-effort: STRIPE_SECRET_KEY (cancel a live subscription; find EVERY Stripe customer for the address — the dry run lists their ids), POSTHOG_PERSONAL_API_KEY + POSTHOG_PROJECT_ID (delete the person).\n" +
  "  Nothing is read from .env.local on purpose — every variable is passed explicitly.";

export type ParsedEraseArgs =
  | { ok: true; userId: string; apply: boolean }
  | {
      ok: false;
      reason: "missing_user_id" | "invalid_user_id" | "unknown_argument";
      message: string;
    };

export function parseEraseArgs(argv: readonly string[]): ParsedEraseArgs {
  let userId: string | null = null;
  let apply = false;
  for (const arg of argv) {
    if (arg === "--apply") {
      apply = true;
    } else if (arg.startsWith("-") || userId !== null) {
      return {
        ok: false,
        reason: "unknown_argument",
        message: `unexpected argument: ${arg}`,
      };
    } else {
      userId = arg;
    }
  }
  if (userId === null) {
    return { ok: false, reason: "missing_user_id", message: "missing <userId>" };
  }
  if (!isSubjectId(userId)) {
    return {
      ok: false,
      reason: "invalid_user_id",
      message: "userId may only contain letters, digits, '_' and '-'",
    };
  }
  return { ok: true, userId, apply };
}
