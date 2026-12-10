-- #542: replacing a ready episode's video without downtime. EXPAND-ONLY:
-- three nullable columns, no default → metadata-only ALTER. Apply to staging
-- BEFORE merging (merge deploys staging; the new selects name the columns →
-- 42703), then to production BEFORE the release. lock_timeout so the ACCESS
-- EXCLUSIVE lock cannot queue behind an open webhook transaction (as 0031); a
-- timeout fails cleanly — re-run. If 0031 is pending too, both run in ONE
-- migrator transaction and this SET LOCAL covers the rest of it — fine.
-- No index: every read and write is by primary key.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "episodes" ADD COLUMN "mux_pending_upload_id" text;--> statement-breakpoint
ALTER TABLE "episodes" ADD COLUMN "mux_pending_asset_id" text;--> statement-breakpoint
ALTER TABLE "episodes" ADD COLUMN "mux_resolution_tier" text;