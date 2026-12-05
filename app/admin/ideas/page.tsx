import type { Metadata } from "next";
import Link from "next/link";
import { count, eq } from "drizzle-orm";
import { db } from "@/db";
import { ideaSubmissions, shows } from "@/db/schema";
import { requireAdmin } from "@/lib/admin";
import { formatAdminAge, formatAdminDateTime } from "@/lib/admin-format";
import { newestFirst } from "@/lib/admin-neighbours";
import { getAdminDict } from "@/lib/i18n/admin-server";
import { cn } from "@/lib/utils";
import { AdminPageHeader, EmptyState } from "@/components/admin/ui";
import { FilterItem, RowFilter } from "@/components/admin/row-filter";
import { RecordDeleteForm } from "@/components/admin/record-delete-form";
import { deleteIdeaSubmission } from "./actions";

// Always the live table — a fan's idea (or a deletion) shows up on reload.
export const dynamic = "force-dynamic";

// Newest first, capped. No pagination in v1 (docs/registry.md, #297); the
// header says how many rows the cap hides.
const LIST_LIMIT = 500;

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getAdminDict();
  return { title: t.pageTitle.ideas };
}

// One grid for the column header and every row, so they line up. It FITS
// the admin column at every width (#512 — the old ten-column table was
// 1180px wide inside a 1102px box and hid its delete buttons behind a
// scrollbar): below md a row is the pitch with its delete beside it; md
// adds the author and the date; lg adds the first touch.
const ROW_GRID =
  "grid-cols-[minmax(0,1fr)_auto] md:grid-cols-[minmax(0,1fr)_minmax(0,11rem)_7.5rem_auto] lg:grid-cols-[minmax(0,1fr)_minmax(0,14rem)_8.5rem_minmax(0,10rem)_auto]";

export default async function IdeasPage() {
  await requireAdmin();
  const { locale, t } = await getAdminDict();
  const tl = t.ideasList;
  const td = t.ideaDetail;
  const now = new Date();

  const [rows, [{ total }]] = await Promise.all([
    // `story` is deliberately NOT selected: up to 10,000 characters a row ×
    // 500 rows is a heavy page for a column the list never shows. The detail
    // page reads it for one row — with the locale and the opt-in, which the
    // list no longer prints.
    db
      .select({
        id: ideaSubmissions.id,
        createdAt: ideaSubmissions.createdAt,
        kind: ideaSubmissions.kind,
        showTitle: shows.title,
        workingTitle: ideaSubmissions.workingTitle,
        logline: ideaSubmissions.logline,
        authorName: ideaSubmissions.authorName,
        email: ideaSubmissions.email,
        firstSource: ideaSubmissions.attributionFirstSource,
        firstCampaign: ideaSubmissions.attributionFirstCampaign,
      })
      .from(ideaSubmissions)
      .leftJoin(shows, eq(ideaSubmissions.showId, shows.id))
      // The same order the detail page's previous/next walks.
      .orderBy(...newestFirst(ideaSubmissions.createdAt, ideaSubmissions.id))
      .limit(LIST_LIMIT),
    db.select({ total: count() }).from(ideaSubmissions),
  ]);

  const series = (r: (typeof rows)[number]) =>
    r.kind === "new_series" ? tl.newSeries : (r.showTitle ?? tl.showGone);
  // How a row is named in its delete dialog: the working title, or — for an
  // untitled pitch — the start of its id. Never the address.
  const rowLabel = (r: (typeof rows)[number]) =>
    r.workingTitle ?? `${td.untitled} · ${r.id.slice(0, 8)}`;

  return (
    <div className="space-y-6">
      <AdminPageHeader
        kicker={tl.eyebrow}
        title={tl.title}
        subtitle={
          <>
            <p>{tl.sub}</p>
            <p className="mt-1 text-cream/75">{tl.countLine(rows.length, Number(total))}</p>
          </>
        }
      />

      {rows.length === 0 ? (
        <EmptyState title={tl.empty} />
      ) : (
        <RowFilter
          items={rows.map((r) => ({
            id: r.id,
            text: [
              r.workingTitle,
              r.logline,
              r.authorName,
              r.email,
              series(r),
              r.firstSource,
              r.firstCampaign,
            ]
              .filter(Boolean)
              .join(" "),
          }))}
          label={tl.searchLabel}
          placeholder={tl.searchPlaceholder}
          emptyLabel={tl.searchEmpty}
        >
          <div className="overflow-hidden rounded-2xl border border-white/[0.08] bg-white/[0.02]">
            {/* Column names for sighted scanning; each row's cells are
                self-describing (a title, a name, a date), so the header is
                hidden from assistive tech rather than faking table roles. */}
            <div
              aria-hidden
              className={cn(
                "hidden gap-x-4 border-b border-white/[0.06] px-4 py-2.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-cream/60 sm:px-5 md:grid",
                ROW_GRID,
              )}
            >
              <span>{tl.colPitch}</span>
              <span>{tl.colAuthor}</span>
              <span>{tl.colReceived}</span>
              <span className="hidden lg:block">{tl.colSource}</span>
              <span />
            </div>
            <ul role="list" className="divide-y divide-white/[0.06]">
              {rows.map((r) => {
                const iso = r.createdAt.toISOString();
                const age = formatAdminAge(r.createdAt, now, locale);
                const exact = formatAdminDateTime(r.createdAt, locale);
                const label = rowLabel(r);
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
                      <p className="text-[11px] font-semibold uppercase tracking-[0.08em]">
                        {r.kind === "new_series" ? (
                          <span className="text-gold">{tl.newSeries}</span>
                        ) : (
                          <span className="text-cream/60">
                            {tl.continuation}
                            {" · "}
                            <span className="normal-case tracking-normal text-cream/85">
                              {r.showTitle ?? tl.showGone}
                            </span>
                          </span>
                        )}
                      </p>
                      {/* The whole row opens the idea: the link's ::after
                          covers the row; the delete sits above it (z-10). */}
                      <Link
                        href={`/admin/ideas/${r.id}`}
                        className="mt-0.5 block truncate rounded-sm text-sm font-bold text-cream after:absolute after:inset-0 hover:text-gold focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-gold/70"
                      >
                        {r.workingTitle ?? td.untitled}
                      </Link>
                      <p className="mt-0.5 line-clamp-2 break-words text-xs leading-relaxed text-cream/70">
                        {r.logline}
                      </p>
                      {/* Phone: the author and the age under the pitch. */}
                      <p className="mt-1 text-xs text-cream/65 md:hidden">
                        {r.authorName}
                        {" · "}
                        <time dateTime={iso} title={exact}>
                          {age}
                        </time>
                      </p>
                    </div>
                    <div className="hidden min-w-0 md:block">
                      <p className="break-words text-sm text-cream/85">{r.authorName}</p>
                      <p className="mt-0.5 break-all font-mono text-xs text-cream/65">
                        {r.email}
                      </p>
                    </div>
                    <div className="hidden md:block">
                      <time dateTime={iso} title={exact} className="text-sm text-cream/85">
                        {age}
                      </time>
                      {/* The exact UTC time stays VISIBLE: a title tooltip
                          would sit under the row link's ::after overlay. */}
                      <p className="mt-0.5 text-xs text-cream/60">{exact}</p>
                    </div>
                    <p className="hidden min-w-0 break-words font-mono text-xs text-cream/65 lg:block">
                      {r.firstSource || r.firstCampaign
                        ? `${r.firstSource ?? "—"} · ${r.firstCampaign ?? "—"}`
                        : "—"}
                    </p>
                    {/* "list": stay here — revalidatePath drops the row. */}
                    <RecordDeleteForm
                      className="relative z-10 self-start"
                      action={deleteIdeaSubmission.bind(null, r.id, "list")}
                      label={tl.delete}
                      confirm={tl.deleteConfirm(label)}
                      failed={tl.deleteFailed}
                      context={label}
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
