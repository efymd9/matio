import type { Metadata } from "next";
import Link from "next/link";
import { asc, count } from "drizzle-orm";
import { db } from "@/db";
import { actors, showActors } from "@/db/schema";
import { requireAdmin } from "@/lib/admin";
import { getAdminDict } from "@/lib/i18n/admin-server";
import { Icon } from "@/components/site/icon";
import { ConfirmDeleteButton } from "@/components/admin/confirm-delete-button";
import { FilterItem, RowFilter } from "@/components/admin/row-filter";
import { AdminPageHeader, EmptyState, adminButton } from "@/components/admin/ui";
import { deleteActor } from "@/app/admin/actions";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getAdminDict();
  return { title: t.pageTitle.actors };
}

export default async function AdminActorsPage() {
  // The layout checks too; a page that reads data checks for itself (#512) —
  // a layout does not re-run on client navigation.
  await requireAdmin();
  const { t } = await getAdminDict();
  const tl = t.actorsList;
  const [all, showCounts] = await Promise.all([
    db.select().from(actors).orderBy(asc(actors.name)),
    db
      .select({ actorId: showActors.actorId, n: count() })
      .from(showActors)
      .groupBy(showActors.actorId),
  ]);

  const showCountByActor = new Map(
    showCounts.map((r) => [r.actorId, Number(r.n)]),
  );

  return (
    <div className="space-y-6">
      <AdminPageHeader
        kicker={tl.eyebrow}
        title={tl.title}
        subtitle={tl.total(all.length)}
        actions={
          <Link href="/admin/actors/new" className={adminButton({ variant: "primary" })}>
            <Icon name="plus" size={15} />
            {tl.newActor}
          </Link>
        }
      />

      {all.length === 0 ? (
        <EmptyState
          title={tl.noActorsYet}
          action={
            <Link href="/admin/actors/new" className={adminButton({ variant: "secondary" })}>
              <Icon name="plus" size={14} />
              {tl.createFirstActor}
            </Link>
          }
        />
      ) : (
        <RowFilter
          items={all.map((a) => ({
            id: a.id,
            text: [a.name, a.slug, a.tagline].filter(Boolean).join(" "),
          }))}
          label={tl.searchLabel}
          placeholder={tl.searchPlaceholder}
          emptyLabel={tl.searchEmpty}
        >
          <ul role="list" className="space-y-2.5">
            {all.map((actor) => (
              <FilterItem
                key={actor.id}
                id={actor.id}
                className="relative flex items-center gap-4 rounded-xl border border-white/[0.08] bg-white/[0.02] p-3 transition-colors hover:border-white/15 hover:bg-white/[0.04]"
              >
                {/* Avatar thumbnail — raw <img>: admin-entered arbitrary
                    URL, can't pass next/image remotePatterns. */}
                <div className="relative size-12 shrink-0 overflow-hidden rounded-full border border-white/10 bg-black/40">
                  {actor.avatarImageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={actor.avatarImageUrl}
                      alt=""
                      aria-hidden
                      className="absolute inset-0 h-full w-full object-cover"
                    />
                  ) : (
                    <div
                      aria-hidden
                      className="absolute inset-0 flex items-center justify-center text-sm font-bold text-cream/55"
                    >
                      {actor.name.slice(0, 1).toUpperCase()}
                    </div>
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    {/* The whole row opens the actor: the link's ::after
                        covers the row; the delete sits above it (z-10). */}
                    <Link
                      href={`/admin/actors/${actor.id}`}
                      className="truncate rounded-sm text-sm font-bold text-cream after:absolute after:inset-0 after:rounded-xl hover:text-gold focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-gold/70"
                    >
                      {actor.name}
                    </Link>
                    {actor.tagline ? (
                      <span className="truncate text-xs text-cream/65">{actor.tagline}</span>
                    ) : null}
                  </div>
                  <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-xs text-cream/60">
                    <span>/actors/{actor.slug}</span>
                    <span aria-hidden>·</span>
                    <span>{tl.showCount(showCountByActor.get(actor.id) ?? 0)}</span>
                  </p>
                </div>

                <Icon
                  name="chevron-right"
                  size={16}
                  className="hidden shrink-0 text-cream/55 sm:block"
                />
                <form action={deleteActor.bind(null, actor.id)} className="relative z-10 shrink-0">
                  <ConfirmDeleteButton message={tl.deleteConfirm(actor.name)}>
                    {tl.delete}
                    <span className="sr-only">: {actor.name}</span>
                  </ConfirmDeleteButton>
                </form>
              </FilterItem>
            ))}
          </ul>
        </RowFilter>
      )}
    </div>
  );
}
