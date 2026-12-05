import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { ideaSubmissions, shows } from "@/db/schema";
import { requireAdmin } from "@/lib/admin";
import { formatAdminAge, formatAdminDateTime } from "@/lib/admin-format";
import { neighbourQueries } from "@/lib/admin-neighbours";
import { getAdminDict } from "@/lib/i18n/admin-server";
import { isUuid } from "@/lib/is-uuid";
import { AdminPageHeader, Panel } from "@/components/admin/ui";
import { DangerPanel } from "@/components/admin/ui-server";
import { RecordDeleteForm } from "@/components/admin/record-delete-form";
import { RecordPager } from "@/components/admin/record-pager";
import { deleteIdeaSubmission } from "../actions";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getAdminDict();
  return { title: t.pageTitle.idea };
}

function touch(
  source: string | null,
  medium: string | null,
  campaign: string | null,
): string {
  if (!source && !medium && !campaign) return "—";
  return `${source ?? "—"} · ${medium ?? "—"} · ${campaign ?? "—"}`;
}

// One idea, read-only (#297). Everything a fan typed is rendered as a React
// text child — no dangerouslySetInnerHTML, no auto-linking (a URL in a story
// stays inert text), and the address is plain text, not a mailto: link. The
// only links on the page are ours: the series (a live show's admin page)
// and previous / next — by id, never by anything the fan typed.
export default async function IdeaDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await requireAdmin();
  const { id } = await params;
  // A malformed id never reaches Postgres (a 22P02 there is a 500).
  if (!isUuid(id)) notFound();
  const { locale, t } = await getAdminDict();
  const tl = t.ideasList;
  const td = t.ideaDetail;

  const [idea] = await db
    .select({
      id: ideaSubmissions.id,
      createdAt: ideaSubmissions.createdAt,
      kind: ideaSubmissions.kind,
      showId: shows.id,
      showTitle: shows.title,
      showDeletedAt: shows.deletedAt,
      workingTitle: ideaSubmissions.workingTitle,
      logline: ideaSubmissions.logline,
      story: ideaSubmissions.story,
      authorName: ideaSubmissions.authorName,
      email: ideaSubmissions.email,
      locale: ideaSubmissions.locale,
      marketingOptIn: ideaSubmissions.marketingOptIn,
      termsVersion: ideaSubmissions.termsVersion,
      firstSource: ideaSubmissions.attributionFirstSource,
      firstMedium: ideaSubmissions.attributionFirstMedium,
      firstCampaign: ideaSubmissions.attributionFirstCampaign,
      lastSource: ideaSubmissions.attributionLastSource,
      lastMedium: ideaSubmissions.attributionLastMedium,
      lastCampaign: ideaSubmissions.attributionLastCampaign,
    })
    .from(ideaSubmissions)
    .leftJoin(shows, eq(ideaSubmissions.showId, shows.id))
    .where(eq(ideaSubmissions.id, id))
    .limit(1);
  if (!idea) notFound();

  // The rows on either side in the list's own order (lib/admin-neighbours).
  const around = neighbourQueries(
    ideaSubmissions.createdAt,
    ideaSubmissions.id,
    db
      .select({ createdAt: ideaSubmissions.createdAt })
      .from(ideaSubmissions)
      .where(eq(ideaSubmissions.id, idea.id)),
    idea.id,
  );
  const [[newer], [older]] = await Promise.all(
    [around.newer, around.older].map((side) =>
      db
        .select({ id: ideaSubmissions.id })
        .from(ideaSubmissions)
        .where(side.where)
        .orderBy(...side.orderBy)
        .limit(1),
    ),
  );

  const label = idea.workingTitle ?? `${td.untitled} · ${idea.id.slice(0, 8)}`;
  // A continuation links to its show — unless the show is gone: a
  // hard-deleted one left no row, a soft-deleted one has no admin page.
  const series =
    idea.kind === "new_series" ? (
      tl.newSeries
    ) : idea.showId && idea.showTitle && !idea.showDeletedAt ? (
      <Link
        href={`/admin/shows/${idea.showId}`}
        className="rounded-sm font-semibold text-gold underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70"
      >
        {idea.showTitle}
      </Link>
    ) : (
      (idea.showTitle ?? tl.showGone)
    );

  return (
    <div className="mx-auto max-w-4xl space-y-7">
      <AdminPageHeader
        crumbs={[{ label: td.back, href: "/admin/ideas" }]}
        crumbsLabel={t.adminUi.breadcrumbs}
        kicker={
          idea.kind === "new_series"
            ? td.kickerNewSeries
            : td.kickerContinuation
        }
        title={idea.workingTitle ?? td.untitled}
        subtitle={
          <>
            <time
              dateTime={idea.createdAt.toISOString()}
              className="text-cream/75"
            >
              {td.received(formatAdminDateTime(idea.createdAt, locale))}
            </time>
            {" · "}
            {formatAdminAge(idea.createdAt, new Date(), locale)}
          </>
        }
        actions={
          <RecordPager
            label={td.pagerLabel}
            newerHref={newer ? `/admin/ideas/${newer.id}` : null}
            olderHref={older ? `/admin/ideas/${older.id}` : null}
            newerLabel={td.newer}
            olderLabel={td.older}
          />
        }
      />

      <Panel kicker={td.pitchKicker} title={td.pitchTitle}>
        <dl className="space-y-4">
          <Row label={td.seriesLabel}>{series}</Row>
          <Row label={td.workingTitleLabel}>{idea.workingTitle ?? "—"}</Row>
          <Row label={td.loglineLabel}>
            <p className="whitespace-pre-wrap break-words">{idea.logline}</p>
          </Row>
        </dl>
      </Panel>

      <Panel kicker={td.storyKicker} title={td.storyTitle} hint={td.storyHint}>
        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-cream/85">
          {idea.story}
        </p>
      </Panel>

      <Panel kicker={td.authorKicker} title={td.authorTitle}>
        <dl className="space-y-4">
          <Row label={td.nameLabel}>{idea.authorName}</Row>
          <Row label={td.emailLabel}>
            <span className="break-all font-mono text-xs">{idea.email}</span>
          </Row>
          <Row label={td.localeLabel}>
            <span className="font-mono text-xs uppercase">{idea.locale}</span>
          </Row>
          <Row label={td.marketingLabel}>
            {idea.marketingOptIn ? tl.yes : tl.no}
          </Row>
          <Row label={td.termsLabel}>
            <span className="font-mono text-xs">{idea.termsVersion}</span>
          </Row>
          <Row label={td.idLabel}>
            <span className="font-mono text-xs">{idea.id}</span>
          </Row>
        </dl>
      </Panel>

      <Panel
        kicker={td.attributionKicker}
        title={td.attributionTitle}
        hint={td.attributionHint}
      >
        <dl className="space-y-4">
          <Row label={td.firstTouch}>
            <span className="font-mono text-xs">
              {touch(idea.firstSource, idea.firstMedium, idea.firstCampaign)}
            </span>
          </Row>
          <Row label={td.lastTouch}>
            <span className="font-mono text-xs">
              {touch(idea.lastSource, idea.lastMedium, idea.lastCampaign)}
            </span>
          </Row>
        </dl>
      </Panel>

      <DangerPanel description={td.deleteDescription}>
        {/* "detail": this page's own row is gone after the delete, so the
            action leaves for the list instead of re-rendering into
            notFound. */}
        <RecordDeleteForm
          action={deleteIdeaSubmission.bind(null, idea.id, "detail")}
          label={td.deleteThisIdea}
          confirm={td.deleteConfirm(label)}
          failed={td.deleteFailed}
          size="md"
        />
      </DangerPanel>
    </div>
  );
}

function Row({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-[0.08em] text-cream/60">
        {label}
      </dt>
      <dd className="mt-1 text-sm text-cream/85">{children}</dd>
    </div>
  );
}
