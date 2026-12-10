import {
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { seasons } from "./seasons";

export const episodeStatus = pgEnum("episode_status", [
  "processing",
  "ready",
  "errored",
]);

// Who can watch this episode. Replaces the show-level positional counts
// (free_episodes/member_episodes — dropped post-deploy by migration 0015):
//   free       — anyone, anonymous included, full episode
//   member     — any signed-in user (sign-up wall for anonymous)
//   subscriber — active subscription required (the default: new uploads
//                are paid until the admin deliberately opens them)
// A show with ≥1 ready non-subscriber episode is "tier-gated"; a show whose
// ready episodes are ALL subscriber-only keeps the legacy 60s preview.
export const episodeAccess = pgEnum("episode_access", [
  "free",
  "member",
  "subscriber",
]);

export const episodes = pgTable(
  "episodes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    seasonId: uuid("season_id")
      .notNull()
      .references(() => seasons.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    durationSeconds: integer("duration_seconds"),
    // Intro window in seconds — when both are set, the player surfaces a
    // "Skip intro" chip while currentTime ∈ [intro_start, intro_end].
    // Nullable so existing episodes simply don't show the chip until
    // someone fills them in (admin UI is a follow-up).
    introStartSeconds: integer("intro_start_seconds"),
    introEndSeconds: integer("intro_end_seconds"),
    muxAssetId: text("mux_asset_id"),
    muxPlaybackId: text("mux_playback_id"),
    // "public" | "signed" — set from playback_ids[0].policy in the webhook.
    // Tells the hero/player whether they need a Mux JWT.
    muxPlaybackPolicy: text("mux_playback_policy"),
    // Replacing the video of a PLAYABLE episode without downtime (#542,
    // lib/episode-asset.ts). Both are written only while the row is playable
    // (status 'ready' with a playback id). The admin's legacy marks
    // (markLegacyReady / markLegacyProcessing) clear them; the webhook's
    // legacy writes (applyLegacyReady, applyLegacyErrored, fillCreatedAsset)
    // leave them alone, so a non-playable row with pending ids can only come
    // from an older build — check for pending ids before any rollback
    // (runbook «4K-мастера»).
    //   pending_upload_id — the Mux direct upload of the replacement,
    //     recorded when the upload is CREATED (before any byte), so even a
    //     short clip that is ready before the browser reports the end of the
    //     upload is recognised as this episode's replacement;
    //   pending_asset_id — the asset Mux made of that upload. Set with the
    //     upload id = processing; set without it = the replacement failed
    //     (the old video stays live until the admin dismisses it).
    // The live fields above keep serving the old asset until the new one is
    // ready; then one conditional UPDATE switches them and clears these two.
    muxPendingUploadId: text("mux_pending_upload_id"),
    muxPendingAssetId: text("mux_pending_asset_id"),
    // The live asset's Mux `resolution_tier` ('720p' … '2160p'), from the
    // ready event. NULL = not recorded: assets readied before this column
    // existed (at most 1080p — uploads asked for 2160p only since #545).
    muxResolutionTier: text("mux_resolution_tier"),
    status: episodeStatus("status").notNull().default("processing"),
    access: episodeAccess("access").notNull().default("subscriber"),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    // Branching video (#143). A branch is an ORDINARY episode row — same
    // upload pipeline, same token route, same watch_progress — that is
    // reachable only through a choice on its parent's fork: NOT NULL here
    // means "hide from every public list" (show page, JSON-LD, funnel
    // positions, episodes overlay, the app's catalog). The episode the
    // branches converge back into is a plain row with NULL. Convention:
    // branches are numbered 900+ so the (season, number) unique key never
    // collides with the linear run. SET NULL on parent delete: the branch
    // survives as a regular episode (its video is real content) instead of
    // vanishing with the fork.
    branchOfEpisodeId: uuid("branch_of_episode_id").references(
      (): AnyPgColumn => episodes.id,
      { onDelete: "set null" },
    ),
    // Viewer-facing fork prompt, es/en (the site's locales until #445; the
    // web now reads the English, Spanish only as a fallback — docs/registry.md;
    // the admin panel's ru/en is a different system). Shown only when the
    // episode has ≥2 rows in episode_choices; see lib/branching.ts for the
    // semantics.
    forkPromptEn: text("fork_prompt_en"),
    forkPromptEs: text("fork_prompt_es"),
    // Seconds before the end at which the prompt appears — also the length
    // of the choice timer. Admin-set per fork, validated 3–30 in the action.
    forkWindowSeconds: integer("fork_window_seconds").notNull().default(10),
  },
  (t) => [unique("episodes_season_id_number_unique").on(t.seasonId, t.number)],
);

export type Episode = typeof episodes.$inferSelect;
export type NewEpisode = typeof episodes.$inferInsert;
export type EpisodeAccess = (typeof episodeAccess.enumValues)[number];
