"use server";

import { del } from "@vercel/blob";
import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { refresh, revalidatePath, revalidateTag } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import {
  actors,
  episodeAccess,
  episodeChoices,
  episodes,
  seasons,
  showActors,
  shows,
  type EpisodeAccess,
  type NewActor,
  type NewShow,
} from "@/db/schema";
import { requireAdmin } from "@/lib/admin";
import {
  isRowNumber,
  parseIntroMarkers,
  replacementState,
} from "@/lib/admin-episodes";
import {
  parseForkForm,
  validateBranchGraph,
  validateForkDraft,
  type ForkErrorCode,
  type ForkWriteSet,
  type PublishGuardCode,
  type PublishGuardResult,
} from "@/lib/branching";
import { isChoiceTarget } from "@/lib/branching-db";
import { CATALOG_TAG } from "@/lib/catalog";
import { isUniqueViolation } from "@/lib/db-errors";
import {
  adoptReplacementQuery,
  clearAbandonedUploadQuery,
  discardPendingQuery,
  isPlayable,
  isPlayableEvent,
  loadEpisodeAsset,
  markLegacyErroredQuery,
  markLegacyProcessingQuery,
  markLegacyReadyQuery,
  settleKnownAsset,
  stampReleaseQuery,
  stampsRelease,
  startReplacement,
  toAssetEvent,
  type EpisodeAssetRow,
  type MuxAssetLike,
  type SettleOutcome,
} from "@/lib/episode-asset";
import { isUuid } from "@/lib/is-uuid";
import { getMux } from "@/lib/mux";
import { isValidSlug } from "@/lib/slug";

// Expire the cached catalog (lib/catalog.ts:getPublishedShows) NOW. Called
// after any show mutation that can change which rows have
// status='published' AND deleted_at IS NULL.
//
// `{ expire: 0 }`, not a profile name (#512). In Next 16 a profile is a
// stale-while-revalidate window: "default" (expire = never) only marked the
// tag stale, so the first reader after a publish / unpublish / delete was
// still handed the OLD list while a refresh ran behind it. The home page
// hid that — every caller also runs revalidatePath("/"), which expires the
// page's own implicit tag — but /sitemap.xml, /llms.txt, /ideas and the
// truncated-slug redirects read the same entry and could answer once with
// a show that had just been unpublished. With expire 0 stale content is
// never served: the next read is a cache miss, whoever makes it.
function bustCatalog() {
  revalidateTag(CATALOG_TAG, { expire: 0 });
}

// Vercel Blob public host — admin-uploaded poster/hero artwork lives here.
// Legacy /shows/*.png (same-origin) and any external URL are NOT on it.
const BLOB_HOST_RE = /\.public\.blob\.vercel-storage\.com$/;

// When artwork is replaced or cleared, delete the previous Blob object so it
// doesn't linger and bill forever — uploads use addRandomSuffix, so a new
// upload never overwrites the old one and they'd otherwise accumulate. Only
// touches our own Blob host; best-effort and never throws, so a Blob outage
// or an unprovisioned store can't fail the save. (Uploads the admin started
// but never saved can't be reached this way — accept those, or reconcile
// later with a list() job.)
async function deleteOrphanedBlob(
  oldUrl: string | null,
  newUrl: string | null,
) {
  if (!oldUrl || oldUrl === newUrl) return;
  let host: string;
  try {
    host = new URL(oldUrl).hostname;
  } catch {
    return; // relative/legacy path — not a Blob object we own
  }
  if (!BLOB_HOST_RE.test(host)) return;
  try {
    await del(oldUrl);
  } catch {
    // Orphan cleanup is best-effort — never block the save on it.
  }
}

function str(formData: FormData, key: string): string {
  const v = formData.get(key);
  return typeof v === "string" ? v.trim() : "";
}

function num(formData: FormData, key: string): number | null {
  const v = formData.get(key);
  if (typeof v !== "string" || v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function parseGenre(formData: FormData): string[] {
  const raw = str(formData, "genre");
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

// HTML checkboxes send the field with the literal string "on" when checked
// and omit the field entirely when unchecked. Both `has()` and `get() === "on"`
// work; `has()` is more permissive of custom values.
function checkbox(formData: FormData, key: string): boolean {
  return formData.has(key);
}

// ---------- the throw registry (#195) ----------
//
// `throw new Error` in this file is reserved for a FORGED POST — ids a real
// admin UI never sends together, or a value a `required` control never lets
// through. Production masks the message behind a digest, so any throw an
// admin can reach by typing or clicking is a bug (the 2026-07-16 slug
// incident, #193, #195); it comes back as an AdminFormErrorCode — or, for
// the actions a widget calls directly, a typed result — instead. This list
// is the whole allowance — a new throw either joins it with its reason or
// becomes a code:
//
//   createEpisode        "Season not found for this show"   (season, show) pair
//   updateEpisode        "Invalid access tier"              tier outside the enum
//                        "Episode not in this season/show"  (episode, season, show)
//   updateEpisodeAccess  "Invalid access tier"              tier outside the enum
//                        "Episode not in this season/show"  (episode, season, show)
//   deleteEpisode        "Episode not in this season/show"  (episode, season, show)
//                        — the choice-target refusal is typed (#195)
//   requireEpisodeChain  "Episode not in this season/show"  every branching action
//   addActorToShow       "Pick an actor to add"             <select required> —
//                        the browser never submits it empty
//                        "Actor not found" / "Show not found"  ids from the form
//   createMuxUpload      "Episode not found"                id from the widget
//                        (a malformed one too, checked before the read)
//                        — a Mux failure is a typed result (#512): production
//                        masks a thrown message, so the widget never could
//                        "render it"; so are a refused replacement and a
//                        failed write (#542)
//
// Never throw (#542) — every failure, a forged id included, is a typed
// result: markEpisodeReprocessing, discardPendingVersion,
// reconcilePendingVersion.
//
// `grep -n 'throw new Error' app/admin/actions.ts` must match this list and
// nothing else.

// ---------- shows ----------

// Validation failures return typed codes (mapped to localized copy in the
// client forms via useActionState) instead of throwing — a thrown Error's
// message is masked in production builds, so an admin typing an uppercase
// slug used to get the generic error boundary with zero explanation
// (incident 2026-07-16, REF 4219756871). Same pattern as the tracked-links
// actions. Shared by the show, actor and fork forms (the fork and publish
// codes come from lib/branching.ts, the pure rule module).
export type AdminFormErrorCode =
  | "title_required"
  | "name_required"
  | "slug_required"
  | "slug_invalid"
  | "slug_taken"
  | "episode_number_invalid"
  | "episode_number_taken"
  | "intro_markers_invalid"
  | "season_number_invalid"
  | "season_number_taken"
  | "episode_is_choice_target"
  | "unknown"
  | ForkErrorCode
  | PublishGuardCode;

export type AdminFormState =
  | { status: "idle" }
  | { status: "ok" }
  | { status: "error"; code: AdminFormErrorCode };

function showValues(
  formData: FormData,
): { ok: true; values: NewShow } | { ok: false; code: AdminFormErrorCode } {
  const title = str(formData, "title");
  const slug = str(formData, "slug");
  if (!title) return { ok: false, code: "title_required" };
  if (!slug) return { ok: false, code: "slug_required" };
  if (!isValidSlug(slug)) return { ok: false, code: "slug_invalid" };

  const values: NewShow = {
    title,
    slug,
    description: str(formData, "description") || null,
    genre: parseGenre(formData),
    status: str(formData, "status") === "published" ? "published" : "draft",
    orientation:
      str(formData, "orientation") === "vertical" ? "vertical" : "horizontal",
    justReleased: checkbox(formData, "justReleased"),
    popularNow: checkbox(formData, "popularNow"),
  };
  // Artwork is written only when the form SENT the field (#512). An absent
  // key used to read as "" → NULL → "the admin cleared the artwork", so a
  // save made while an upload was running (the URL input was disabled, and
  // a disabled control is left out of FormData) wiped the live poster and
  // deleted its file. An empty string still clears; a missing key now says
  // nothing, and the column is left out of the write altogether. Callers
  // must test `"posterImageUrl" in values` before treating the artwork as
  // changed — `values.posterImageUrl ?? null` would turn "absent" back into
  // "cleared" (see updateShow's orphan cleanup).
  if (formData.has("posterImageUrl")) {
    values.posterImageUrl = str(formData, "posterImageUrl") || null;
  }
  if (formData.has("heroImageUrl")) {
    values.heroImageUrl = str(formData, "heroImageUrl") || null;
  }

  return { ok: true, values };
}

export async function createShow(
  _prev: AdminFormState,
  formData: FormData,
): Promise<AdminFormState> {
  await requireAdmin();

  const parsed = showValues(formData);
  if (!parsed.ok) return { status: "error", code: parsed.code };

  let createdId: string;
  try {
    const [created] = await db
      .insert(shows)
      .values(parsed.values)
      .returning({ id: shows.id });
    createdId = created.id;
  } catch (e) {
    if (isUniqueViolation(e)) return { status: "error", code: "slug_taken" };
    console.error("createShow failed", e);
    return { status: "error", code: "unknown" };
  }

  revalidatePath("/");
  bustCatalog();
  revalidatePath("/admin");
  // redirect() throws NEXT_REDIRECT — it must stay outside the try above.
  redirect(`/admin/shows/${createdId}`);
}

export async function updateShow(
  id: string,
  _prev: AdminFormState,
  formData: FormData,
): Promise<AdminFormState> {
  await requireAdmin();

  const parsed = showValues(formData);
  if (!parsed.ok) return { status: "error", code: parsed.code };

  // Publish guard (#143): a show whose choice graph is broken — a prompt
  // with one option, a choice into a not-ready episode, a cycle — cannot be
  // saved as published. Runs on every published save, not only on the
  // draft → published edge, so a fork broken AFTER publishing (a branch
  // re-uploaded and still processing) is reported the next time the owner
  // touches the show instead of silently staying live.
  if (parsed.values.status === "published") {
    const guard = await checkBranchGraph(id);
    if (!guard.ok) return { status: "error", code: guard.code };
  }

  try {
    // Snapshot the current artwork so we can clean up any Blob object that's
    // being replaced or cleared by this edit (see deleteOrphanedBlob) — and
    // the current status so the release stamp below only fires on a real
    // draft → published transition.
    const [prev] = await db
      .select({
        posterImageUrl: shows.posterImageUrl,
        heroImageUrl: shows.heroImageUrl,
        status: shows.status,
      })
      .from(shows)
      .where(and(eq(shows.id, id), isNull(shows.deletedAt)))
      .limit(1);

    await db
      .update(shows)
      .set(parsed.values)
      .where(and(eq(shows.id, id), isNull(shows.deletedAt)));

    // After the row is safely updated, drop any now-unreferenced Blob
    // artwork — but only for a field the form actually sent. A field the
    // write left untouched still points at its file; deleting that file
    // would leave the row with a dead link.
    if (prev) {
      if ("posterImageUrl" in parsed.values) {
        await deleteOrphanedBlob(
          prev.posterImageUrl,
          parsed.values.posterImageUrl ?? null,
        );
      }
      if ("heroImageUrl" in parsed.values) {
        await deleteOrphanedBlob(
          prev.heroImageUrl,
          parsed.values.heroImageUrl ?? null,
        );
      }
    }

    // Publishing releases every ready episode that hasn't been released
    // yet: stamp released_at once (write-if-null — republishing later must
    // not move existing release dates). Gated on the draft → published
    // TRANSITION: a routine edit to an already-published show must not
    // stamp now() onto old NULL-release episodes — their query-time
    // fallback (first observed watch) is the more truthful date. Episodes
    // uploaded AFTER publish get stamped by the Mux ready webhook instead;
    // together the two writers define released_at = "first moment the
    // episode was watchable by the public", which the analytics
    // release-retention window keys on.
    if (parsed.values.status === "published" && prev?.status !== "published") {
      await db
        .update(episodes)
        .set({ releasedAt: new Date() })
        .where(
          and(
            isNull(episodes.releasedAt),
            eq(episodes.status, "ready"),
            // A branch is not a release (#143): stamping it would put a
            // marker on the analytics pulse chart and a row in release
            // retention for something no viewer can reach by position.
            isNull(episodes.branchOfEpisodeId),
            inArray(
              episodes.seasonId,
              db
                .select({ id: seasons.id })
                .from(seasons)
                .where(eq(seasons.showId, id)),
            ),
          ),
        );
    }
  } catch (e) {
    if (isUniqueViolation(e)) return { status: "error", code: "slug_taken" };
    console.error("updateShow failed", e);
    return { status: "error", code: "unknown" };
  }

  revalidatePath("/");
  bustCatalog();
  revalidatePath("/admin");
  revalidatePath(`/admin/shows/${id}`);
  return { status: "ok" };
}

// Atomic "only one featured at a time", in one transaction. Three rules,
// each of which the first version broke (#512):
//
// 1. The TARGET is checked first, under a row lock. Only a published,
//    not-deleted show can hold the home banner — a draft there would be a
//    link to a 404. The old order cleared every flag and only then looked
//    at the target, so a click from a stale tab (the show had since been
//    unpublished) took the banner away from the current show and gave it to
//    nobody. Now an ineligible target changes nothing.
// 2. Only the OTHER flagged rows are cleared (`id <> target`).
// 3. Clearing keeps their `updated_at`. Drizzle adds every `$onUpdate`
//    column to every UPDATE, so the show that lost the banner was stamped
//    "updated now": it jumped to the top of the admin list and its sitemap
//    <lastmod> moved, though nobody had edited it. An explicit column value
//    wins over the hook; the target's own UPDATE still bumps, as it should.
export async function setFeaturedShow(id: string) {
  await requireAdmin();
  await db.transaction(async (tx) => {
    const [target] = await tx
      .select({ id: shows.id })
      .from(shows)
      .where(
        and(
          eq(shows.id, id),
          eq(shows.status, "published"),
          isNull(shows.deletedAt),
        ),
      )
      .limit(1)
      .for("update");
    if (!target) return;

    await tx
      .update(shows)
      .set({ featured: false, updatedAt: sql`${shows.updatedAt}` })
      .where(and(eq(shows.featured, true), ne(shows.id, id)));
    await tx
      .update(shows)
      .set({ featured: true })
      .where(
        and(
          eq(shows.id, id),
          eq(shows.status, "published"),
          isNull(shows.deletedAt),
        ),
      );
  });
  revalidatePath("/");
  bustCatalog();
  revalidatePath("/admin");
  revalidatePath(`/admin/shows/${id}`);
}

export async function unsetFeaturedShow(id: string) {
  await requireAdmin();
  await db
    .update(shows)
    .set({ featured: false })
    .where(and(eq(shows.id, id), isNull(shows.deletedAt)));
  revalidatePath("/");
  bustCatalog();
  revalidatePath("/admin");
  revalidatePath(`/admin/shows/${id}`);
}

export async function softDeleteShow(id: string) {
  await requireAdmin();

  await db
    .update(shows)
    // Clear status alongside deletedAt so a soft-deleted show is never left as
    // status='published' — keeps the catalog / analytics filters unambiguous.
    .set({ deletedAt: new Date(), status: "draft" })
    .where(and(eq(shows.id, id), isNull(shows.deletedAt)));

  revalidatePath("/");
  bustCatalog();
  revalidatePath("/admin");
  redirect("/admin");
}

// ---------- seasons ----------

// Typed like createEpisode (#193): the number is the one thing the admin can
// get wrong here, and `unique(show_id, number)` is the one thing the browser
// cannot pre-check — a taken season number used to be a 23505 straight into
// the masked generic error page (#195).
export async function createSeason(
  showId: string,
  _prev: AdminFormState,
  formData: FormData,
): Promise<AdminFormState> {
  await requireAdmin();

  const number = num(formData, "number");
  if (!isRowNumber(number)) {
    return { status: "error", code: "season_number_invalid" };
  }

  try {
    await db.insert(seasons).values({
      showId,
      number,
      title: str(formData, "title") || null,
      description: str(formData, "description") || null,
    });
  } catch (e) {
    // seasons_show_id_number_unique — this show already has that season.
    if (isUniqueViolation(e)) {
      return { status: "error", code: "season_number_taken" };
    }
    throw e;
  }

  revalidatePath(`/admin/shows/${showId}`);
  return { status: "ok" };
}

// Edits a season's number and title (#512). Until this existed a typo in a
// season title — public: it is the season heading on the show page and the
// TVSeason name in its JSON-LD — could only be fixed by deleting the season,
// which takes every episode, the viewers' progress and the watch counters
// with it. Typed exactly like createSeason. Scoped to (id, show_id): a
// mismatched pair is a forged post and updates nothing. `description` is
// left alone on purpose — no form sends it and no page shows it.
export async function updateSeason(
  id: string,
  showId: string,
  _prev: AdminFormState,
  formData: FormData,
): Promise<AdminFormState> {
  await requireAdmin();

  const number = num(formData, "number");
  if (!isRowNumber(number)) {
    return { status: "error", code: "season_number_invalid" };
  }

  try {
    await db
      .update(seasons)
      .set({ number, title: str(formData, "title") || null })
      .where(and(eq(seasons.id, id), eq(seasons.showId, showId)));
  } catch (e) {
    // seasons_show_id_number_unique — another season holds that number.
    if (isUniqueViolation(e)) {
      return { status: "error", code: "season_number_taken" };
    }
    throw e;
  }

  revalidatePath(`/admin/shows/${showId}`);
  revalidatePath(`/admin/shows/${showId}/seasons/${id}`);
  return { status: "ok" };
}

export async function deleteSeason(id: string, showId: string) {
  await requireAdmin();
  await db.transaction(async (tx) => {
    // Branching (#143): episode_choices.to_episode_id is ON DELETE RESTRICT,
    // and Postgres checks it per cascaded ROW, not per statement — so the
    // season cascade fails with 23503 (→ the masked generic error page)
    // whenever a choice still points at one of its episodes: a branch that
    // sits physically before its parent in the season, or a fork whose
    // parent lives in another season. Drop the incoming edges first, in
    // the same transaction; outgoing ones cascade with their episode.
    // Scoped to (season_id, show_id) like the delete below, so a crafted
    // post cannot strip another show's forks either.
    const seasonEpisodes = tx
      .select({ id: episodes.id })
      .from(episodes)
      .innerJoin(seasons, eq(episodes.seasonId, seasons.id))
      .where(and(eq(seasons.id, id), eq(seasons.showId, showId)));
    await tx
      .delete(episodeChoices)
      .where(inArray(episodeChoices.toEpisodeId, seasonEpisodes));
    // Scope the delete to (season_id, show_id) so a crafted form post
    // with mismatched ids can't reach across shows. The form sends both
    // ids; the relationship is enforced here.
    await tx
      .delete(seasons)
      .where(and(eq(seasons.id, id), eq(seasons.showId, showId)));
  });
  revalidatePath(`/admin/shows/${showId}`);
}

// ---------- episodes ----------

// Typed, never thrown: everything an admin can get wrong in the form comes
// back as a code the form renders inline. A throw here would reach the
// admin as the generic "Что-то пошло не так" page with only a digest —
// production masks server-action messages (the 2026-07-16 slug incident,
// and #193: a duplicate episode number did exactly that). The only throws
// left are integrity guards a real UI flow cannot reach.
export async function createEpisode(
  seasonId: string,
  showId: string,
  _prev: AdminFormState,
  formData: FormData,
): Promise<AdminFormState> {
  await requireAdmin();

  const title = str(formData, "title");
  if (!title) return { status: "error", code: "title_required" };

  const number = num(formData, "number");
  if (!isRowNumber(number)) {
    return { status: "error", code: "episode_number_invalid" };
  }

  // Verify the (season, show) pair actually exists together. The form
  // sends both ids and we'd otherwise trust them blindly — a crafted
  // post could insert an episode under one show's season while
  // surfacing under another show's URL.
  const [season] = await db
    .select({ id: seasons.id })
    .from(seasons)
    .where(and(eq(seasons.id, seasonId), eq(seasons.showId, showId)))
    .limit(1);
  if (!season) throw new Error("Season not found for this show");

  let createdId: string;
  try {
    const [created] = await db
      .insert(episodes)
      .values({
        seasonId,
        number,
        title,
        description: str(formData, "description") || null,
      })
      .returning({ id: episodes.id });
    createdId = created.id;
  } catch (e) {
    // episodes_season_id_number_unique — the number is taken in this
    // season. Nothing the browser can pre-check: the form does not know
    // the other episodes' numbers, and a parallel insert can take one
    // between render and submit.
    if (isUniqueViolation(e)) {
      return { status: "error", code: "episode_number_taken" };
    }
    throw e;
  }

  revalidatePath(`/admin/shows/${showId}/seasons/${seasonId}`);
  // Where the admin goes next is the form's call (#512). The main button
  // opens the new episode's page — a new episode needs its video, and the
  // uploader lives there; before this the row just appeared in the list and
  // the admin had to find it. The second button ("add another") sends
  // `after=stay`: creating E1…E8 in one sitting and uploading afterwards
  // stays one form, no round-trip per episode. redirect() throws
  // NEXT_REDIRECT — it must stay outside the try above.
  if (str(formData, "after") !== "stay") {
    redirect(
      `/admin/shows/${showId}/seasons/${seasonId}/episodes/${createdId}`,
    );
  }
  return { status: "ok" };
}

// Same contract as createEpisode: typed codes for what an admin types,
// throws only for a forged post (#193).
export async function updateEpisode(
  id: string,
  seasonId: string,
  showId: string,
  _prev: AdminFormState,
  formData: FormData,
): Promise<AdminFormState> {
  await requireAdmin();

  const title = str(formData, "title");
  if (!title) return { status: "error", code: "title_required" };

  const number = num(formData, "number");
  if (!isRowNumber(number)) {
    return { status: "error", code: "episode_number_invalid" };
  }

  // Intro markers — both optional; together they drive the player's "Skip
  // intro" button. Whole seconds or m:ss, both or neither, end after start
  // (lib/admin-episodes.ts — the same function the form runs in the
  // browser). A half-filled pair is REFUSED: it used to be saved as "no
  // markers" with an ok, which threw the typed value away in silence. The
  // check against the video's length waits for the row read below.
  const introStartText = str(formData, "introStartSeconds");
  const introEndText = str(formData, "introEndSeconds");
  if (!parseIntroMarkers(introStartText, introEndText, null).ok) {
    return { status: "error", code: "intro_markers_invalid" };
  }

  // Per-episode access tier — the form's AccessFormSelect always submits
  // one of the enum values; anything else is a forged post.
  const accessRaw = str(formData, "access");
  if (!(episodeAccess.enumValues as readonly string[]).includes(accessRaw)) {
    throw new Error("Invalid access tier");
  }
  const access = accessRaw as EpisodeAccess;

  // Verify (episode, season, show) chain before mutating, same as the
  // delete path. The route only renders this form for matching ids, but
  // the server can't trust that.
  const [chain] = await db
    .select({ id: episodes.id, durationSeconds: episodes.durationSeconds })
    .from(episodes)
    .innerJoin(seasons, eq(episodes.seasonId, seasons.id))
    .where(
      and(
        eq(episodes.id, id),
        eq(episodes.seasonId, seasonId),
        eq(seasons.showId, showId),
      ),
    )
    .limit(1);
  if (!chain) throw new Error("Episode not in this season/show");

  // Now with the video's length (null until Mux reports the asset ready):
  // an end marker at or past the end would make "Skip intro" skip the
  // whole episode.
  const intro = parseIntroMarkers(
    introStartText,
    introEndText,
    chain.durationSeconds ?? null,
  );
  if (!intro.ok) return { status: "error", code: "intro_markers_invalid" };

  try {
    await db
      .update(episodes)
      .set({
        title,
        description: str(formData, "description") || null,
        number,
        access,
        introStartSeconds: intro.start,
        introEndSeconds: intro.end,
      })
      .where(eq(episodes.id, id));
  } catch (e) {
    if (isUniqueViolation(e)) {
      return { status: "error", code: "episode_number_taken" };
    }
    throw e;
  }

  revalidatePath(`/admin/shows/${showId}/seasons/${seasonId}/episodes/${id}`);
  revalidatePath(`/admin/shows/${showId}/seasons/${seasonId}`);
  return { status: "ok" };
}

export type EpisodeAccessResult = { ok: true } | { ok: false };

// Instant per-episode access change from the season page's row select.
// Validated against the enum (the client passes a string), chain-verified
// like deleteEpisode so crafted calls can't reach across shows — those two
// stay throws (forged posts). A failed WRITE is a typed result (#512): this
// is the paywall setting, and a throw used to replace the whole season page
// with the masked error screen while the select kept showing a tier that
// was never saved. The select now puts the old value back and says so.
export async function updateEpisodeAccess(
  episodeId: string,
  seasonId: string,
  showId: string,
  access: EpisodeAccess,
): Promise<EpisodeAccessResult> {
  await requireAdmin();
  if (!episodeAccess.enumValues.includes(access)) {
    throw new Error("Invalid access tier");
  }
  const [chain] = await db
    .select({ id: episodes.id })
    .from(episodes)
    .innerJoin(seasons, eq(episodes.seasonId, seasons.id))
    .where(
      and(
        eq(episodes.id, episodeId),
        eq(episodes.seasonId, seasonId),
        eq(seasons.showId, showId),
      ),
    )
    .limit(1);
  if (!chain) throw new Error("Episode not in this season/show");

  try {
    await db.update(episodes).set({ access }).where(eq(episodes.id, episodeId));
  } catch (e) {
    // The id and the error's class only — never the driver's message.
    console.error("updateEpisodeAccess failed", {
      episodeId,
      error: e instanceof Error ? e.name : "unknown",
    });
    return { ok: false };
  }

  revalidatePath(`/admin/shows/${showId}/seasons/${seasonId}`);
  revalidatePath(
    `/admin/shows/${showId}/seasons/${seasonId}/episodes/${episodeId}`,
  );
  return { ok: true };
}

// Typed for the one refusal an admin can reach: an episode some choice
// leads to (episode_choices.to_episode_id is ON DELETE RESTRICT, #143). The
// episode page hides the button for such rows; the season page's row has no
// edge data, so its form gets the same rule as a code (#195). `after` says
// where a real delete ends: the episode page LEAVES for the season list (its
// own row is gone — it would re-render into notFound), the season page STAYS
// on revalidatePath alone — a redirect from a server action is a push plus a
// remount of the subtree (Next 16 RedirectBoundary), which would wipe what
// the admin typed into the neighbouring "add episode" form and stack a spare
// history entry on the same URL. The flag is bound by the page, never a
// path from the post; both pages bind all four, so the (prev, formData) pair
// TypedActionForm appends lands past them and is ignored.
export async function deleteEpisode(
  id: string,
  seasonId: string,
  showId: string,
  after: "stay" | "season",
): Promise<AdminFormState> {
  await requireAdmin();
  // Verify the full (episode, season, show) chain before deleting.
  // Form posts could otherwise pass mismatched ids and reach across
  // unrelated shows.
  const [chain] = await db
    .select({ id: episodes.id })
    .from(episodes)
    .innerJoin(seasons, eq(episodes.seasonId, seasons.id))
    .where(
      and(
        eq(episodes.id, id),
        eq(episodes.seasonId, seasonId),
        eq(seasons.showId, showId),
      ),
    )
    .limit(1);
  if (!chain) throw new Error("Episode not in this season/show");
  // Same read the episode page renders its notice from. The RESTRICT FK
  // remains the safety net for a choice saved between this read and the
  // DELETE.
  if (await isChoiceTarget(id)) {
    return { status: "error", code: "episode_is_choice_target" };
  }
  await db.delete(episodes).where(eq(episodes.id, id));
  revalidatePath(`/admin/shows/${showId}/seasons/${seasonId}`);
  if (after === "season") {
    redirect(`/admin/shows/${showId}/seasons/${seasonId}`);
  }
  return { status: "ok" };
}

// ---------- branching video (#143) ----------

// The (episode, season, show) chain check every branching action runs
// first. A mismatch is a forged post crossing shows — an integrity
// failure, thrown like deleteEpisode's, never a typed form error.
async function requireEpisodeChain(
  episodeId: string,
  seasonId: string,
  showId: string,
) {
  const [chain] = await db
    .select({ id: episodes.id })
    .from(episodes)
    .innerJoin(seasons, eq(episodes.seasonId, seasons.id))
    .where(
      and(
        eq(episodes.id, episodeId),
        eq(episodes.seasonId, seasonId),
        eq(seasons.showId, showId),
      ),
    )
    .limit(1);
  if (!chain) throw new Error("Episode not in this season/show");
}

// Every episode of the show with what the branching rules need to know
// about it. Candidates for a choice target / branch parent, and the nodes
// of the publish guard's graph.
async function loadShowEpisodesForBranching(showId: string) {
  return db
    .select({
      id: episodes.id,
      status: episodes.status,
      branchOfEpisodeId: episodes.branchOfEpisodeId,
      forkPromptEn: episodes.forkPromptEn,
      forkPromptEs: episodes.forkPromptEs,
      // The publish guard orders the listed run by these two itself
      // (lib/branching.ts) — there is deliberately no ORDER BY here.
      seasonNumber: seasons.number,
      number: episodes.number,
    })
    .from(episodes)
    .innerJoin(seasons, eq(episodes.seasonId, seasons.id))
    .where(eq(seasons.showId, showId));
}

// The ONE write of a fork: the episode's branching columns plus its whole
// choice set, replaced wholesale in a transaction. Idempotent by
// construction — running it twice with the same values yields the same
// rows (delete-all + insert-all inside one transaction; choice ids are
// not referenced anywhere, so minting new ones is free).
async function writeForkSet(episodeId: string, values: ForkWriteSet) {
  await db.transaction(async (tx) => {
    await tx
      .update(episodes)
      .set({
        branchOfEpisodeId: values.branchOfEpisodeId,
        forkPromptEn: values.forkPromptEn,
        forkPromptEs: values.forkPromptEs,
        forkWindowSeconds: values.forkWindowSeconds,
      })
      .where(eq(episodes.id, episodeId));
    await tx
      .delete(episodeChoices)
      .where(eq(episodeChoices.fromEpisodeId, episodeId));
    if (values.choices.length > 0) {
      await tx.insert(episodeChoices).values(
        values.choices.map((c) => ({
          fromEpisodeId: episodeId,
          toEpisodeId: c.toEpisodeId,
          position: c.position,
          labelEn: c.labelEn,
          labelEs: c.labelEs,
          isDefault: c.isDefault,
        })),
      );
    }
  });
}

function revalidateBranching(showId: string, seasonId: string, episodeId: string) {
  revalidatePath(
    `/admin/shows/${showId}/seasons/${seasonId}/episodes/${episodeId}`,
  );
  revalidatePath(`/admin/shows/${showId}/seasons/${seasonId}`);
}

// Saves the episode page's "Branching" panel: the branch-of parent, the
// fork prompt (es/en), the timer and up to three options. Typed codes
// for everything the owner can get wrong (lib/branching.ts has the rules
// and their tests); the only throw is the chain integrity guard.
//
// It is the ONLY write of a fork (#512). A second action used to remove one
// saved option on the spot; it validated against the SAVED prompt and rows
// while the rest of the panel waited for Save, so swapping an option was
// answered with "remove the question", and — every save minting new choice
// ids — it went on to "remove" rows by ids that no longer existed. Removing
// an option is now local to the panel and written by this save.
export async function upsertEpisodeChoices(
  episodeId: string,
  seasonId: string,
  showId: string,
  _prev: AdminFormState,
  formData: FormData,
): Promise<AdminFormState> {
  await requireAdmin();
  await requireEpisodeChain(episodeId, seasonId, showId);

  const candidates = await loadShowEpisodesForBranching(showId);
  const validated = validateForkDraft(
    episodeId,
    parseForkForm(formData),
    candidates,
  );
  if (!validated.ok) return { status: "error", code: validated.code };

  try {
    await writeForkSet(episodeId, validated.values);
  } catch (e) {
    console.error("upsertEpisodeChoices failed", e);
    return { status: "error", code: "unknown" };
  }

  revalidateBranching(showId, seasonId, episodeId);
  return { status: "ok" };
}

// Publish guard: DFS over everything that can follow an episode — its
// choices and the linear run — from every episode a viewer reaches by
// position (lib/branching.ts:validateBranchGraph).
async function checkBranchGraph(showId: string): Promise<PublishGuardResult> {
  const nodes = await loadShowEpisodesForBranching(showId);
  if (nodes.length === 0) return { ok: true };
  const edges = await db
    .select({
      fromEpisodeId: episodeChoices.fromEpisodeId,
      toEpisodeId: episodeChoices.toEpisodeId,
      position: episodeChoices.position,
    })
    .from(episodeChoices)
    .where(
      inArray(
        episodeChoices.fromEpisodeId,
        nodes.map((n) => n.id),
      ),
    );
  return validateBranchGraph(
    nodes.map((n) => ({
      id: n.id,
      status: n.status,
      branchOfEpisodeId: n.branchOfEpisodeId,
      hasForkPrompt: !!(n.forkPromptEn || n.forkPromptEs),
      seasonNumber: n.seasonNumber,
      number: n.number,
    })),
    edges,
  );
}

// ---------- virtual actors ----------

// Shared validation for the create/update actor forms. Typed error codes
// instead of throws, same as showValues — see the AdminFormState note.
function actorValues(
  formData: FormData,
): { ok: true; values: NewActor } | { ok: false; code: AdminFormErrorCode } {
  const name = str(formData, "name");
  const slug = str(formData, "slug");
  if (!name) return { ok: false, code: "name_required" };
  if (!slug) return { ok: false, code: "slug_required" };
  if (!isValidSlug(slug)) return { ok: false, code: "slug_invalid" };
  return {
    ok: true,
    values: {
      name,
      slug,
      tagline: str(formData, "tagline") || null,
      bio: str(formData, "bio") || null,
      avatarImageUrl: str(formData, "avatarImageUrl") || null,
    },
  };
}

export async function createActor(
  _prev: AdminFormState,
  formData: FormData,
): Promise<AdminFormState> {
  await requireAdmin();

  const parsed = actorValues(formData);
  if (!parsed.ok) return { status: "error", code: parsed.code };

  let createdId: string;
  try {
    const [created] = await db
      .insert(actors)
      .values(parsed.values)
      .returning({ id: actors.id });
    createdId = created.id;
  } catch (e) {
    if (isUniqueViolation(e)) return { status: "error", code: "slug_taken" };
    console.error("createActor failed", e);
    return { status: "error", code: "unknown" };
  }

  revalidatePath("/admin/actors");
  // redirect() throws NEXT_REDIRECT — it must stay outside the try above.
  redirect(`/admin/actors/${createdId}`);
}

export async function updateActor(
  id: string,
  _prev: AdminFormState,
  formData: FormData,
): Promise<AdminFormState> {
  await requireAdmin();

  const parsed = actorValues(formData);
  if (!parsed.ok) return { status: "error", code: parsed.code };

  try {
    // Snapshot the current avatar so a replaced/cleared Blob object gets
    // cleaned up, same as show artwork.
    const [prev] = await db
      .select({ avatarImageUrl: actors.avatarImageUrl })
      .from(actors)
      .where(eq(actors.id, id))
      .limit(1);

    await db.update(actors).set(parsed.values).where(eq(actors.id, id));

    if (prev) {
      await deleteOrphanedBlob(
        prev.avatarImageUrl,
        parsed.values.avatarImageUrl ?? null,
      );
    }
  } catch (e) {
    if (isUniqueViolation(e)) return { status: "error", code: "slug_taken" };
    console.error("updateActor failed", e);
    return { status: "error", code: "unknown" };
  }

  revalidatePath("/admin/actors");
  revalidatePath(`/admin/actors/${id}`);
  return { status: "ok" };
}

// Hard delete (unlike shows' soft delete): an actor carries no playback or
// billing state, and the show_actors FK cascades, so the row disappears
// from every show's cast in the same statement.
export async function deleteActor(id: string) {
  await requireAdmin();
  const [prev] = await db
    .select({ avatarImageUrl: actors.avatarImageUrl })
    .from(actors)
    .where(eq(actors.id, id))
    .limit(1);

  await db.delete(actors).where(eq(actors.id, id));

  if (prev) await deleteOrphanedBlob(prev.avatarImageUrl, null);

  revalidatePath("/admin/actors");
  redirect("/admin/actors");
}

// ---------- show cast (show_actors) ----------

export async function addActorToShow(showId: string, formData: FormData) {
  await requireAdmin();

  const actorId = str(formData, "actorId");
  // Forged-post guard, not a form error (#195): the cast form's <select> is
  // `required` with an empty placeholder option, so the browser never
  // submits without a pick — see the throw registry at the top.
  if (!actorId) throw new Error("Pick an actor to add");

  // Verify both sides exist (the actor select is admin-rendered, but the
  // server can't trust a form post) before linking.
  const [actor] = await db
    .select({ id: actors.id })
    .from(actors)
    .where(eq(actors.id, actorId))
    .limit(1);
  if (!actor) throw new Error("Actor not found");
  const [show] = await db
    .select({ id: shows.id })
    .from(shows)
    .where(and(eq(shows.id, showId), isNull(shows.deletedAt)))
    .limit(1);
  if (!show) throw new Error("Show not found");

  // Append at the end of the current order. max(position)+1 computed in
  // the insert itself so two quick adds can't race to the same slot in a
  // way that breaks anything worse than a tied position (ties are stable:
  // the cast query orders by (position, name)).
  const [{ next }] = await db
    .select({
      next: sql<number>`coalesce(max(${showActors.position}), 0) + 1`,
    })
    .from(showActors)
    .where(eq(showActors.showId, showId));

  await db
    .insert(showActors)
    .values({
      showId,
      actorId,
      characterName: str(formData, "characterName") || null,
      position: next,
    })
    // Already in the cast → keep the existing row (and its character name).
    .onConflictDoNothing();

  revalidatePath(`/admin/shows/${showId}`);
}

// Typed (#512) so the row's form can say "Saved": a void action gave the
// admin no sign that the role had been written. Nothing here can be got
// wrong by typing — any text, or none, is a valid role — so the only error
// is a failed write, reported as `unknown` instead of the masked page.
export async function updateCastCharacter(
  showId: string,
  actorId: string,
  _prev: AdminFormState,
  formData: FormData,
): Promise<AdminFormState> {
  await requireAdmin();
  try {
    await db
      .update(showActors)
      .set({ characterName: str(formData, "characterName") || null })
      .where(
        and(eq(showActors.showId, showId), eq(showActors.actorId, actorId)),
      );
  } catch (e) {
    // Ids and the error's class only — never the driver's message, which
    // quotes the statement's bound values.
    console.error("updateCastCharacter failed", {
      showId,
      actorId,
      error: e instanceof Error ? e.name : "unknown",
    });
    return { status: "error", code: "unknown" };
  }
  revalidatePath(`/admin/shows/${showId}`);
  return { status: "ok" };
}

export async function removeActorFromShow(showId: string, actorId: string) {
  await requireAdmin();
  await db
    .delete(showActors)
    .where(
      and(eq(showActors.showId, showId), eq(showActors.actorId, actorId)),
    );
  revalidatePath(`/admin/shows/${showId}`);
}

// Swap the row with its neighbour in display order. Rewrites BOTH rows'
// positions to dense ranks inside one transaction, so legacy ties/gaps
// self-heal as rows get moved.
export async function moveCastMember(
  showId: string,
  actorId: string,
  direction: "up" | "down",
) {
  await requireAdmin();
  await db.transaction(async (tx) => {
    const cast = await tx
      .select({ actorId: showActors.actorId })
      .from(showActors)
      .innerJoin(actors, eq(showActors.actorId, actors.id))
      .where(eq(showActors.showId, showId))
      .orderBy(asc(showActors.position), asc(actors.name));

    const from = cast.findIndex((c) => c.actorId === actorId);
    if (from === -1) return;
    const to = direction === "up" ? from - 1 : from + 1;
    if (to < 0 || to >= cast.length) return;

    const order = cast.map((c) => c.actorId);
    [order[from], order[to]] = [order[to], order[from]];

    for (let i = 0; i < order.length; i++) {
      await tx
        .update(showActors)
        .set({ position: i + 1 })
        .where(
          and(
            eq(showActors.showId, showId),
            eq(showActors.actorId, order[i]),
          ),
        );
    }
  });
  revalidatePath(`/admin/shows/${showId}`);
}

// ---------- Mux ----------
//
// The video of an episode (#542). Replacing the video of a PLAYABLE episode
// (ready, with a playback id) never takes it off the site: the upload is
// recorded as the row's pending replacement when it is CREATED, the old
// asset keeps playing while Mux transcodes the new one, and the row switches
// in one write once it is ready — the webhook's or, when that was missed,
// the one settleKnownAsset makes. An episode with nothing playable keeps the
// pre-#542 path. Every write is one conditional statement in
// lib/episode-asset.ts; these actions only read, ask Mux, and pick one.
//
// None of them throws for anything an admin can cause: a Mux or database
// failure is a typed result the widget turns into its own copy (production
// masks a thrown message). createMuxUpload's forged-id throw is the one
// left, in the registry above.

// How long the direct-upload URL stays usable. See the note at the call site.
const MUX_UPLOAD_TIMEOUT_SECONDS = 86_400; // 24 hours

export type CreateMuxUploadResult =
  | { ok: true; uploadUrl: string; uploadId: string; replacing: boolean }
  | {
      ok: false;
      code: "mux_unavailable" | "replacement_in_progress" | "start_failed";
    };

// A Mux failure — the API answering 4xx/5xx (an account limit, an outage),
// missing credentials, a response with no URL — comes back as a code the
// widget turns into its own copy (#512). It used to be thrown, and
// production masks a thrown server-action message: the editor read
// "Minified React error #441" where «Не удалось начать загрузку» was meant.
//
// On a playable row (#542) the new upload is recorded as the pending
// replacement before its URL is handed out — a short clip can be ready
// before the browser reports the end of its upload, and only a recorded
// upload is recognised as the replacement. While a replacement is already
// transcoding (R·P) a second upload is refused before Mux is asked for
// anything; the admin waits for it or discards it. Nothing is cleared here:
// the old video stays live whatever happens to the new one, and an
// abandoned upload only leaves a pending marker that reconcile clears.
export async function createMuxUpload(
  episodeId: string,
): Promise<CreateMuxUploadResult> {
  await requireAdmin();
  if (!isUuid(episodeId)) throw new Error("Episode not found");

  let row: EpisodeAssetRow | null;
  try {
    row = await loadEpisodeAsset(db, episodeId);
  } catch (e) {
    logFailure("createMuxUpload: episode read failed", episodeId, e);
    return { ok: false, code: "start_failed" };
  }
  if (!row) throw new Error("Episode not found");
  if (replacementState(row) === "processing") {
    return { ok: false, code: "replacement_in_progress" };
  }

  // Scope the upload URL's CORS to our origin so a leaked URL can't be used
  // from someone else's page. Falls back to `*` only in local dev where
  // NEXT_PUBLIC_APP_URL might not be set.
  const corsOrigin = process.env.NEXT_PUBLIC_APP_URL ?? "*";

  let upload: { id: string; url?: string };
  try {
    upload = await getMux().video.uploads.create({
      cors_origin: corsOrigin,
      // Mux defaults this URL to ONE HOUR, and every direct upload this app has
      // ever created carries that default — the account is full of our own
      // `timed_out` uploads (issue #130). An hour does not cover a multi-gigabyte
      // master on an editor's uplink: 8 GB at 5 Mbit/s is ~3.5 hours. A day does,
      // and 86400 is known-good on this account. Not longer: the URL is an access
      // secret, and upchunk's progress lives only in the tab's memory anyway, so
      // nothing survives to use a week-long window.
      timeout: MUX_UPLOAD_TIMEOUT_SECONDS,
      new_asset_settings: {
        // Signed playback IDs enforce the JWT issued by /api/playback-token.
        // Existing public assets still play without one — they'd need to be
        // re-uploaded (or have signed playback IDs added via the Mux API).
        playback_policies: ["signed"],
        passthrough: episodeId,
        // 4K (#537). A ceiling, not a target: a 1080p file is stored and
        // billed at 1080p (`resolution_tier`); only a real 4K master lands at
        // 2160p. Unconditional: only this action creates matio's assets, and
        // the per-viewer cap lives in the playback JWT (lib/mux-token.ts).
        // `video_quality` stays the environment default.
        max_resolution_tier: "2160p",
      },
    });
  } catch (e) {
    logFailure("createMuxUpload: Mux refused the upload", episodeId, e);
    return { ok: false, code: "mux_unavailable" };
  }

  if (!upload.url) {
    console.error("createMuxUpload: Mux returned no upload URL", { episodeId });
    return { ok: false, code: "mux_unavailable" };
  }
  const minted = { ok: true as const, uploadUrl: upload.url, uploadId: upload.id };

  // Nothing to protect: the legacy path. The row is changed only once the
  // bytes are in Mux (markEpisodeReprocessing), so a cancelled upload
  // strands nothing.
  if (!isPlayable(row)) return { ...minted, replacing: false };

  try {
    if (await startReplacement(db, episodeId, upload.id)) {
      return { ...minted, replacing: true };
    }
    // Refused: another tab's replacement got to R·P between the read and
    // this write (the write is conditional on it) — or the row stopped
    // being playable, which leaves the legacy path.
    const fresh = await loadEpisodeAsset(db, episodeId);
    if (fresh && replacementState(fresh) === "processing") {
      return { ok: false, code: "replacement_in_progress" };
    }
    return { ...minted, replacing: false };
  } catch (e) {
    // The upload was not recorded: its asset would not be recognised as
    // the replacement, so its URL is not handed out.
    logFailure("createMuxUpload: replacement not recorded", episodeId, e);
    return { ok: false, code: "start_failed" };
  }
}

// The episode id, the error's class and Mux's HTTP status — never the
// message or a body, which can echo what was sent.
function logFailure(what: string, episodeId: string, e: unknown) {
  console.error(what, {
    episodeId,
    error: e instanceof Error ? e.name : "unknown",
    status:
      typeof e === "object" && e !== null && "status" in e
        ? (e as { status?: unknown }).status
        : undefined,
  });
}

export type MarkReprocessingResult =
  | {
      ok: true;
      /** The upload is (or was) a replacement of a playable video — the
       *  widget reads the pending columns, not the status. */
      replacing: boolean;
      /** A newer upload took the pending slot: this one will never go live. */
      superseded?: true;
      /** Mux could not be asked about the upload — the row was marked from
       *  what the database knew; the widget says so at once. */
      unconfirmed?: true;
      /** Set when the upload was ADOPTED as a replacement (the row became
       *  playable during it): the live video it replaces. The widget
       *  started the upload on a row with no video, so without these it
       *  would read that live video as the new one. */
      liveAssetId?: string | null;
      liveDurationSeconds?: number | null;
    }
  | { ok: false };

// The asset Mux made out of a finished direct upload — BEST EFFORT. The
// upload record gains its `asset_id` only once Mux has moved it to
// `asset_created`, which is asynchronous: right after the browser's last
// chunk it is often not there yet (the `video.asset.created` webhook fills
// it in then). The upload id comes from the browser, so it is trusted only
// when the upload was minted for THIS episode — the passthrough stance of
// the webhook. Bounded on the request itself — the client's defaults (60s ×
// 3 attempts) would hold the widget at 100% for minutes, or outlive the
// function, before the fallback write ran.
const MUX_LOOKUP_OPTIONS = { timeout: 5_000, maxRetries: 0 } as const;

type UploadLookup =
  | { kind: "asset"; assetId: string }
  | { kind: "none" }
  | { kind: "failed" };

async function assetOfUpload(
  uploadId: string,
  episodeId: string,
): Promise<UploadLookup> {
  try {
    const upload = await getMux().video.uploads.retrieve(
      uploadId,
      MUX_LOOKUP_OPTIONS,
    );
    if (upload.new_asset_settings?.passthrough !== episodeId) return { kind: "none" };
    return upload.asset_id
      ? { kind: "asset", assetId: upload.asset_id }
      : { kind: "none" };
  } catch (e) {
    logFailure("markEpisodeReprocessing: upload lookup failed", episodeId, e);
    return { kind: "failed" };
  }
}

// Called by the admin upload widget once `@mux/upchunk` fires its
// `success` event — the bytes are in Mux and it will (eventually)
// transcode. `replacing` is what createMuxUpload answered this tab.
//
// A replacement (the row's pending upload is this one): the asset Mux made
// is recorded, and if it has already settled — a short clip can be ready
// before this runs — the row is switched (or the replacement failed) here
// and now, the same writes the webhook makes. Nothing about the live video
// changes otherwise.
//
// The legacy path (nothing playable): (processing, asset) MEANS transcoding
// (#512) — only ever the ASSET id, never the upload id — and an asset that
// is already ready or errored is written as such (the webhook refused it,
// the row still naming the previous asset). None of these writes touches a
// row that has meanwhile become playable: if it did, the upload is adopted
// as its replacement (only when this tab did not already start one).
//
// refresh() on every ok answer: the action runs from the episode page, and
// without it the page keeps its props — the widget would go on reading the
// state from before the upload.
export async function markEpisodeReprocessing(
  episodeId: string,
  uploadId: string,
  replacing = false,
): Promise<MarkReprocessingResult> {
  await requireAdmin();
  if (!isUuid(episodeId) || typeof uploadId !== "string" || uploadId === "") {
    return { ok: false };
  }
  try {
    const row = await loadEpisodeAsset(db, episodeId);
    if (!row) return { ok: false };
    const result = await markUpload(row, uploadId, replacing === true);
    refresh();
    return result;
  } catch (e) {
    console.error("markEpisodeReprocessing failed", {
      episodeId,
      error: e instanceof Error ? e.name : "unknown",
    });
    return { ok: false };
  }
}

type MarkAnswer = Extract<MarkReprocessingResult, { ok: true }>;

async function markUpload(
  row: EpisodeAssetRow,
  uploadId: string,
  replacing: boolean,
): Promise<MarkAnswer> {
  if (row.muxPendingUploadId === uploadId) return settleOwnUpload(row, uploadId);
  if (row.muxPendingUploadId !== null) {
    return { ok: true, replacing: true, superseded: true };
  }
  if (isPlayable(row)) return markOnPlayable(row, uploadId, replacing);
  return markLegacy(row, uploadId, replacing);
}

// The row's pending upload is this one: record its asset (if Mux has made
// it) and settle it if it already has.
async function settleOwnUpload(row: EpisodeAssetRow, uploadId: string): Promise<MarkAnswer> {
  const lookup = await assetOfUpload(uploadId, row.id);
  if (lookup.kind === "asset") {
    await settleKnownAsset(db, getMux(), row, uploadId, lookup.assetId);
  }
  return { ok: true, replacing: true };
}

// A playable row with nothing pending.
async function markOnPlayable(
  row: EpisodeAssetRow,
  uploadId: string,
  replacing: boolean,
): Promise<MarkAnswer> {
  const lookup = await assetOfUpload(uploadId, row.id);
  if (
    lookup.kind === "asset" &&
    (lookup.assetId === row.muxAssetId || lookup.assetId === row.muxPendingAssetId)
  ) {
    // Already settled: live (a short clip promoted before this ran, or a
    // first video readied during the upload), or failed (R·F). No write.
    return { ok: true, replacing: lookup.assetId !== row.muxAssetId };
  }
  if (!replacing && (await adoptReplacementQuery(db, row.id, uploadId)).length > 0) {
    // The row became playable during THIS upload (its first video was
    // readied meanwhile), so the upload was never recorded: adopt it.
    // Asked about AFTER the write — the null lookup above is exactly the
    // case where its asset may only now exist.
    const adopted = await loadEpisodeAsset(db, row.id);
    if (adopted) {
      // Read before settling: a ready asset is promoted inside it.
      const live = { liveAssetId: adopted.muxAssetId, liveDurationSeconds: adopted.durationSeconds };
      return { ...(await settleOwnUpload(adopted, uploadId)), ...live };
    }
    return { ok: true, replacing: true };
  }
  // This tab started a replacement whose slot has since been cleared or
  // taken — discarded, given up on, or another upload adopted.
  return { ok: true, replacing: true, superseded: true };
}

// Nothing playable: the pre-#542 mark, made conditional.
async function markLegacy(
  row: EpisodeAssetRow,
  uploadId: string,
  replacing: boolean,
): Promise<MarkAnswer> {
  const lookup = await assetOfUpload(uploadId, row.id);
  let unconfirmed = lookup.kind === "failed";
  let updated: boolean;
  if (lookup.kind === "asset") {
    const assetId = lookup.assetId;
    let asset: MuxAssetLike | null;
    try {
      asset = await getMux().video.assets.retrieve(assetId, MUX_LOOKUP_OPTIONS);
    } catch (e) {
      logFailure("markEpisodeReprocessing: asset lookup failed", row.id, e);
      asset = null;
      unconfirmed = true;
    }
    const ev = asset ? toAssetEvent(asset) : null;
    if (asset?.status === "ready" && ev && isPlayableEvent(ev)) {
      // Ready before this ran, refused by the webhook (the row still named
      // its previous asset).
      // One transaction, as in applyLegacyReady: a ready write committed
      // without its stamp would read 'ready' on the retry and never stamp.
      updated = await db.transaction(async (tx) => {
        const u = (await markLegacyReadyQuery(tx, row.id, ev)).length > 0;
        if (stampsRelease(row, u)) await stampReleaseQuery(tx, row.id);
        return u;
      });
    } else if (asset?.status === "errored") {
      updated = (await markLegacyErroredQuery(db, row.id, assetId)).length > 0;
    } else {
      updated = (await markLegacyProcessingQuery(db, row.id, assetId)).length > 0;
    }
  } else {
    updated = (await markLegacyProcessingQuery(db, row.id, null)).length > 0;
  }

  if (!updated && !replacing) {
    // Refused: the row is playable by now (a fast ready of this very asset,
    // or of an earlier upload's) — the playable path decides, once.
    const fresh = await loadEpisodeAsset(db, row.id);
    if (fresh && isPlayable(fresh) && fresh.muxPendingUploadId === null) {
      return markOnPlayable(fresh, uploadId, false);
    }
  }
  return unconfirmed
    ? { ok: true, replacing: false, unconfirmed: true }
    : { ok: true, replacing: false };
}

export type DiscardPendingVersionResult =
  | { ok: true; outcome: "discarded" | "promoted" }
  | { ok: false; code: "stale" | "failed" };

// «Отменить новую версию» (R·P) / «Скрыть» (R·F): drop the pending
// replacement the admin was SHOWN — never a newer one a stale page cannot
// know about. The live video is untouched and nothing is deleted at Mux
// (docs/registry.md: superseded assets). When the replacement went live
// first, that is the answer.
export async function discardPendingVersion(
  episodeId: string,
  shownPendingAssetId: string,
): Promise<DiscardPendingVersionResult> {
  await requireAdmin();
  if (
    !isUuid(episodeId) ||
    typeof shownPendingAssetId !== "string" ||
    shownPendingAssetId === ""
  ) {
    return { ok: false, code: "failed" };
  }
  try {
    if ((await discardPendingQuery(db, episodeId, shownPendingAssetId)).length > 0) {
      console.log("mux: replacement discarded", {
        episodeId,
        assetId: shownPendingAssetId,
      });
      refresh();
      return { ok: true, outcome: "discarded" };
    }
    const fresh = await loadEpisodeAsset(db, episodeId);
    refresh();
    return fresh?.muxAssetId === shownPendingAssetId
      ? { ok: true, outcome: "promoted" }
      : { ok: false, code: "stale" };
  } catch (e) {
    logFailure("discardPendingVersion failed", episodeId, e);
    return { ok: false, code: "failed" };
  }
}

export type ReconcilePendingVersionResult =
  | {
      ok: true;
      outcome:
        | "promoted"
        | "failed"
        | "processing"
        | "uploading"
        | "cleared"
        | "nothing";
    }
  | { ok: false; code: "mux_unavailable" | "failed" };

const ABANDONED_UPLOAD_STATUSES = new Set(["errored", "cancelled", "timed_out"]);

// «Проверить в Mux»: the way out when the webhook that would settle a
// pending replacement was lost (or Mux gave up after 24 h of retries). Asks
// Mux about the pending upload / asset by the ids on the row — never lists
// the shared account — and makes the same writes the webhook would.
// Idempotent: on a settled row it answers what it finds.
export async function reconcilePendingVersion(
  episodeId: string,
): Promise<ReconcilePendingVersionResult> {
  await requireAdmin();
  if (!isUuid(episodeId)) return { ok: false, code: "failed" };
  try {
    const result = await reconcileRow(episodeId);
    refresh();
    return result;
  } catch (e) {
    logFailure("reconcilePendingVersion failed", episodeId, e);
    return { ok: false, code: "failed" };
  }
}

async function reconcileRow(episodeId: string): Promise<ReconcilePendingVersionResult> {
  const row = await loadEpisodeAsset(db, episodeId);
  if (!row) return { ok: false, code: "failed" };
  const state = replacementState(row);
  const pendingUpload = row.muxPendingUploadId;

  if (state === "processing" && pendingUpload && row.muxPendingAssetId) {
    return settled(
      await settleKnownAsset(db, getMux(), row, pendingUpload, row.muxPendingAssetId),
    );
  }
  if (state !== "uploading" || !pendingUpload) return { ok: true, outcome: "nothing" };

  let upload: { status?: string; asset_id?: string };
  try {
    upload = await getMux().video.uploads.retrieve(pendingUpload, MUX_LOOKUP_OPTIONS);
  } catch (e) {
    logFailure("reconcilePendingVersion: upload lookup failed", episodeId, e);
    return { ok: false, code: "mux_unavailable" };
  }
  if (upload.asset_id) {
    return settled(
      await settleKnownAsset(db, getMux(), row, pendingUpload, upload.asset_id),
    );
  }
  if (upload.status && ABANDONED_UPLOAD_STATUSES.has(upload.status)) {
    const cleared = (await clearAbandonedUploadQuery(db, episodeId, pendingUpload)).length > 0;
    return { ok: true, outcome: cleared ? "cleared" : "nothing" };
  }
  return { ok: true, outcome: "uploading" };
}

function settled(outcome: SettleOutcome): ReconcilePendingVersionResult {
  return outcome === "unavailable"
    ? { ok: false, code: "mux_unavailable" }
    : { ok: true, outcome };
}
