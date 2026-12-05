import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { jobApplications } from "@/db/schema";
import { requireAdmin } from "@/lib/admin";
import { formatAdminAge, formatAdminDateTime } from "@/lib/admin-format";
import { neighbourQueries } from "@/lib/admin-neighbours";
import { VACANCIES, isJobPosition } from "@/lib/careers";
import { getAdminDict } from "@/lib/i18n/admin-server";
import { isUuid } from "@/lib/is-uuid";
import { SOCIAL_PLATFORM_LABELS } from "@/lib/job-application";
import { CandidateLink } from "@/components/admin/candidate-link";
import { RecordDeleteForm } from "@/components/admin/record-delete-form";
import { RecordPager } from "@/components/admin/record-pager";
import { AdminPageHeader, Panel } from "@/components/admin/ui";
import { DangerPanel } from "@/components/admin/ui-server";
import { deleteJobApplication } from "../actions";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getAdminDict();
  return { title: t.pageTitle.application };
}

// One application, read-only (#376). Everything the candidate typed is a
// React text child — no dangerouslySetInnerHTML, no auto-linking of the
// message, and the address is plain text, not a mailto: link. The only
// links of the candidate's are their own http(s) links, through
// CandidateLink; ours are the breadcrumb and previous / next, by id.
//
// `?position=` is the list's role filter, carried over (#512) so previous /
// next and the way back stay inside the role the admin was reading. It is a
// vacancy id or nothing — never anything a candidate typed.
export default async function JobApplicationDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ position?: string | string[] }>;
}) {
  await requireAdmin();
  const { id } = await params;
  // A malformed id never reaches Postgres (a 22P02 there is a 500).
  if (!isUuid(id)) notFound();
  const { position: rawPosition } = await searchParams;
  const position = isJobPosition(rawPosition) ? rawPosition : null;
  const query = position ? `?position=${position}` : "";
  const { locale, t } = await getAdminDict();
  const td = t.careerDetail;

  const [app] = await db
    .select()
    .from(jobApplications)
    .where(eq(jobApplications.id, id))
    .limit(1);
  if (!app) notFound();

  // The rows on either side in the list's own order (lib/admin-neighbours),
  // within the role when the list was filtered.
  const around = neighbourQueries(
    jobApplications.createdAt,
    jobApplications.id,
    db
      .select({ createdAt: jobApplications.createdAt })
      .from(jobApplications)
      .where(eq(jobApplications.id, app.id)),
    app.id,
  );
  const [[newer], [older]] = await Promise.all(
    [around.newer, around.older].map((side) =>
      db
        .select({ id: jobApplications.id })
        .from(jobApplications)
        .where(
          position
            ? and(side.where, eq(jobApplications.position, position))
            : side.where,
        )
        .orderBy(...side.orderBy)
        .limit(1),
    ),
  );

  const role = VACANCIES[app.position];

  return (
    <div className="mx-auto max-w-4xl space-y-7">
      <AdminPageHeader
        crumbs={[{ label: td.back, href: `/admin/careers${query}` }]}
        crumbsLabel={t.adminUi.breadcrumbs}
        kicker={role.title}
        title={app.fullName}
        subtitle={
          <>
            <time dateTime={app.createdAt.toISOString()} className="text-cream/75">
              {td.received(formatAdminDateTime(app.createdAt, locale))}
            </time>
            {" · "}
            {formatAdminAge(app.createdAt, new Date(), locale)}
          </>
        }
        actions={
          <RecordPager
            label={td.pagerLabel}
            newerHref={newer ? `/admin/careers/${newer.id}${query}` : null}
            olderHref={older ? `/admin/careers/${older.id}${query}` : null}
            newerLabel={td.newer}
            olderLabel={td.older}
          />
        }
      />

      <Panel kicker={td.candidateKicker} title={td.candidateTitle}>
        <dl className="space-y-4">
          <Row label={td.positionLabel}>{role.title}</Row>
          <Row label={td.nameLabel}>{app.fullName}</Row>
          <Row label={td.emailLabel}>
            <span className="break-all font-mono text-xs">{app.email}</span>
          </Row>
          <Row label={td.locationLabel}>{app.location}</Row>
          <Row label={td.idLabel}>
            <span className="font-mono text-xs">{app.id}</span>
          </Row>
        </dl>
      </Panel>

      <Panel kicker={td.workKicker} title={td.workTitle} hint={td.workHint}>
        <dl className="space-y-4">
          <Row label={td.linkedinLabel}>
            {app.linkedinUrl ? <CandidateLink value={app.linkedinUrl} /> : td.none}
          </Row>
          <Row label={td.portfolioLabel}>
            {app.portfolioUrl ? <CandidateLink value={app.portfolioUrl} /> : td.none}
          </Row>
          <Row label={td.socialsLabel}>
            {app.socialLinks.length > 0 ? (
              <ul className="space-y-1.5">
                {app.socialLinks.map((s, i) => (
                  <li key={i} className="flex flex-wrap items-baseline gap-2">
                    <span className="text-xs font-semibold uppercase tracking-[0.08em] text-cream/60">
                      {SOCIAL_PLATFORM_LABELS[s.platform] ?? s.platform}
                    </span>
                    <CandidateLink value={s.value} />
                  </li>
                ))}
              </ul>
            ) : (
              td.none
            )}
          </Row>
        </dl>
      </Panel>

      <Panel kicker={td.messageKicker} title={td.messageTitle} hint={td.messageHint}>
        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-cream/85">
          {app.message}
        </p>
      </Panel>

      <DangerPanel description={td.deleteDescription}>
        {/* "detail": this page's own row is gone after the delete, so the
            action leaves for the list — the filtered one when the admin
            came from it — instead of re-rendering into notFound. */}
        <RecordDeleteForm
          action={deleteJobApplication.bind(null, app.id, "detail", position)}
          label={td.deleteThis}
          confirm={td.deleteConfirm(app.fullName, role.shortTitle)}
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
