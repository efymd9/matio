import type { Metadata } from "next";
import Link from "next/link";
import { desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { episodes, seasons, shows } from "@/db/schema";
import { Icon } from "@/components/site/icon";
import { ConfirmDeleteButton } from "@/components/admin/confirm-delete-button";
import { FilterItem, RowFilter } from "@/components/admin/row-filter";
import {
  AdminPageHeader,
  Badge,
  EmptyState,
  adminButton,
} from "@/components/admin/ui";
import { formatAdminDate } from "@/lib/admin-format";
import {
  SHOW_STATUS_FILTERS,
  parseShowStatusFilter,
  showStatusCounts,
  showStatusHref,
} from "@/lib/admin-shows";
import { getAdminDict } from "@/lib/i18n/admin-server";
import { softDeleteShow } from "./actions";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getAdminDict();
  return { title: t.pageTitle.shows };
}

export default async function AdminShowsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string | string[] }>;
}) {
  const { locale, t } = await getAdminDict();
  const filter = parseShowStatusFilter((await searchParams).status);

  const all = await db
    .select()
    .from(shows)
    .where(isNull(shows.deletedAt))
    .orderBy(desc(shows.updatedAt));

  // Seasons, episodes and ready episodes per show, in one grouped read.
  // Branch episodes are left out of both episode numbers: a viewer never
  // sees them in the list, so "8 episodes · 8 ready" must mean the eight
  // they can open. (count(col) skips the NULLs a season without episodes
  // brings through the LEFT JOIN.)
  const counts = await db
    .select({
      showId: seasons.showId,
      seasons: sql<number>`count(distinct ${seasons.id})`.mapWith(Number),
      episodes:
        sql<number>`count(${episodes.id}) filter (where ${episodes.branchOfEpisodeId} is null)`.mapWith(
          Number,
        ),
      ready:
        sql<number>`count(${episodes.id}) filter (where ${episodes.branchOfEpisodeId} is null and ${episodes.status} = 'ready')`.mapWith(
          Number,
        ),
    })
    .from(seasons)
    .leftJoin(episodes, eq(episodes.seasonId, seasons.id))
    .groupBy(seasons.showId);

  const countsByShow = new Map(counts.map((row) => [row.showId, row]));
  const tabCounts = showStatusCounts(all);
  const visible =
    filter === "all" ? all : all.filter((show) => show.status === filter);
  const tabLabels = {
    all: t.showsList.filterAll,
    published: t.showsList.filterPublished,
    draft: t.showsList.filterDraft,
  };

  return (
    <div className="space-y-6">
      <AdminPageHeader
        kicker={t.showsList.eyebrow}
        title={t.showsList.title}
        subtitle={t.showsList.totalAndPublished(all.length, tabCounts.published)}
        actions={
          <Link
            href="/admin/shows/new"
            className={adminButton({ variant: "primary" })}
          >
            <Icon name="plus" size={15} />
            {t.showsList.newShow}
          </Link>
        }
      />

      {all.length === 0 ? (
        <EmptyState
          title={t.showsList.noShowsYet}
          hint={t.showsList.noShowsHint}
          action={
            <Link
              href="/admin/shows/new"
              className={adminButton({ variant: "secondary" })}
            >
              <Icon name="plus" size={14} />
              {t.showsList.createFirstShow}
            </Link>
          }
        />
      ) : (
        <>
          <nav aria-label={t.showsList.filterAria}>
            <ul className="flex flex-wrap gap-1.5">
              {SHOW_STATUS_FILTERS.map((option) => {
                const active = option === filter;
                return (
                  <li key={option}>
                    <Link
                      href={showStatusHref(option)}
                      aria-current={active ? "page" : undefined}
                      className={`inline-flex h-9 items-center gap-2 rounded-full border px-3.5 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70 ${
                        active
                          ? "border-gold/50 bg-gold/15 text-gold"
                          : "border-white/12 text-cream/70 hover:border-white/25 hover:text-cream"
                      }`}
                    >
                      {tabLabels[option]}
                      <span className="font-mono text-xs opacity-80">
                        {tabCounts[option]}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>

          {visible.length === 0 ? (
            <EmptyState
              title={
                filter === "published"
                  ? t.showsList.noPublished
                  : t.showsList.noDrafts
              }
              action={
                <Link
                  href={showStatusHref("all")}
                  className={adminButton({ variant: "secondary" })}
                >
                  {t.showsList.showAll}
                </Link>
              }
            />
          ) : (
            <RowFilter
              items={visible.map((show) => ({
                id: show.id,
                text: `${show.title} ${show.slug}`,
              }))}
              label={t.showsList.searchLabel}
              placeholder={t.showsList.searchPlaceholder}
              emptyLabel={t.showsList.searchEmpty}
            >
              <ul className="space-y-2.5">
                {visible.map((show) => {
                  const count = countsByShow.get(show.id);
                  const seasonN = count?.seasons ?? 0;
                  const episodeN = count?.episodes ?? 0;
                  const readyN = count?.ready ?? 0;
                  const published = show.status === "published";
                  // "On the banner" only while published — the home page
                  // picks among published shows, whatever the flag says.
                  const onBanner = show.featured && published;
                  return (
                    <FilterItem
                      key={show.id}
                      id={show.id}
                      className="group relative flex items-center gap-4 rounded-xl border border-white/[0.08] bg-white/[0.02] p-3 transition-colors focus-within:border-white/20 hover:border-white/20 hover:bg-white/[0.04]"
                    >
                      {/* Poster thumbnail — raw <img>: admin-entered arbitrary
                          URL, can't pass next/image remotePatterns. */}
                      <div className="relative aspect-[2/3] w-12 shrink-0 overflow-hidden rounded-md border border-white/10 bg-black/40">
                        {show.posterImageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={show.posterImageUrl}
                            alt=""
                            aria-hidden
                            className="absolute inset-0 h-full w-full object-cover"
                          />
                        ) : (
                          <div className="absolute inset-0 flex items-center justify-center text-sm font-bold text-cream/55">
                            {show.title.slice(0, 1).toUpperCase()}
                          </div>
                        )}
                      </div>

                      {/* Title + meta. The stretched link makes the whole
                          row open the show; the delete button sits above it
                          via z-10 so it stays independently clickable. */}
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link
                            href={`/admin/shows/${show.id}`}
                            className="truncate rounded-sm text-sm font-bold text-cream after:absolute after:inset-0 after:rounded-xl hover:text-gold focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-gold/70"
                          >
                            {show.title}
                          </Link>
                          <Badge tone={published ? "green" : "neutral"}>
                            {published
                              ? t.showsList.statusPublished
                              : t.showsList.statusDraft}
                          </Badge>
                          {onBanner ? (
                            <Badge tone="gold">
                              <Icon name="star" size={10} />
                              {t.showsList.featured}
                            </Badge>
                          ) : null}
                          {show.justReleased ? (
                            <Badge tone="neutral">{t.showsList.justReleased}</Badge>
                          ) : null}
                          {show.popularNow ? (
                            <Badge tone="neutral">{t.showsList.popular}</Badge>
                          ) : null}
                        </div>
                        <p className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-cream/65">
                          <span>{t.showsList.seasonCount(seasonN)}</span>
                          <span aria-hidden className="text-cream/55">
                            ·
                          </span>
                          <span>{t.showsList.episodeSummary(episodeN, readyN)}</span>
                          <span aria-hidden className="text-cream/55">
                            ·
                          </span>
                          <span>
                            {t.showsList.updatedDate(
                              formatAdminDate(show.updatedAt, locale),
                            )}
                          </span>
                        </p>
                        <p className="mt-0.5 truncate font-mono text-xs text-cream/55">
                          /shows/{show.slug}
                        </p>
                      </div>

                      {/* Delete: above the stretched link, at the far end
                          of the row, behind a dialog that names the show. */}
                      <div className="relative z-10 shrink-0">
                        <form action={softDeleteShow.bind(null, show.id)}>
                          <ConfirmDeleteButton
                            title={t.showsList.deleteTitle}
                            confirmLabel={t.showsList.deleteConfirmLabel}
                            message={t.showsList.deleteConfirm({
                              title: show.title,
                              slug: show.slug,
                              seasons: seasonN,
                              episodes: episodeN,
                              published,
                              onBanner,
                            })}
                          >
                            {t.showsList.delete}
                          </ConfirmDeleteButton>
                        </form>
                      </div>
                    </FilterItem>
                  );
                })}
              </ul>
            </RowFilter>
          )}
        </>
      )}
    </div>
  );
}
