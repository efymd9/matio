import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { and, asc, eq, isNull, notInArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  actors,
  episodes,
  seasons,
  showActors,
  showReminders,
  shows,
} from "@/db/schema";
import { Icon } from "@/components/site/icon";
import { ConfirmDeleteButton } from "@/components/admin/confirm-delete-button";
import { FormSubmitButton } from "@/components/admin/form-submit-button";
import { RemindersPanel } from "@/components/admin/reminders-panel";
import { SectionNav } from "@/components/admin/section-nav";
import { ShowForm } from "@/components/admin/show-form";
import { SHOW_FORM_SECTIONS } from "@/components/admin/show-form-sections";
import { TypedActionForm } from "@/components/admin/typed-action-form";
import {
  AdminPageHeader,
  Badge,
  EmptyState,
  EpisodeStatusBadgeView,
  Panel,
  adminButton,
  episodeVideoState,
} from "@/components/admin/ui";
import { DangerPanel } from "@/components/admin/ui-server";
import { Input } from "@/components/ui/input";
import {
  branchesLeftBehind,
  buildSeasonTree,
  nextSeasonNumber,
  reminderEpisodeChoices,
  splitSeasonRows,
} from "@/lib/admin-shows";
import { isUuid } from "@/lib/is-uuid";
import { resendConfigured } from "@/lib/resend";
import { getAdminDict } from "@/lib/i18n/admin-server";
import {
  addActorToShow,
  createSeason,
  deleteSeason,
  moveCastMember,
  removeActorFromShow,
  setFeaturedShow,
  softDeleteShow,
  unsetFeaturedShow,
  updateCastCharacter,
  updateShow,
} from "@/app/admin/actions";
import { sendShowReminders } from "@/app/admin/reminder-actions";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getAdminDict();
  return { title: t.pageTitle.show };
}

// Anchor ids of this page's own panels (the form's come from ShowForm).
const SECTION = {
  episodes: "episodes",
  cast: "cast",
  reminders: "reminders",
} as const;

export default async function EditShowPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  // `shows.id` is a uuid: a malformed segment (a truncated or pasted link)
  // would be a 22P02 in Postgres — the error page — instead of the 404.
  if (!isUuid(id)) notFound();
  const { t } = await getAdminDict();

  const [show] = await db
    .select()
    .from(shows)
    .where(and(eq(shows.id, id), isNull(shows.deletedAt)))
    .limit(1);

  if (!show) notFound();

  // Seasons AND every episode of the show in one read (#512): the page
  // opens on "Seasons and episodes", and the reminder picker below is
  // derived from the same rows instead of asking again. LEFT JOIN so a
  // season with no episodes still gets its row. The reads on this page run
  // one after another on purpose — db/index.ts holds one connection
  // (`max: 1`), where Promise.all would only queue them in a different
  // order; the saving is this query replacing two.
  const seasonRows = await db
    .select({
      season: {
        id: seasons.id,
        number: seasons.number,
        title: seasons.title,
      },
      episode: {
        id: episodes.id,
        seasonId: episodes.seasonId,
        number: episodes.number,
        title: episodes.title,
        status: episodes.status,
        access: episodes.access,
        muxAssetId: episodes.muxAssetId,
        branchOfEpisodeId: episodes.branchOfEpisodeId,
      },
    })
    .from(seasons)
    .leftJoin(episodes, eq(episodes.seasonId, seasons.id))
    .where(eq(seasons.showId, show.id))
    .orderBy(asc(seasons.number), asc(episodes.number));

  const { seasons: showSeasons, episodes: showEpisodes } =
    splitSeasonRows(seasonRows);
  const tree = buildSeasonTree(showSeasons, showEpisodes);
  // A branch is marked "branch of E3"; its parent may sit in another season.
  const numberById = new Map(showEpisodes.map((e) => [e.id, e.number]));
  const totalEpisodes = tree.reduce((sum, node) => sum + node.counts.total, 0);

  // Cast in admin-set display order; (position, name) so legacy position
  // ties stay stable. Same ordering rule the public show page uses.
  const cast = await db
    .select({
      actorId: actors.id,
      name: actors.name,
      tagline: actors.tagline,
      avatarImageUrl: actors.avatarImageUrl,
      characterName: showActors.characterName,
    })
    .from(showActors)
    .innerJoin(actors, eq(showActors.actorId, actors.id))
    .where(eq(showActors.showId, show.id))
    .orderBy(asc(showActors.position), asc(actors.name));

  const castIds = cast.map((c) => c.actorId);
  const availableActors = await db
    .select({ id: actors.id, name: actors.name })
    .from(actors)
    .where(castIds.length ? notInArray(actors.id, castIds) : undefined)
    .orderBy(asc(actors.name));

  // Reminder backlog for the "Episode reminders" panel: how many
  // addresses still wait for an email vs. already got one.
  const [reminderCounts] = await db
    .select({
      pending: sql<number>`count(*) filter (where ${showReminders.notifiedAt} is null)`.mapWith(
        Number,
      ),
      sent: sql<number>`count(*) filter (where ${showReminders.notifiedAt} is not null)`.mapWith(
        Number,
      ),
    })
    .from(showReminders)
    .where(eq(showReminders.showId, show.id));

  const isPublished = show.status === "published";
  // The flag alone does not put a show on the banner: the home page picks
  // among PUBLISHED shows only. A draft that still carries the flag is not
  // "on the banner", and saying so would be false.
  const onBanner = show.featured && isPublished;
  const statusLabels = {
    none: t.adminUi.noVideo,
    processing: t.adminUi.processing,
    ready: t.adminUi.ready,
    errored: t.adminUi.error,
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <AdminPageHeader
        crumbs={[{ label: t.nav.shows, href: "/admin" }]}
        crumbsLabel={t.adminUi.breadcrumbs}
        title={show.title}
        pills={
          <>
            <Badge tone={isPublished ? "green" : "neutral"}>
              {isPublished
                ? t.showEdit.statusPublished
                : t.showEdit.statusDraft}
            </Badge>
            {onBanner ? (
              <Badge tone="gold">
                <Icon name="star" size={10} />
                {t.showEdit.featured}
              </Badge>
            ) : null}
          </>
        }
        subtitle={<span className="font-mono text-xs">/shows/{show.slug}</span>}
        actions={
          isPublished ? (
            <a
              href={`/shows/${show.slug}`}
              target="_blank"
              rel="noopener noreferrer"
              className={adminButton({ variant: "secondary" })}
            >
              {t.showEdit.viewOnSite}
              <span aria-hidden>↗</span>
              <span className="sr-only">({t.showEdit.newTabHint})</span>
            </a>
          ) : null
        }
      />

      <SectionNav
        label={t.showEdit.sectionNavAria}
        sections={[
          { id: SECTION.episodes, label: t.showEdit.navEpisodes },
          { id: SHOW_FORM_SECTIONS.details, label: t.showEdit.navDetails },
          { id: SHOW_FORM_SECTIONS.artwork, label: t.showEdit.navArtwork },
          { id: SECTION.cast, label: t.showEdit.navCast },
          { id: SECTION.reminders, label: t.showEdit.navReminders },
        ]}
      />

      {/* Seasons and episodes — first, because it is what the page is
          opened for most of the time. */}
      <Panel
        id={SECTION.episodes}
        kicker={t.showEdit.contentKicker}
        title={t.showEdit.seasonsTitle}
        right={
          <span className="font-mono text-xs text-cream/60">
            {t.showEdit.seasonCount(tree.length)}
          </span>
        }
      >
        <div className="space-y-3">
          {tree.length === 0 ? (
            <EmptyState
              title={t.showEdit.noSeasonsTitle}
              hint={t.showEdit.noSeasonsHint}
            />
          ) : (
            tree.map(({ season, listed, branches, counts }) => {
              const seasonHref = `/admin/shows/${show.id}/seasons/${season.id}`;
              const rows = [...listed, ...branches];
              return (
                <section
                  key={season.id}
                  className="overflow-hidden rounded-xl border border-white/[0.08] bg-black/20"
                >
                  <div className="flex flex-wrap items-center gap-3 px-4 py-3">
                    <span
                      aria-hidden
                      className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-white/[0.06] font-mono text-sm font-bold text-cream"
                    >
                      {season.number}
                    </span>
                    <div className="min-w-0 flex-1">
                      <h3 className="truncate text-sm font-bold text-cream">
                        <Link
                          href={seasonHref}
                          className="rounded-sm hover:text-gold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70"
                        >
                          {t.showEdit.seasonLabel(season.number)}
                          {season.title ? ` · ${season.title}` : null}
                        </Link>
                      </h3>
                      <p className="text-xs text-cream/65">
                        {t.showEdit.seasonSummary(counts)}
                      </p>
                    </div>
                    <Link
                      href={seasonHref}
                      className={adminButton({ variant: "secondary", size: "sm" })}
                    >
                      <Icon name="plus" size={13} />
                      {t.showEdit.addEpisode}
                    </Link>
                    <form action={deleteSeason.bind(null, season.id, show.id)}>
                      <ConfirmDeleteButton
                        title={t.showEdit.deleteSeasonTitle(season.number)}
                        confirmLabel={t.showEdit.deleteSeasonLabel}
                        message={t.showEdit.deleteSeasonConfirm(season.number, {
                          episodes: counts.total,
                          branches: counts.branches,
                          // Branches in other seasons whose parent is here
                          // survive (SET NULL) as ordinary listed episodes.
                          orphanedBranches: branchesLeftBehind(rows, showEpisodes),
                        })}
                      >
                        {t.showEdit.deleteSeasonLabel}
                      </ConfirmDeleteButton>
                    </form>
                  </div>

                  {rows.length === 0 ? (
                    <p className="border-t border-white/[0.06] px-4 py-3 text-sm text-cream/60">
                      {t.showEdit.noEpisodesInSeason}
                    </p>
                  ) : (
                    <ul className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
                      {rows.map((episode) => (
                        <li key={episode.id}>
                          <Link
                            href={`${seasonHref}/episodes/${episode.id}`}
                            className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 transition-colors hover:bg-white/[0.04] focus-visible:bg-white/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-gold/70"
                          >
                            <span className="w-10 shrink-0 font-mono text-xs text-cream/60">
                              E{episode.number}
                            </span>
                            <span className="min-w-0 flex-1 truncate text-sm font-semibold text-cream">
                              {episode.title}
                            </span>
                            {episode.branchOfEpisodeId ? (
                              <Badge tone="gold">
                                {numberById.has(episode.branchOfEpisodeId)
                                  ? t.fork.branchOfBadge(
                                      numberById.get(episode.branchOfEpisodeId)!,
                                    )
                                  : t.fork.branchBadge}
                              </Badge>
                            ) : null}
                            <EpisodeStatusBadgeView
                              state={episodeVideoState(
                                episode.status,
                                !!episode.muxAssetId,
                              )}
                              labels={statusLabels}
                            />
                            <span className="w-28 shrink-0 text-right text-xs text-cream/65">
                              {t.accessSelect[episode.access]}
                            </span>
                            <Icon
                              name="chevron-right"
                              size={14}
                              className="shrink-0 text-cream/55"
                            />
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              );
            })
          )}
        </div>

        {/* A taken season number comes back as a code rendered above the
            row (#195); the fields stay here on the server as children. The
            number starts at the next free one — after a successful add the
            page revalidates and the form resets to the NEW default. */}
        <TypedActionForm
          action={createSeason.bind(null, show.id)}
          className="mt-5 space-y-2 border-t border-white/[0.06] pt-5"
          resetOnSuccess
        >
          <p className="text-sm font-semibold text-cream/85">
            {t.showEdit.newSeasonLabel}
          </p>
          <div className="flex flex-wrap gap-2">
            <Input
              name="number"
              type="number"
              min={1}
              defaultValue={nextSeasonNumber(showSeasons)}
              placeholder={t.showEdit.seasonNumberPlaceholder}
              required
              className="h-10 w-20 text-center"
              aria-label={t.showEdit.seasonNumberAria}
            />
            <Input
              name="title"
              placeholder={t.showEdit.seasonTitlePlaceholder}
              className="h-10 min-w-40 flex-1"
              aria-label={t.showEdit.seasonTitleAria}
            />
            <FormSubmitButton variant="secondary" icon="plus">
              {t.showEdit.add}
            </FormSubmitButton>
          </div>
        </TypedActionForm>
      </Panel>

      {/* Details / artwork / visibility — unified form */}
      <ShowForm
        action={updateShow.bind(null, show.id)}
        mode="edit"
        defaultValues={{
          title: show.title,
          slug: show.slug,
          description: show.description ?? "",
          posterImageUrl: show.posterImageUrl ?? "",
          heroImageUrl: show.heroImageUrl ?? "",
          genre: show.genre.join(", "),
          status: show.status,
          orientation: show.orientation,
          justReleased: show.justReleased,
          popularNow: show.popularNow,
        }}
      />

      {/* Home banner toggle */}
      <Panel kicker={t.showEdit.homeHeroKicker} title={t.showEdit.featuredShowTitle}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="max-w-xl text-sm text-cream/70">
            {show.featured
              ? isPublished
                ? t.showEdit.heroCurrentDescription
                : t.showEdit.heroDraftDescription
              : isPublished
                ? t.showEdit.heroPromoteDescription
                : t.showEdit.heroPublishFirstDescription}
          </p>
          {show.featured ? (
            <form action={unsetFeaturedShow.bind(null, show.id)}>
              <FormSubmitButton variant="secondary">
                {t.showEdit.removeFromHero}
              </FormSubmitButton>
            </form>
          ) : isPublished ? (
            <form action={setFeaturedShow.bind(null, show.id)}>
              <FormSubmitButton variant="secondary">
                {t.showEdit.featureOnHome}
              </FormSubmitButton>
            </form>
          ) : null}
        </div>
      </Panel>

      {/* Virtual actors (cast) */}
      <Panel
        id={SECTION.cast}
        kicker={t.showEdit.castKicker}
        title={t.showEdit.castTitle}
        right={
          <span className="font-mono text-xs text-cream/60">
            {t.showEdit.castCount(cast.length)}
          </span>
        }
      >
        <div className="space-y-2">
          {cast.length === 0 ? (
            <EmptyState title={t.showEdit.noCastYet} />
          ) : (
            cast.map((member, i) => (
              <div
                key={member.actorId}
                className="flex flex-wrap items-center gap-3 rounded-xl border border-white/[0.08] bg-black/20 px-4 py-3"
              >
                <div className="relative size-9 shrink-0 overflow-hidden rounded-full border border-white/10 bg-black/40">
                  {member.avatarImageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={member.avatarImageUrl}
                      alt=""
                      aria-hidden
                      className="absolute inset-0 h-full w-full object-cover"
                    />
                  ) : (
                    <div className="absolute inset-0 flex items-center justify-center text-xs font-bold text-cream/55">
                      {member.name.slice(0, 1).toUpperCase()}
                    </div>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <Link
                    href={`/admin/actors/${member.actorId}`}
                    className="rounded-sm text-sm font-semibold text-cream hover:text-gold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70"
                  >
                    {member.name}
                  </Link>
                  {member.tagline ? (
                    <p className="truncate text-xs text-cream/60">
                      {member.tagline}
                    </p>
                  ) : null}
                </div>
                {/* The role, saved by its own button — and it says so
                    afterwards (the action is typed for that). */}
                <TypedActionForm
                  action={updateCastCharacter.bind(
                    null,
                    show.id,
                    member.actorId,
                  )}
                  className="flex flex-wrap items-center gap-2"
                  savedLabel={t.formSubmit.saved}
                >
                  <Input
                    name="characterName"
                    defaultValue={member.characterName ?? ""}
                    placeholder={t.showEdit.characterPlaceholder}
                    aria-label={t.showEdit.characterAria(member.name)}
                    className="h-8 w-44 text-xs"
                  />
                  <FormSubmitButton variant="secondary" size="sm">
                    {t.showEdit.saveCharacter}
                  </FormSubmitButton>
                </TypedActionForm>
                <div className="flex items-center gap-1">
                  <form
                    action={moveCastMember.bind(
                      null,
                      show.id,
                      member.actorId,
                      "up",
                    )}
                  >
                    <button
                      type="submit"
                      disabled={i === 0}
                      aria-label={t.showEdit.moveUpAria(member.name)}
                      className={`${adminButton({ variant: "secondary", size: "sm" })} w-8 px-0`}
                    >
                      <span aria-hidden>↑</span>
                    </button>
                  </form>
                  <form
                    action={moveCastMember.bind(
                      null,
                      show.id,
                      member.actorId,
                      "down",
                    )}
                  >
                    <button
                      type="submit"
                      disabled={i === cast.length - 1}
                      aria-label={t.showEdit.moveDownAria(member.name)}
                      className={`${adminButton({ variant: "secondary", size: "sm" })} w-8 px-0`}
                    >
                      <span aria-hidden>↓</span>
                    </button>
                  </form>
                </div>
                <form
                  action={removeActorFromShow.bind(
                    null,
                    show.id,
                    member.actorId,
                  )}
                >
                  <ConfirmDeleteButton
                    message={t.showEdit.removeCastConfirm(member.name)}
                    confirmLabel={t.showEdit.removeFromCast}
                  >
                    {t.showEdit.removeFromCast}
                  </ConfirmDeleteButton>
                </form>
              </div>
            ))
          )}
        </div>

        <div className="mt-5 border-t border-white/[0.06] pt-5">
          {availableActors.length === 0 ? (
            <p className="text-sm text-cream/65">
              {cast.length === 0
                ? t.showEdit.noActorsExistHint
                : t.showEdit.allActorsAdded}{" "}
              <Link
                href="/admin/actors"
                className="rounded-sm font-semibold text-gold hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70"
              >
                {t.showEdit.manageActorsLink}
              </Link>
            </p>
          ) : (
            <form
              action={addActorToShow.bind(null, show.id)}
              className="flex flex-wrap items-center gap-2"
            >
              {/* Native <select>: this panel is server-rendered (no client
                  state), and a styled native control beats pulling the
                  client Select in for a plain form post. */}
              <select
                name="actorId"
                required
                defaultValue=""
                aria-label={t.showEdit.selectActorAria}
                className="h-10 rounded-lg border border-white/15 bg-black/40 px-3 text-sm font-semibold text-cream/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70"
              >
                <option value="" disabled>
                  {t.showEdit.selectActorPlaceholder}
                </option>
                {availableActors.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
              <Input
                name="characterName"
                placeholder={t.showEdit.characterPlaceholder}
                aria-label={t.showEdit.characterAddAria}
                className="h-10 w-52"
              />
              <FormSubmitButton variant="secondary" icon="plus">
                {t.showEdit.addToCast}
              </FormSubmitButton>
              <Link
                href="/admin/actors"
                className="ml-auto rounded-sm text-sm font-semibold text-gold hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70"
              >
                {t.showEdit.manageActorsLink}
              </Link>
            </form>
          )}
        </div>
      </Panel>

      {/* Episode reminders — dispatch the show_reminders backlog */}
      <Panel
        id={SECTION.reminders}
        kicker={t.reminders.kicker}
        title={t.reminders.title}
        right={
          <span className="font-mono text-xs text-cream/60">
            {t.reminders.pendingBadge(reminderCounts?.pending ?? 0)}
          </span>
        }
      >
        <RemindersPanel
          action={sendShowReminders}
          showId={show.id}
          showTitle={show.title}
          isPublished={isPublished}
          configured={resendConfigured()}
          pendingCount={reminderCounts?.pending ?? 0}
          sentCount={reminderCounts?.sent ?? 0}
          episodes={reminderEpisodeChoices(showSeasons, showEpisodes).map(
            (ep) => ({
              id: ep.id,
              label: t.reminders.episodeOption(
                ep.seasonNumber,
                ep.number,
                ep.title,
              ),
            }),
          )}
        />
      </Panel>

      <DangerPanel description={t.showEdit.deleteShowDescription}>
        <form action={softDeleteShow.bind(null, show.id)}>
          <ConfirmDeleteButton
            size="md"
            title={t.showsList.deleteTitle}
            confirmLabel={t.showsList.deleteConfirmLabel}
            message={t.showsList.deleteConfirm({
              title: show.title,
              slug: show.slug,
              seasons: tree.length,
              episodes: totalEpisodes,
              published: isPublished,
              onBanner,
            })}
          >
            {t.showEdit.deleteThisShow}
          </ConfirmDeleteButton>
        </form>
      </DangerPanel>
    </div>
  );
}
