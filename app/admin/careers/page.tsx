import type { Metadata } from "next";
import Link from "next/link";
import { count, eq } from "drizzle-orm";
import { db } from "@/db";
import { jobApplications } from "@/db/schema";
import { requireAdmin } from "@/lib/admin";
import {
  formatAdminAge,
  formatAdminDateTime,
  formatAdminNumber,
} from "@/lib/admin-format";
import { newestFirst } from "@/lib/admin-neighbours";
import { VACANCIES, VACANCY_LIST, isJobPosition } from "@/lib/careers";
import { getAdminDict } from "@/lib/i18n/admin-server";
import { cn } from "@/lib/utils";
import { AdminPageHeader, EmptyState } from "@/components/admin/ui";
import { FilterItem, RowFilter } from "@/components/admin/row-filter";
import { RecordDeleteForm } from "@/components/admin/record-delete-form";
import { deleteJobApplication } from "./actions";

// Always the live table — an application (or a deletion) shows up on reload.
export const dynamic = "force-dynamic";

// Newest first, capped. No pagination in v1 (docs/registry.md, #376); the
// header says how many rows the cap hides.
const LIST_LIMIT = 500;

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getAdminDict();
  return { title: t.pageTitle.careers };
}

// One grid for the header and the rows (#512): it fits the admin column at
// every width — below md a row is the candidate with the delete beside it;
// md adds the role and the date; lg the address.
const ROW_GRID =
  "grid-cols-[minmax(0,1fr)_auto] md:grid-cols-[minmax(0,1fr)_9rem_7.5rem_auto] lg:grid-cols-[minmax(0,1fr)_10rem_minmax(0,15rem)_8.5rem_auto]";

// /admin/careers — the job applications from /careers (#376), filtered by
// role through `?position=` (a vacancy id; anything else = all). The filter
// is the only query parameter: never an address in a URL — it would land in
// the request logs. The search box filters the rows on the page, in the
// browser only.
export default async function CareersApplicationsPage({
  searchParams,
}: {
  searchParams: Promise<{ position?: string | string[] }>;
}) {
  await requireAdmin();
  const { locale, t } = await getAdminDict();
  const tl = t.careersList;
  const tdt = t.careerDetail;
  const { position: rawPosition } = await searchParams;
  const position = isJobPosition(rawPosition) ? rawPosition : null;
  const now = new Date();

  const [rows, perRole] = await Promise.all([
    // `message` (up to 2,000 characters) and the links are deliberately NOT
    // selected: the list never shows them — the detail page reads one row.
    db
      .select({
        id: jobApplications.id,
        createdAt: jobApplications.createdAt,
        fullName: jobApplications.fullName,
        position: jobApplications.position,
        location: jobApplications.location,
        email: jobApplications.email,
      })
      .from(jobApplications)
      .where(position ? eq(jobApplications.position, position) : undefined)
      // The same order the detail page's previous/next walks.
      .orderBy(...newestFirst(jobApplications.createdAt, jobApplications.id))
      .limit(LIST_LIMIT),
    // Every role's count, unfiltered — the tabs show them all, and the
    // filtered total is one of them.
    db
      .select({ position: jobApplications.position, n: count() })
      .from(jobApplications)
      .groupBy(jobApplications.position),
  ]);

  const byRole = new Map(perRole.map((r) => [r.position, Number(r.n)]));
  const allCount = [...byRole.values()].reduce((a, b) => a + b, 0);
  const total = position ? (byRole.get(position) ?? 0) : allCount;
  // The detail page keeps the filter, so its previous / next stays inside
  // the role (a vacancy id — never anything a candidate typed).
  const query = position ? `?position=${position}` : "";

  const filters: { href: string; label: string; count: number; active: boolean }[] = [
    { href: "/admin/careers", label: tl.filterAll, count: allCount, active: position === null },
    ...VACANCY_LIST.map((v) => ({
      href: `/admin/careers?position=${v.id}`,
      label: v.shortTitle,
      count: byRole.get(v.id) ?? 0,
      active: position === v.id,
    })),
  ];

  return (
    <div className="space-y-6">
      <AdminPageHeader
        kicker={tl.eyebrow}
        title={tl.title}
        subtitle={
          <>
            <p>{tl.sub}</p>
            <p className="mt-1 text-cream/75">{tl.countLine(rows.length, total)}</p>
          </>
        }
      />

      <nav aria-label={tl.filterAria} className="flex flex-wrap gap-2">
        {filters.map((f) => (
          <Link
            key={f.href}
            href={f.href}
            aria-current={f.active ? "page" : undefined}
            className={cn(
              "inline-flex h-9 items-center gap-2 rounded-full border px-3.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70",
              f.active
                ? "border-gold/60 bg-gold/15 text-gold"
                : "border-white/15 text-cream/75 hover:bg-white/[0.06] hover:text-cream",
            )}
          >
            <span>{f.label}</span>
            <span className="rounded-full bg-white/10 px-1.5 font-mono text-[11px] tabular-nums">
              {formatAdminNumber(f.count, locale)}
            </span>
          </Link>
        ))}
      </nav>

      {rows.length === 0 ? (
        <EmptyState title={position ? tl.emptyFiltered : tl.empty} />
      ) : (
        <RowFilter
          items={rows.map((r) => ({
            id: r.id,
            text: [
              r.fullName,
              r.location,
              r.email,
              VACANCIES[r.position].shortTitle,
              VACANCIES[r.position].title,
            ].join(" "),
          }))}
          label={tl.searchLabel}
          placeholder={tl.searchPlaceholder}
          emptyLabel={tl.searchEmpty}
        >
          <div className="overflow-hidden rounded-2xl border border-white/[0.08] bg-white/[0.02]">
            {/* Column names for sighted scanning; each row's cells are
                self-describing, so the header is hidden from assistive tech
                rather than faking table roles. */}
            <div
              aria-hidden
              className={cn(
                "hidden gap-x-4 border-b border-white/[0.06] px-4 py-2.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-cream/60 sm:px-5 md:grid",
                ROW_GRID,
              )}
            >
              <span>{tl.colName}</span>
              <span>{tl.colPosition}</span>
              <span className="hidden lg:block">{tl.colEmail}</span>
              <span>{tl.colReceived}</span>
              <span />
            </div>
            <ul role="list" className="divide-y divide-white/[0.06]">
              {rows.map((r) => {
                const iso = r.createdAt.toISOString();
                const age = formatAdminAge(r.createdAt, now, locale);
                const exact = formatAdminDateTime(r.createdAt, locale);
                const role = VACANCIES[r.position].shortTitle;
                return (
                  <FilterItem
                    key={r.id}
                    id={r.id}
                    className={cn(
                      "relative grid gap-x-4 gap-y-1 px-4 py-3.5 transition-colors hover:bg-white/[0.03] sm:px-5",
                      ROW_GRID,
                    )}
                  >
                    <div className="min-w-0">
                      {/* The whole row opens the application: the link's
                          ::after covers the row; the delete sits above it. */}
                      <Link
                        href={`/admin/careers/${r.id}${query}`}
                        className="block truncate rounded-sm text-sm font-bold text-cream after:absolute after:inset-0 hover:text-gold focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-gold/70"
                      >
                        {r.fullName}
                      </Link>
                      <p className="mt-0.5 break-words text-xs text-cream/70">{r.location}</p>
                      {/* Phone: the role and the age under the name. */}
                      <p className="mt-1 text-xs text-cream/65 md:hidden">
                        <span className="text-gold">{role}</span>
                        {" · "}
                        <time dateTime={iso} title={exact}>
                          {age}
                        </time>
                      </p>
                    </div>
                    <p className="hidden text-xs font-semibold text-gold md:block">{role}</p>
                    <p className="hidden min-w-0 break-all font-mono text-xs text-cream/65 lg:block">
                      {r.email}
                    </p>
                    <div className="hidden md:block">
                      <time dateTime={iso} title={exact} className="text-sm text-cream/85">
                        {age}
                      </time>
                      {/* The exact UTC time stays VISIBLE: a title tooltip
                          would sit under the row link's ::after overlay. */}
                      <p className="mt-0.5 text-xs text-cream/60">{exact}</p>
                    </div>
                    {/* "list": stay here — revalidatePath drops the row. */}
                    <RecordDeleteForm
                      className="relative z-10 self-start"
                      action={deleteJobApplication.bind(null, r.id, "list", position)}
                      label={tdt.delete}
                      confirm={tdt.deleteConfirm(r.fullName, role)}
                      failed={tdt.deleteFailed}
                      context={r.fullName}
                    />
                  </FilterItem>
                );
              })}
            </ul>
          </div>
        </RowFilter>
      )}

      <p className="text-xs leading-relaxed text-cream/60">{tl.retentionNote}</p>
    </div>
  );
}
