-- subscriptions.tier (subscription tiers foundation, #537): what the
-- subscription's Stripe PRICE sells — standard / premium / superfan.
--
-- EXPAND-ONLY. Apply to staging, then production, BEFORE the release that
-- carries the code: the new build names "tier" in the mirror's upsert and in
-- the playback gate's SELECT — without the column both fail with 42703
-- (the 2026-06-04 lesson, mirrored).
--
-- A NEW enum, not ALTER TYPE subscription_plan ADD VALUE: plan stays the
-- billing interval, and a value added by ADD VALUE is unusable in the same
-- transaction — drizzle's migrator runs every pending migration in ONE.
--
-- NOT NULL DEFAULT 'premium', no backfill: every existing row IS today's $25
-- plan, now named premium. A constant default lives in the catalog (PG 11+):
-- no table rewrite; the ACCESS EXCLUSIVE lock is momentary but queues behind
-- any open webhook transaction — hence the lock_timeout (a timeout fails the
-- migration cleanly; re-run it). Rows the previous build inserts between this
-- migration and the deploy name no tier and read premium — also true.
-- SET LOCAL holds for the migrator's single transaction (drizzle-orm
-- pg-core/dialect.js migrate(): one session.transaction around every pending
-- file), so it also bounds any other migration pending in the same run.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "public"."subscription_tier" AS ENUM('standard', 'premium', 'superfan');--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "tier" "subscription_tier" DEFAULT 'premium' NOT NULL;
