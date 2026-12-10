import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { and, asc, eq, isNull, ne } from "drizzle-orm";
import { db } from "@/db";
import { episodeChoices, episodes, seasons, shows } from "@/db/schema";
import { Icon } from "@/components/site/icon";
import { ConfirmDeleteButton } from "@/components/admin/confirm-delete-button";
import { ForkPanel } from "@/components/admin/fork-panel";
import { FormSubmitButton } from "@/components/admin/form-submit-button";
import { IntroRangeFields } from "@/components/admin/intro-range-fields";
import { UploadWidget } from "@/components/admin/upload-widget";
import {
  AdminPageHeader,
  Badge,
  EpisodeReplacementBadgeView,
  Field,
  Panel,
  QualityBadgeView,
  adminButton,
  episodeVideoState,
} from "@/components/admin/ui";
import {
  DangerPanel,
  EpisodeStatusBadge,
} from "@/components/admin/ui-server";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { AccessFormSelect } from "@/components/admin/access-select";
import {
  ADMIN_NUMBER_MAX,
  episodeNeighbours,
  episodeOnSite,
  replacementState,
  resolutionLabelKey,
} from "@/lib/admin-episodes";
import { formatClock } from "@/lib/admin-format";
import { isChoiceTarget } from "@/lib/branching-db";
import { isUuid } from "@/lib/is-uuid";
import { muxThumbnailUrl } from "@/lib/mux-token";
import {
  createMuxUpload,
  deleteEpisode,
  discardPendingVersion,
  markEpisodeReprocessing,
  reconcilePendingVersion,
  updateEpisode,
  upsertEpisodeChoices,
} from "@/app/admin/actions";
import { TypedActionForm } from "@/components/admin/typed-action-form";
import { getAdminDict } from "@/lib/i18n/admin-server";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getAdminDict();
  return { title: t.pageTitle.episode };
}

export default async function EditEpisodePage({
  params,
}: {
  params: Promise<{ id: string; seasonId: string; episodeId: string }>;
}) {
  const { id, seasonId, episodeId } = await params;
  // A mistyped or truncated link is the admin's 404, not a 22P02 from
  // Postgres rendered as the error page. Checked before any read.
  if (!isUuid(id) || !isUuid(seasonId) || !isUuid(episodeId)) notFound();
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

  const [episode] = await db
    .select({
      id: episodes.id,
      number: episodes.number,
      title: episodes.title,
      description: episodes.description,
      durationSeconds: episodes.durationSeconds,
      muxAssetId: episodes.muxAssetId,
      muxPlaybackId: episodes.muxPlaybackId,
      muxPlaybackPolicy: episodes.muxPlaybackPolicy,
      // The replacement in flight and the live quality (#542).
      muxPendingUploadId: episodes.muxPendingUploadId,
      muxPendingAssetId: episodes.muxPendingAssetId,
      muxResolutionTier: episodes.muxResolutionTier,
      status: episodes.status,
      access: episodes.access,
      introStartSeconds: episodes.introStartSeconds,
      introEndSeconds: episodes.introEndSeconds,
      branchOfEpisodeId: episodes.branchOfEpisodeId,
      forkPromptEn: episodes.forkPromptEn,
      forkPromptEs: episodes.forkPromptEs,
      forkWindowSeconds: episodes.forkWindowSeconds,
    })
    .from(episodes)
    .where(and(eq(episodes.id, episodeId), eq(episodes.seasonId, season.id)))
    .limit(1);
  if (!episode) notFound();

  // Branching (#143): the panel's candidates (every other episode of the
  // show), this episode's saved options, and whether some OTHER episode's
  // choice points here — in which case the RESTRICT FK would refuse a
  // delete, so the page says so up front. The same read backs
  // deleteEpisode's typed refusal (#195), so page and action cannot drift.
  // The candidates carry their season, so previous / next come out of this
  // same read instead of a query of their own.
  const [otherEpisodes, savedChoices, pointedAt] = await Promise.all([
    db
      .select({
        id: episodes.id,
        seasonId: episodes.seasonId,
        number: episodes.number,
        title: episodes.title,
        status: episodes.status,
        branchOfEpisodeId: episodes.branchOfEpisodeId,
      })
      .from(episodes)
      .innerJoin(seasons, eq(episodes.seasonId, seasons.id))
      .where(and(eq(seasons.showId, show.id), ne(episodes.id, episode.id)))
      .orderBy(asc(seasons.number), asc(episodes.number)),
    db
      .select({
        toEpisodeId: episodeChoices.toEpisodeId,
        labelEn: episodeChoices.labelEn,
        labelEs: episodeChoices.labelEs,
        isDefault: episodeChoices.isDefault,
      })
      .from(episodeChoices)
      .where(eq(episodeChoices.fromEpisodeId, episode.id))
      .orderBy(asc(episodeChoices.position)),
    isChoiceTarget(episode.id),
  ]);
  const parent = episode.branchOfEpisodeId
    ? otherEpisodes.find((e) => e.id === episode.branchOfEpisodeId)
    : undefined;
  // A fork parent's branches outlive its delete (SET NULL) as ordinary
  // listed episodes; the delete copy says how many.
  const branchCount = otherEpisodes.filter(
    (e) => e.branchOfEpisodeId === episode.id,
  ).length;

  const seasonHref = `/admin/shows/${show.id}/seasons/${season.id}`;
  const { prev, next } = episodeNeighbours(
    [...otherEpisodes.filter((e) => e.seasonId === season.id), episode],
    episode.id,
  );
  const onSite = episodeOnSite(show, episode);
  const videoState = episodeVideoState(episode.status, !!episode.muxAssetId);
  const replacement = replacementState(episode);
  const replacementLabels = {
    uploading: t.adminUi.replacementUploading,
    processing: t.adminUi.replacementProcessing,
    failed: t.adminUi.replacementFailed,
  };
  const duration = formatClock(episode.durationSeconds);

  let previewThumb: string | null = null;
  if (episode.status === "ready" && episode.muxPlaybackId) {
    try {
      previewThumb = muxThumbnailUrl(
        episode.muxPlaybackId,
        episode.muxPlaybackPolicy,
        { width: 640, height: 360 },
      );
    } catch {
      previewThumb = null;
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <AdminPageHeader
        crumbs={[
          { label: t.nav.shows, href: "/admin" },
          { label: show.title, href: `/admin/shows/${show.id}` },
          { label: t.season.seasonN(season.number), href: seasonHref },
        ]}
        crumbsLabel={t.adminUi.breadcrumbs}
        kicker={t.episode.kickerSeasonEpisode(season.number, episode.number)}
        title={episode.title}
        pills={
          <>
            <EpisodeStatusBadge state={videoState} />
            <EpisodeReplacementBadgeView
              state={replacement}
              labels={replacementLabels}
            />
            {episode.branchOfEpisodeId ? (
              <Badge tone="gold">
                {parent
                  ? t.fork.branchOfBadge(parent.number)
                  : t.fork.branchBadge}
              </Badge>
            ) : null}
          </>
        }
        // Why there is no "open on site" button, when there is none.
        subtitle={
          onSite.open
            ? undefined
            : onSite.reason === "show_not_published"
              ? t.episode.notOnSiteDraft
              : t.episode.notOnSiteNoVideo
        }
        actions={
          <>
            {prev || next ? (
              <nav
                aria-label={t.episode.neighboursAria}
                className="flex items-center gap-2"
              >
                {prev ? (
                  <Link
                    href={`${seasonHref}/episodes/${prev.id}`}
                    rel="prev"
                    className={adminButton({ variant: "secondary", size: "sm" })}
                  >
                    <Icon name="back" size={14} />
                    {t.episode.neighbourLabel(prev.number)}
                  </Link>
                ) : null}
                {next ? (
                  <Link
                    href={`${seasonHref}/episodes/${next.id}`}
                    rel="next"
                    className={adminButton({ variant: "secondary", size: "sm" })}
                  >
                    {t.episode.neighbourLabel(next.number)}
                    <Icon name="chevron-right" size={14} />
                  </Link>
                ) : null}
              </nav>
            ) : null}
            {onSite.open ? (
              <a
                href={onSite.href}
                target="_blank"
                rel="noopener noreferrer"
                className={adminButton({ variant: "secondary", size: "sm" })}
              >
                {t.showEdit.viewOnSite}
                <span aria-hidden>↗</span>
                <span className="sr-only">({t.showEdit.newTabHint})</span>
              </a>
            ) : null}
          </>
        }
      />

      {/* Video — first: it is what a new episode needs. */}
      <Panel
        kicker={t.episode.videoKicker}
        title={
          videoState === "none" ? t.episode.uploadVideo : t.episode.replaceVideo
        }
        hint={t.episode.videoUploadHint}
      >
        <div className="space-y-5">
          {/* Preview frame + metadata */}
          <div className="grid gap-4 sm:grid-cols-[220px_1fr]">
            <div className="relative aspect-video overflow-hidden rounded-xl border border-white/10 bg-black/40">
              {previewThumb ? (
                /* Preview frame — raw <img>: signed Mux thumbnail URL can't
                   pass next/image remotePatterns at request time. Decorative
                   (title + metadata sit alongside as text), so aria-hidden. */
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={previewThumb}
                  alt=""
                  aria-hidden
                  className="absolute inset-0 h-full w-full object-cover"
                />
              ) : (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 text-center">
                  <span
                    aria-hidden
                    className="font-mono text-lg font-bold text-cream/55"
                  >
                    E{episode.number}
                  </span>
                  <span className="text-xs text-cream/65">
                    {videoState === "none"
                      ? t.episode.noVideo
                      : t.episode.noPreviewYet}
                  </span>
                </div>
              )}
            </div>
            <div className="space-y-3 self-start">
              <dl className="grid grid-cols-[max-content_1fr] gap-x-5 gap-y-2 text-sm">
                <MetaRow label={t.episode.metaStatus}>
                  <EpisodeStatusBadge state={videoState} />
                </MetaRow>
                <MetaRow label={t.episode.metaDuration}>
                  <span className="font-mono text-cream/85">
                    {duration ?? "—"}
                  </span>
                </MetaRow>
                {/* Only for a video the site serves: the quality Mux
                    stored it at (#542). */}
                {episode.status === "ready" && episode.muxPlaybackId ? (
                  <MetaRow label={t.adminUi.qualityLabel}>
                    <span className="flex flex-wrap items-center gap-2">
                      <QualityBadgeView
                        tier={episode.muxResolutionTier}
                        labels={{ unknown: t.adminUi.qualityUnknown }}
                      />
                      {resolutionLabelKey(episode.muxResolutionTier) ===
                      "unknown" ? (
                        <span className="text-xs text-cream/60">
                          {t.adminUi.qualityUnknownHint}
                        </span>
                      ) : null}
                    </span>
                  </MetaRow>
                ) : null}
              </dl>
              {/* The two Mux ids are for whoever debugs a video, not for
                  the person publishing it — one click away, out of the way. */}
              {episode.muxAssetId || episode.muxPlaybackId ? (
                <details>
                  <summary className="cursor-pointer rounded-sm text-xs text-cream/60 transition-colors hover:text-cream focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70">
                    {t.episode.techDetails}
                  </summary>
                  <dl className="mt-2 grid grid-cols-[max-content_1fr] gap-x-5 gap-y-1.5 text-xs">
                    <MetaRow label={t.episode.metaAssetId}>
                      <span className="break-all font-mono text-cream/70">
                        {episode.muxAssetId ?? "—"}
                      </span>
                    </MetaRow>
                    <MetaRow label={t.episode.metaPlaybackId}>
                      <span className="break-all font-mono text-cream/70">
                        {episode.muxPlaybackId ?? "—"}
                      </span>
                    </MetaRow>
                  </dl>
                </details>
              ) : null}
            </div>
          </div>

          <div className="border-t border-white/[0.06] pt-5">
            <UploadWidget
              episodeStatus={episode.status}
              assetId={episode.muxAssetId}
              liveOnSite={onSite.open}
              pendingUploadId={episode.muxPendingUploadId}
              pendingAssetId={episode.muxPendingAssetId}
              durationSeconds={episode.durationSeconds}
              createUpload={createMuxUpload.bind(null, episode.id)}
              markReprocessing={markEpisodeReprocessing.bind(null, episode.id)}
              discardAction={discardPendingVersion.bind(null, episode.id)}
              reconcileAction={reconcilePendingVersion.bind(null, episode.id)}
            />
          </div>
        </div>
      </Panel>

      {/* Details */}
      <Panel kicker={t.episode.detailsKicker} title={t.episode.episodeInfo}>
        <TypedActionForm
          action={updateEpisode.bind(null, episode.id, season.id, show.id)}
          className="space-y-5"
          savedLabel={t.formSubmit.saved}
        >
          <div className="grid gap-4 sm:grid-cols-[130px_1fr]">
            <Field label={t.episode.fieldNumber} htmlFor="number" required>
              <Input
                id="number"
                name="number"
                type="number"
                min={1}
                max={ADMIN_NUMBER_MAX}
                defaultValue={episode.number}
                required
                className="text-center"
              />
            </Field>
            <Field label={t.episode.fieldTitle} htmlFor="title" required>
              <Input
                id="title"
                name="title"
                defaultValue={episode.title}
                required
                // required alone accepts a whitespace-only value; the server
                // trims it to "" and answers title_required — say it here.
                pattern=".*\S.*"
                title={t.formErrors.titleRequired}
              />
            </Field>
          </div>
          <Field label={t.episode.fieldDescription} htmlFor="description">
            <Textarea
              id="description"
              name="description"
              defaultValue={episode.description ?? ""}
              rows={4}
            />
          </Field>

          <Field
            label={t.accessSelect.whoCanWatch}
            htmlFor="access"
            hint={t.accessSelect.whoCanWatchHint}
          >
            <AccessFormSelect
              id="access"
              name="access"
              defaultValue={episode.access}
            />
          </Field>

          {/* Skip-intro markers */}
          <div className="rounded-xl border border-white/[0.08] bg-black/20 p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-sm font-semibold text-cream">
                {t.episode.skipIntro}
              </p>
              <span className="text-xs text-cream/60">
                {t.episode.skipIntroBlankHint}
              </span>
            </div>
            <IntroRangeFields
              defaultStart={episode.introStartSeconds}
              defaultEnd={episode.introEndSeconds}
              durationSeconds={episode.durationSeconds}
            />
            <p className="mt-2.5 text-xs leading-relaxed text-cream/60">
              {t.episode.skipIntroExplain}
            </p>
          </div>

          <div className="flex justify-end">
            <FormSubmitButton
              icon="check"
              pendingLabel={t.episode.savingPending}
            >
              {t.episode.saveChanges}
            </FormSubmitButton>
          </div>
        </TypedActionForm>
      </Panel>

      {/* Branching — branch-of parent + fork editor (#143) */}
      <ForkPanel
        episodeId={episode.id}
        action={upsertEpisodeChoices.bind(
          null,
          episode.id,
          season.id,
          show.id,
        )}
        values={{
          branchOfEpisodeId: episode.branchOfEpisodeId,
          forkPromptEn: episode.forkPromptEn ?? "",
          forkPromptEs: episode.forkPromptEs ?? "",
          forkWindowSeconds: episode.forkWindowSeconds,
          choices: savedChoices,
        }}
        options={otherEpisodes.map((e) => ({
          id: e.id,
          number: e.number,
          title: e.title,
          status: e.status,
          branchOfEpisodeId: e.branchOfEpisodeId,
        }))}
      />

      {/* Danger zone */}
      <DangerPanel description={t.episode.deleteDescription(branchCount)}>
        {pointedAt ? (
          <p className="text-sm text-cream/70">{t.fork.deleteBlockedByChoices}</p>
        ) : (
          <TypedActionForm
            // "season": this page's own row is gone after the delete, so the
            // action leaves for the season list instead of re-rendering
            // into notFound.
            action={deleteEpisode.bind(
              null,
              episode.id,
              season.id,
              show.id,
              "season",
            )}
          >
            <ConfirmDeleteButton
              size="md"
              title={t.episode.deleteTitle(episode.number)}
              message={t.episode.deleteConfirm(
                episode.number,
                episode.title,
                branchCount,
              )}
            >
              {t.episode.deleteThisEpisode}
            </ConfirmDeleteButton>
          </TypedActionForm>
        )}
      </DangerPanel>
    </div>
  );
}

function MetaRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <dt className="text-cream/65">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
  );
}
