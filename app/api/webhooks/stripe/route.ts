import * as Sentry from "@sentry/nextjs";
import type Stripe from "stripe";
import type { NextRequest } from "next/server";
import { and, eq, isNull, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { stripeEvents } from "@/db/schema";
import { describeDbError } from "@/lib/db-errors";
import { describeError } from "@/lib/observability";
import { getStripe } from "@/lib/stripe";
import { mirrorSubscription } from "@/lib/subscription-mirror";

// Stripe needs the raw body to verify the signature; DB writes hit postgres-js.
// Both want Node runtime.
export const runtime = "nodejs";
// Bounded so the claim lease below is safely longer than any one attempt's
// life: a claim older than the lease can only belong to an attempt that died.
export const maxDuration = 60;

// How long an unfinished claim belongs to the attempt that made it. Until
// then a second delivery answers 503 (Stripe retries later) rather than
// processing the same event concurrently; after it, the claim is taken over.
const CLAIM_LEASE_MINUTES = 10;

// mirrorSubscription lives in lib/subscription-mirror.ts — shared with the
// /welcome guest-checkout success page, which runs the same idempotent
// mirror inline to close the webhook-vs-redirect race. Route files can only
// export HTTP handlers, hence the module split.

async function mirrorInvoiceSubscription(invoice: Stripe.Invoice) {
  const ref = invoice.parent?.subscription_details?.subscription;
  if (!ref) return; // non-subscription invoice (manual, etc.)
  const subId = typeof ref === "string" ? ref : ref.id;
  const sub = await getStripe().subscriptions.retrieve(subId);
  await mirrorSubscription(sub);
}

async function mirrorCheckoutSession(session: Stripe.Checkout.Session) {
  // Only subscription-mode sessions are relevant to our access model.
  if (session.mode !== "subscription") return;
  const ref = session.subscription;
  const subId = typeof ref === "string" ? ref : ref?.id;
  if (!subId) return;
  // checkout.session.completed often arrives before
  // customer.subscription.created (Stripe routes them through different
  // pipelines and the order is not guaranteed). Retrieve the subscription
  // and mirror it now so the user lands on /watch with a row already in
  // place — otherwise they get a 403 on the access-granting check until
  // the second event arrives.
  const sub = await getStripe().subscriptions.retrieve(subId);
  await mirrorSubscription(sub);
}

// The SDK's fixed failure texts (stripe 23, Webhooks.js) by prefix → the code
// the log carries in place of the text. An unknown text reads as "other"
// rather than being echoed: verifier messages are not ours to vouch for.
const SIGNATURE_FAILURES: ReadonlyArray<readonly [prefix: string, reason: string]> = [
  ["No signatures found matching", "signature_mismatch"], // wrong STRIPE_WEBHOOK_SECRET
  ["Timestamp outside the tolerance zone", "timestamp_tolerance"], // clock skew or a replay
  ["Unable to extract timestamp and signatures", "malformed_header"],
  ["No signatures found with expected scheme", "malformed_header"],
];

function signatureFailureReason(err: unknown): string {
  const message = err instanceof Error ? err.message : "";
  return (
    SIGNATURE_FAILURES.find(([prefix]) => message.startsWith(prefix))?.[1] ??
    "other"
  );
}

// What the handler-failure line prints: the class, the codes, the ids — never
// a vendor error's own properties. A StripeError carries the whole API
// response as own properties (`raw`, `headers`, `param`, …) and its message
// quotes request parameters; a driver error repeats the statement with its
// params; Node's console prints all of it. The message is kept only for a
// plain `Error` — the ones this codebase throws itself, which name ids (the
// PAY_FIRST_ALERT re-key line, withRedactedFailure's fixed statement names)
// and are what makes the line diagnosable. Every other class is reported by
// `type` (StripeError's class — it never sets `name`), code and status.
// Pinned by lib/log-audit.test.ts.
function describeHandlerFailure(err: unknown) {
  const { name, statusCode } = describeError(err);
  const e = err as { type?: unknown; requestId?: unknown } | null;
  const ours = err instanceof Error && Object.getPrototypeOf(err) === Error.prototype;
  return {
    name,
    type: typeof e?.type === "string" ? e.type : undefined,
    code: describeDbError(err).code ?? undefined,
    statusCode,
    requestId: typeof e?.requestId === "string" ? e.requestId : undefined,
    message: ours ? (err as Error).message : undefined,
  };
}

type Claim = "process" | "duplicate" | "in_flight";

// Idempotency: claim the event row before processing. A fresh insert (with
// processed_at NULL — explicitly, the column's default reads as "processed")
// is ours. On a conflict the row decides: processed → a duplicate delivery,
// 200 with no work (a replayed delete after a re-subscribe must not flip an
// active row back to canceled); unprocessed → another attempt holds it, or
// held it and died (a killed function, a connection lost after the insert
// committed). A claim older than the lease is taken over by ONE conditional
// UPDATE — two takers cannot both get the row back — and a fresh one is left
// to its owner.
async function claimEvent(eventId: string): Promise<Claim> {
  const inserted = await db
    .insert(stripeEvents)
    .values({ eventId, processedAt: null })
    .onConflictDoNothing({ target: stripeEvents.eventId })
    .returning({ eventId: stripeEvents.eventId });
  if (inserted.length > 0) return "process";

  const [row] = await db
    .select({ processedAt: stripeEvents.processedAt })
    .from(stripeEvents)
    .where(eq(stripeEvents.eventId, eventId))
    .limit(1);
  // Gone between the insert and the read: the attempt holding it failed and
  // released it. Stripe's retry claims it afresh.
  if (!row) return "in_flight";
  if (row.processedAt) return "duplicate";

  const taken = await db
    .update(stripeEvents)
    .set({ receivedAt: sql`now()` })
    .where(
      and(
        eq(stripeEvents.eventId, eventId),
        isNull(stripeEvents.processedAt),
        lt(
          stripeEvents.receivedAt,
          sql`now() - make_interval(mins => ${CLAIM_LEASE_MINUTES}::int)`,
        ),
      ),
    )
    .returning({ eventId: stripeEvents.eventId });
  return taken.length > 0 ? "process" : "in_flight";
}

// Hands a failed event back to Stripe's retry: without its row the next
// delivery claims it afresh at once. One retry; if the DELETE still fails,
// the row stays unprocessed and the lease frees it later — but that is the
// moment an operator must hear about, so it goes to Sentry and to a line with
// a fixed prefix carrying the event id and type only.
async function releaseClaim(event: Stripe.Event) {
  for (let attempt = 1; ; attempt++) {
    try {
      await db.delete(stripeEvents).where(eq(stripeEvents.eventId, event.id));
      return;
    } catch (err) {
      if (attempt < 2) continue;
      Sentry.captureException(err, {
        level: "error",
        tags: { eventId: event.id, eventType: event.type },
      });
      // Resend in the Stripe Dashboard re-sends the SAME evt_ id, so the row
      // has to be deleted first (docs/gotchas.md → Webhook idempotency).
      console.error(
        "STRIPE_WEBHOOK_ALERT claim stuck — delete its stripe_events row, then Resend",
        { eventId: event.id, eventType: event.type },
      );
      return;
    }
  }
}

export async function POST(req: NextRequest) {
  const sig = req.headers.get("stripe-signature");
  if (!sig) return new Response("Missing signature", { status: 400 });

  const body = await req.text();

  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!webhookSecret) {
    console.error("STRIPE_WEBHOOK_SECRET not set");
    return new Response("Webhook secret not configured", { status: 500 });
  }

  let event: Stripe.Event;
  try {
    event = getStripe().webhooks.constructEvent(body, sig, webhookSecret);
  } catch (err) {
    // Never the error object: stripe 23's StripeSignatureVerificationError
    // keeps the raw request body as an own `payload` property, and Node's
    // console prints it — with a wrong secret every genuine delivery would
    // write the buyer's address, name and the capi_* IP to the runtime log.
    // The class (`type`: StripeError never sets `name`) and a fixed reason
    // code keep the line diagnosable (docs/gotchas.md: a 400 that says
    // "signature" = wrong secret). Pinned by lib/log-audit.test.ts.
    const type = (err as { type?: unknown } | null)?.type;
    console.error("Stripe webhook signature verification failed", {
      error: describeError(err),
      type: typeof type === "string" ? type : undefined,
      reason: signatureFailureReason(err),
    });
    return new Response("Bad signature", { status: 400 });
  }

  const claim = await claimEvent(event.id);
  if (claim === "duplicate") return new Response("OK", { status: 200 });
  if (claim === "in_flight") {
    return new Response("Event in progress — retry later", { status: 503 });
  }

  try {
    switch (event.type) {
      case "customer.subscription.created":
      case "customer.subscription.updated":
        // Mirror Stripe's CURRENT state, not the event's snapshot: delivery
        // order is not guaranteed and a failed delivery is retried for days,
        // so an older snapshot (an `unpaid`, which grants no access) can
        // arrive after the subscription is already `active` again. The same
        // fresh read the invoice and checkout branches do; a failed read
        // throws into the claim rollback below, and Stripe retries.
        await mirrorSubscription(
          await getStripe().subscriptions.retrieve(event.data.object.id),
        );
        break;
      case "customer.subscription.deleted":
        // Terminal: a canceled subscription never comes back at Stripe, so
        // its snapshot cannot be overtaken by a newer state.
        await mirrorSubscription(event.data.object);
        break;
      case "checkout.session.completed":
        await mirrorCheckoutSession(event.data.object);
        break;
      case "invoice.paid":
      case "invoice.payment_failed":
        await mirrorInvoiceSubscription(event.data.object);
        break;
    }
    // Every branch that returned normally is finished — the event types this
    // route ignores and the events the mirror consumed with a warning too.
    // A failed stamp falls into the release below: re-running a finished
    // event is safe (the mirror upserts by subscription id and reports a
    // conversion only on the transition into access).
    await db
      .update(stripeEvents)
      .set({ processedAt: sql`now()` })
      .where(eq(stripeEvents.eventId, event.id));
  } catch (err) {
    console.error("Stripe webhook handler error:", {
      eventId: event.id,
      eventType: event.type,
      ...describeHandlerFailure(err),
    });
    // Roll back the idempotency claim so Stripe's retry can re-attempt at
    // once instead of waiting out the lease.
    await releaseClaim(event);
    return new Response("Handler error", { status: 500 });
  }

  return new Response("OK", { status: 200 });
}
