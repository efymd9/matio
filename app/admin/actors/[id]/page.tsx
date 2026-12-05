import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { actors, showActors, shows } from "@/db/schema";
import { requireAdmin } from "@/lib/admin";
import { getAdminDict } from "@/lib/i18n/admin-server";
import { isUuid } from "@/lib/is-uuid";
import { Icon } from "@/components/site/icon";
import { ConfirmDeleteButton } from "@/components/admin/confirm-delete-button";
import { ActorForm } from "@/components/admin/actor-form";
import { AdminPageHeader, Badge, EmptyState, Panel, adminButton } from "@/components/admin/ui";
import { DangerPanel } from "@/components/admin/ui-server";
import { deleteActor, updateActor } from "@/app/admin/actions";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getAdminDict();
  return { title: t.pageTitle.actor };
}

export default async function EditActorPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  // The layout checks too; a page that reads data checks for itself (#512).
  await requireAdmin();
  const { id } = await params;
  // `actors.id` is a uuid: a malformed segment (a truncated or pasted link)
  // would be a 22P02 in Postgres — the error page — instead of a 404.
  if (!isUuid(id)) notFound();
  const { t } = await getAdminDict();

  const [actor] = await db
    .select()
    .from(actors)
    .where(eq(actors.id, id))
    .limit(1);

  if (!actor) notFound();

  // Where this actor appears — soft-deleted shows included deliberately so
  // the admin can see (and un-delete-era rows don't silently vanish here);
  // the public surfaces filter on published themselves.
  const appearances = await db
    .select({
      showId: shows.id,
      title: shows.title,
      status: shows.status,
      deletedAt: shows.deletedAt,
      characterName: showActors.characterName,
    })
    .from(showActors)
    .innerJoin(shows, eq(showActors.showId, shows.id))
    .where(eq(showActors.actorId, actor.id))
    .orderBy(asc(shows.title));

  // The same rule as the sitemap: credited on a live, published show.
  const onPublishedShow = appearances.some(
    (a) => a.status === "published" && a.deletedAt === null,
  );

  return (
    <div className="mx-auto max-w-4xl space-y-7">
      <AdminPageHeader
        crumbs={[{ label: t.actorEdit.backToActors, href: "/admin/actors" }]}
        crumbsLabel={t.adminUi.breadcrumbs}
        title={actor.name}
        subtitle={<span className="font-mono text-xs">/actors/{actor.slug}</span>}
        actions={
          <Link
            href={`/actors/${actor.slug}`}
            target="_blank"
            rel="noopener"
            className={adminButton({ variant: "secondary", size: "sm" })}
          >
            {t.actorEdit.viewOnSite}
            <Icon name="chevron-right" size={14} />
          </Link>
        }
      />

      <ActorForm
        action={updateActor.bind(null, actor.id)}
        mode="edit"
        linkedFromPublishedShow={onPublishedShow}
        defaultValues={{
          name: actor.name,
          slug: actor.slug,
          tagline: actor.tagline ?? "",
          bio: actor.bio ?? "",
          avatarImageUrl: actor.avatarImageUrl ?? "",
        }}
      />

      <Panel kicker={t.actorEdit.appearsInKicker} title={t.actorEdit.appearsInTitle}>
        {appearances.length === 0 ? (
          <EmptyState title={t.actorEdit.noAppearances} />
        ) : (
          <ul role="list" className="space-y-2">
            {appearances.map((a) => (
              <li
                key={a.showId}
                className="flex flex-wrap items-center gap-3 rounded-lg border border-white/[0.08] bg-black/20 px-4 py-3"
              >
                <span className="min-w-0 flex-1 text-sm text-cream/85">
                  <span className="font-semibold text-cream">{a.title}</span>
                  {a.characterName ? (
                    <span className="text-cream/65">
                      {" · "}
                      {t.actorEdit.asCharacter(a.characterName)}
                    </span>
                  ) : null}
                </span>
                {a.deletedAt ? (
                  <Badge tone="red">{t.actorEdit.showDeleted}</Badge>
                ) : a.status !== "published" ? (
                  <Badge tone="neutral">{t.statusSelect.draft}</Badge>
                ) : null}
                {/* A deleted show has no admin page to open. */}
                {a.deletedAt ? null : (
                  <Link
                    href={`/admin/shows/${a.showId}`}
                    className={adminButton({ variant: "secondary", size: "sm" })}
                  >
                    {t.actorsList.edit}
                    <Icon name="chevron-right" size={13} />
                  </Link>
                )}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <DangerPanel description={t.actorEdit.deleteActorDescription}>
        <form action={deleteActor.bind(null, actor.id)}>
          <ConfirmDeleteButton message={t.actorEdit.deleteConfirm(actor.name)} size="md">
            {t.actorEdit.deleteThisActor}
          </ConfirmDeleteButton>
        </form>
      </DangerPanel>
    </div>
  );
}
