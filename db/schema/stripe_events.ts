import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

// Idempotency log for Stripe webhook deliveries. Each delivery's event_id
// is inserted (with processed_at NULL) before we run the handler, and
// processed_at is stamped once the handler has finished. A conflict on a
// processed row = a duplicate delivery, 200 with no work. A conflict on an
// unprocessed row = another attempt is in flight (503, Stripe retries) — or
// it died mid-way (a killed function, a lost connection), in which case the
// claim is taken over once it is older than the lease (route.ts).
//
// On handler failure we DELETE the row so the next retry can re-attempt.
export const stripeEvents = pgTable("stripe_events", {
  eventId: text("event_id").primaryKey(),
  receivedAt: timestamp("received_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  // Nullable WITH a default on purpose (expand-only, #515): rows from before
  // the column, and rows the previous build inserts between the migration and
  // the deploy, read as processed. The claim inserts NULL explicitly (Drizzle
  // applies the default only to an undefined value).
  processedAt: timestamp("processed_at", { withTimezone: true }).defaultNow(),
});

export type StripeEvent = typeof stripeEvents.$inferSelect;
