import type { Metadata } from "next";
import { isNull } from "drizzle-orm";
import { db } from "@/db";
import { shows } from "@/db/schema";
import { requireAdmin } from "@/lib/admin";
import { loadTrackedLinks } from "@/lib/admin-analytics";
import { formatAdminDate, formatAdminDateTime, formatAdminNumber } from "@/lib/admin-format";
import { getAdminDict } from "@/lib/i18n/admin-server";
import { linkTargetHealth, type ShowStatus } from "@/lib/link-target-health";
import { SITE_URL } from "@/lib/seo";
import { AdminPageHeader, Badge, EmptyState, Panel } from "@/components/admin/ui";
import { LinkForm } from "@/components/admin/link-form";
import { CopyButton } from "@/components/admin/copy-button";
import { ConfirmDeleteButton } from "@/components/admin/confirm-delete-button";
import { archiveMarketingLink, createMarketingLink } from "./actions";

// Always reflect the live links table + session stats.
export const dynamic = "force-dynamic";

const DAY_MS = 24 * 60 * 60 * 1000;

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getAdminDict();
  return { title: t.pageTitle.links };
}

export default async function LinksPage() {
  await requireAdmin();
  const { locale, t } = await getAdminDict();
  const tl = t.links;
  const now = new Date();
  const [links, showsList] = await Promise.all([
    // Fixed 30-day stats window — the dashboard's tracked-links panel is the
    // filterable view; this page is for creating and copying links.
    loadTrackedLinks({ from: new Date(now.getTime() - 30 * DAY_MS), to: now }),
    // Every show that is not deleted, WITH its status (#512): the form flags
    // drafts as targets, and the table flags links whose show no longer
    // opens. One read for both, so they agree.
    db
      .select({ slug: shows.slug, title: shows.title, status: shows.status })
      .from(shows)
      .where(isNull(shows.deletedAt))
      .orderBy(shows.title),
  ]);

  const statusBySlug = new Map<string, ShowStatus>(showsList.map((s) => [s.slug, s.status]));
  const num = (n: number) => formatAdminNumber(n, locale);

  return (
    <div className="space-y-6">
      <AdminPageHeader kicker={tl.eyebrow} title={tl.heading} subtitle={tl.sub} />

      <LinkForm action={createMarketingLink} shows={showsList} origin={SITE_URL} />

      <Panel kicker={tl.tableKicker} title={tl.tableTitle} hint={tl.tableHint}>
        {links.length === 0 ? (
          <EmptyState title={tl.empty} />
        ) : (
          // Fits the admin column (#512): the tertiary columns drop out on
          // narrow screens and the target moves under the name; the actions
          // never do. The scroll box is only a last resort.
          <div className="-mx-5 overflow-x-auto sm:-mx-6">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="text-[11px] uppercase tracking-[0.08em] text-cream/60">
                  <th className="px-5 py-2 text-left font-semibold sm:px-6">{tl.colName}</th>
                  <th className="hidden px-3 py-2 text-left font-semibold md:table-cell">
                    {tl.colTarget}
                  </th>
                  <th className="hidden px-3 py-2 text-left font-semibold lg:table-cell">
                    {tl.colCreated}
                  </th>
                  <th className="px-3 py-2 text-right font-semibold">{tl.colSessions30}</th>
                  <th className="hidden px-3 py-2 text-right font-semibold md:table-cell">
                    {tl.colPlayed}
                  </th>
                  <th className="hidden px-3 py-2 text-right font-semibold sm:table-cell">
                    {tl.colSignups}
                  </th>
                  <th className="hidden px-3 py-2 text-right font-semibold lg:table-cell">
                    {tl.colAllTime}
                  </th>
                  <th className="px-5 py-2 sm:px-6" />
                </tr>
              </thead>
              <tbody>
                {links.map((l) => {
                  const health = linkTargetHealth(l.targetPath, statusBySlug);
                  const target = (
                    <>
                      <span className="break-all font-mono text-xs text-cream/75">
                        {l.targetPath}
                      </span>
                      {health === "unpublished" ? (
                        <Badge tone="amber" className="ml-2 align-middle">
                          {tl.healthUnpublished}
                        </Badge>
                      ) : health === "missing" ? (
                        <Badge tone="red" className="ml-2 align-middle">
                          {tl.healthMissing}
                        </Badge>
                      ) : null}
                    </>
                  );
                  return (
                    <tr key={l.id} className="border-t border-white/[0.06] align-top">
                      <td className="px-5 py-3 sm:px-6">
                        <p className="text-sm font-semibold text-cream">{l.name}</p>
                        <p className="mt-0.5 break-all font-mono text-xs text-cream/60">
                          {l.source} · {l.medium} · {l.campaign}
                        </p>
                        {/* Narrow screens: the target under the name. */}
                        <p className="mt-1 md:hidden">{target}</p>
                      </td>
                      <td className="hidden px-3 py-3 md:table-cell">{target}</td>
                      <td className="hidden whitespace-nowrap px-3 py-3 text-xs text-cream/70 lg:table-cell">
                        <time
                          dateTime={l.createdAt.toISOString()}
                          title={formatAdminDateTime(l.createdAt, locale)}
                        >
                          {formatAdminDate(l.createdAt, locale)}
                        </time>
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-xs tabular-nums text-cream/85">
                        {num(l.sessions)}
                      </td>
                      <td className="hidden px-3 py-3 text-right font-mono text-xs tabular-nums text-cream/70 md:table-cell">
                        {num(l.played)}
                      </td>
                      <td className="hidden px-3 py-3 text-right font-mono text-xs tabular-nums text-cream/85 sm:table-cell">
                        {num(l.signups)}
                      </td>
                      <td className="hidden px-3 py-3 text-right font-mono text-xs tabular-nums text-cream/70 lg:table-cell">
                        {num(l.allTimeSessions)}
                      </td>
                      <td className="px-5 py-3 text-right sm:px-6">
                        <div className="flex flex-wrap items-start justify-end gap-2">
                          <CopyButton value={l.url} name={l.name} />
                          <form action={archiveMarketingLink.bind(null, l.id)}>
                            <ConfirmDeleteButton
                              message={tl.archiveConfirm(l.name)}
                              confirmLabel={tl.archive}
                              pendingLabel={tl.archivePending}
                            >
                              {tl.archive}
                            </ConfirmDeleteButton>
                          </form>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-4 text-xs leading-relaxed text-cream/60">{tl.healthHint}</p>
        <p className="mt-1.5 text-xs leading-relaxed text-cream/60">{tl.consentNote}</p>
      </Panel>
    </div>
  );
}
