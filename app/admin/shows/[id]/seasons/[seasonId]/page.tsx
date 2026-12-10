import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import { episodes, seasons, shows } from "@/db/schema";
import { EpisodeAccessSelect } from "@/components/admin/access-select";
import { AddEpisodeForm } from "@/components/admin/add-episode-form";
import { ConfirmDeleteButton } from "@/components/admin/confirm-delete-button";
import { FormSubmitButton } from "@/components/admin/form-submit-button";
import { TypedActionForm } from "@/components/admin/typed-action-form";
import {
  AdminPageHeader,
  Badge,
  EmptyState,
  EpisodeReplacementBadgeView,
  Field,
  Panel,
  QualityBadgeView,
  adminButton,
  episodeVideoState,
} from "@/components/admin/ui";
import { EpisodeStatusBadge } from "@/components/admin/ui-server";
import { Input } from "@/components/ui/input";
import {
  ADMIN_NUMBER_MAX,
  nextEpisodeNumber,
  replacementState,
} from "@/lib/admin-episodes";
import { formatClock } from "@/lib/admin-format";
import { branchesLeftBehind, countEpisodes } from "@/lib/admin-shows";
import { BRANCH_NUMBER_FLOOR } from "@/lib/branching";
import { getAdminDict } from "@/lib/i18n/admin-server";
import { isUuid } from "@/lib/is-uuid";
import { muxThumbnailUrl } from "@/lib/mux-token";
import {
  createEpisode,
  deleteEpisode,
  updateEpisodeAccess,
  updateSeason,
} from "@/app/admin/actions";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getAdminDict();
  return { title: t.pageTitle.season };
}

export default async function SeasonPage({
  params,
}: {
  params: Promise<{ id: string; seasonId: string }>;
}) {
  const { id, seasonId } = await params;
  // A mistyped or truncated link: `uuid = 'garbage'` is a 22P02 in
  // Postgres — the error page with a digest — where the admin's 404 is
  // meant. Checked before any read.
  if (!isUuid(id) || !isUuid(seasonId)) notFound();
  const { t } = await getAdminDict();

  const [show] = await db
    .select()
    .from(shows)
    .where(and(eq(shows.id, id), isNull(shows.deletedAt)))
    .limit(1);
  if (!show) notFound();

  const [season] = await db
    .select()
    .from(seasons)
    .where(and(eq(seasons.id, seasonId), eq(seasons.showId, show.id)))
    .limit(1);
  if (!season) notFound();

  const seasonEpisodes = await db
    .select({
      id: episodes.id,
      number: episodes.number,
      title: episodes.title,
      description: episodes.description,
      status: episodes.status,
      access: episodes.access,
      durationSeconds: episodes.durationSeconds,
      muxAssetId: episodes.muxAssetId,
      muxPlaybackId: episodes.muxPlaybackId,
      muxPlaybackPolicy: episodes.muxPlaybackPolicy,
      // The replacement in flight and the live quality (#542).
      muxPendingUploadId: episodes.muxPendingUploadId,
      muxPendingAssetId: episodes.muxPendingAssetId,
      muxResolutionTier: episodes.muxResolutionTier,
      branchOfEpisodeId: episodes.branchOfEpisodeId,
    })
    .from(episodes)
    .where(eq(episodes.seasonId, season.id))
    .orderBy(asc(episodes.number));

  // Branches of this season's episodes, wherever they are stored (a fork's
  // branch may sit in another season): deleting a parent leaves each one
  // behind as an ordinary listed episode (SET NULL), and its delete dialog
  // says how many.
  const branchRows =
    seasonEpisodes.length === 0
      ? []
      : await db
          .select({ id: episodes.id, branchOfEpisodeId: episodes.branchOfEpisodeId })
          .from(episodes)
          .where(
            inArray(
              episodes.branchOfEpisodeId,
              seasonEpisodes.map((e) => e.id),
            ),
          );

  const seasonHref = `/admin/shows/${show.id}/seasons/${season.id}`;
  // Branch badge (#143): "branch of E3" when the parent sits in this season,
  // a bare "branch" otherwise (cross-season parents are legal, just rare).
  const numberById = new Map(seasonEpisodes.map((e) => [e.id, e.number]));
  const replacementLabels = {
    uploading: t.adminUi.replacementUploading,
    processing: t.adminUi.replacementProcessing,
    failed: t.adminUi.replacementFailed,
  };
  const qualityLabels = { unknown: t.adminUi.qualityUnknown };

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <AdminPageHeader
        crumbs={[
          { label: t.nav.shows, href: "/admin" },
          { label: show.title, href: `/admin/shows/${show.id}` },
        ]}
        crumbsLabel={t.adminUi.breadcrumbs}
        kicker={t.season.seasonN(season.number)}
        title={season.title ? season.title : t.season.seasonN(season.number)}
        subtitle={t.showEdit.seasonSummary(countEpisodes(seasonEpisodes))}
      />

      <Panel
        kicker={t.season.panelKickerContent}
        title={t.season.panelTitleEpisodes}
        right={
          <span className="font-mono text-xs text-cream/60">
            {seasonEpisodes.length}
          </span>
        }
      >
        {seasonEpisodes.length === 0 ? (
          <EmptyState
            title={t.season.emptyEpisodesTitle}
            hint={t.season.emptyEpisodesHint}
          />
        ) : (
          <>
            {/* The select in each row changes who can watch, at once. Said
                here, once, with what each tier means — the select itself
                has no room for it. */}
            <p className="mb-3 text-xs leading-relaxed text-cream/65">
              {t.season.accessHint} {t.accessSelect.whoCanWatchHint}
            </p>
            <ul className="space-y-2">
              {seasonEpisodes.map((episode) => {
                const editHref = `${seasonHref}/episodes/${episode.id}`;
                const duration = formatClock(episode.durationSeconds);
                let thumb: string | null = null;
                if (episode.status === "ready" && episode.muxPlaybackId) {
                  try {
                    thumb = muxThumbnailUrl(
                      episode.muxPlaybackId,
                      episode.muxPlaybackPolicy,
                      { width: 160, height: 90 },
                    );
                  } catch {
                    thumb = null;
                  }
                }
                return (
                  <li
                    key={episode.id}
                    className="relative flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-white/[0.08] bg-white/[0.02] p-3 transition-colors hover:border-white/15 hover:bg-white/[0.04]"
                  >
                    {/* Thumbnail (16:9) — raw <img>: signed Mux URL, can't
                        pass next/image remotePatterns at request time. */}
                    <div className="relative aspect-video w-28 shrink-0 overflow-hidden rounded-md border border-white/10 bg-black/40">
                      {thumb ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={thumb}
                          alt=""
                          aria-hidden
                          className="absolute inset-0 h-full w-full object-cover"
                        />
                      ) : (
                        <div
                          aria-hidden
                          className="absolute inset-0 flex items-center justify-center font-mono text-sm font-bold text-cream/55"
                        >
                          E{episode.number}
                        </div>
                      )}
                    </div>

                    {/* Number, state, length — then the title on its own
                        line, WRAPPING: it used to share a 200px cell with
                        three controls and ellipsize. */}
                    <div className="min-w-48 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="font-mono text-xs text-cream/65">
                          E{episode.number}
                        </span>
                        <EpisodeStatusBadge
                          state={episodeVideoState(
                            episode.status,
                            !!episode.muxAssetId,
                          )}
                        />
                        {/* The quality the site serves (#542), and a new
                            version in flight — the live one is untouched. */}
                        {episode.status === "ready" && episode.muxPlaybackId ? (
                          <span title={t.adminUi.qualityLabel}>
                            <QualityBadgeView
                              tier={episode.muxResolutionTier}
                              labels={qualityLabels}
                            />
                          </span>
                        ) : null}
                        <EpisodeReplacementBadgeView
                          state={replacementState(episode)}
                          labels={replacementLabels}
                        />
                        {episode.branchOfEpisodeId ? (
                          <Badge tone="gold">
                            {numberById.has(episode.branchOfEpisodeId)
                              ? t.fork.branchOfBadge(
                                  numberById.get(episode.branchOfEpisodeId)!,
                                )
                              : t.fork.branchBadge}
                          </Badge>
                        ) : null}
                        {duration ? (
                          <span className="font-mono text-xs text-cream/65">
                            {duration}
                          </span>
                        ) : null}
                      </div>
                      {/* The whole row opens the episode: the link's ::after
                          covers it, the controls on the right sit above. */}
                      <Link
                        href={editHref}
                        className="mt-1 block break-words rounded-sm text-sm font-bold text-cream after:absolute after:inset-0 hover:text-gold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70"
                      >
                        {episode.title}
                      </Link>
                      {episode.description ? (
                        <p className="mt-1 line-clamp-2 text-xs text-cream/65">
                          {episode.description}
                        </p>
                      ) : null}
                    </div>

                    {/* Delete is LAST — the far end of the row, behind a
                        dialog that names the episode. */}
                    <div className="relative z-10 ml-auto flex flex-wrap items-start justify-end gap-2">
                      <EpisodeAccessSelect
                        value={episode.access}
                        onChange={updateEpisodeAccess.bind(
                          null,
                          episode.id,
                          season.id,
                          show.id,
                        )}
                        label={t.accessSelect.rowAria(episode.number)}
                      />
                      <Link
                        href={editHref}
                        aria-label={t.season.episodeLinkAria(
                          episode.number,
                          episode.title,
                        )}
                        className={`${adminButton({ variant: "secondary", size: "sm" })} h-9`}
                      >
                        {t.season.edit}
                      </Link>
                      {/* The row knows nothing about choice edges; a target
                          of someone's fork answers with a code shown right
                          here instead of the masked generic page (#195).
                          "stay": the list refreshes in place — a redirect
                          would remount the page and wipe the add-episode
                          form below. The refusal sits ABOVE the button, in a
                          column of its own width: inside the old one-line
                          cell it squeezed the title to nothing. */}
                      <TypedActionForm
                        action={deleteEpisode.bind(
                          null,
                          episode.id,
                          season.id,
                          show.id,
                          "stay",
                        )}
                        className="flex max-w-xs flex-col items-end gap-1.5"
                      >
                        <ConfirmDeleteButton
                          title={t.season.deleteEpisodeTitle(episode.number)}
                          message={t.season.deleteEpisodeConfirm(
                            episode.number,
                            episode.title,
                            branchesLeftBehind([episode], branchRows),
                          )}
                        >
                          {t.season.delete}
                        </ConfirmDeleteButton>
                      </TypedActionForm>
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}

        <div className="mt-5 border-t border-white/[0.06] pt-5">
          <AddEpisodeForm
            action={createEpisode.bind(null, season.id, show.id)}
            nextNumber={nextEpisodeNumber(seasonEpisodes)}
            branchFloor={BRANCH_NUMBER_FLOOR}
          />
        </div>
      </Panel>

      {/* The season itself. Until this form existed a typo in the title
          could only be fixed by deleting the season with all its episodes. */}
      <Panel
        kicker={t.season.editKicker}
        title={t.season.editTitle}
        hint={t.season.editHint}
      >
        <TypedActionForm
          action={updateSeason.bind(null, season.id, show.id)}
          className="space-y-4"
          savedLabel={t.formSubmit.saved}
        >
          <div className="grid gap-4 sm:grid-cols-[130px_1fr]">
            <Field
              label={t.season.seasonNumberLabel}
              htmlFor="season-number"
              required
            >
              <Input
                id="season-number"
                name="number"
                type="number"
                min={1}
                max={ADMIN_NUMBER_MAX}
                defaultValue={season.number}
                required
                className="text-center"
              />
            </Field>
            <Field label={t.season.seasonTitleLabel} htmlFor="season-title">
              <Input
                id="season-title"
                name="title"
                defaultValue={season.title ?? ""}
                placeholder={t.season.seasonTitlePlaceholder}
              />
            </Field>
          </div>
          <div className="flex justify-end">
            <FormSubmitButton variant="secondary" icon="check">
              {t.season.saveSeason}
            </FormSubmitButton>
          </div>
        </TypedActionForm>
      </Panel>
    </div>
  );
}
