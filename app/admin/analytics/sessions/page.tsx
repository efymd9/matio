import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import {
  loadRecentSessions,
  parseSessionsParams,
  sessionReplayUrl,
  SESSIONS_MAX_LIMIT,
  type SessionEvent,
  type SessionSummary,
} from "@/lib/posthog-sessions";
import { getAdminDict } from "@/lib/i18n/admin-server";
import type { AdminDict, AdminLocale } from "@/lib/i18n/admin-dictionaries";
import { formatAdminAge } from "@/lib/admin-format";
import {
  countryNameResolver,
  formatTimeOfDay,
  shortUserId,
} from "@/lib/admin-analytics-rules";
import { AnalyticsTabs } from "@/components/admin/analytics-tabs";
import { AdminPageHeader, adminButton, EmptyState, Panel } from "@/components/admin/ui";

type SearchParams = Record<string, string | string[] | undefined>;
type SessionsDict = AdminDict["analyticsSessions"];

// Live feed — every render re-reads PostHog (60s-cached in the data layer).
export const dynamic = "force-dynamic";

// Static label only — no PostHog read for a tab title.
export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getAdminDict();
  return { title: t.pageTitle.sessions };
}

export default async function SessionsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const { t, locale } = await getAdminDict();
  const td = t.analyticsSessions;
  const sp = await searchParams;
  const { limit } = parseSessionsParams(sp);

  return (
    <div className="space-y-6">
      <AdminPageHeader
        kicker={td.eyebrow}
        title={td.heading}
        subtitle={
          <>
            <p className="text-cream/80">{td.subtitle}</p>
            <p className="mt-1 text-xs text-cream/60">{td.coverageNote}</p>
          </>
        }
      />

      <AnalyticsTabs active="sessions" />

      <Suspense fallback={<ListSkeleton title={td.listTitle} />}>
        <SessionsSection td={td} limit={limit} locale={locale} />
      </Suspense>
    </div>
  );
}

// ---- Data section ----------------------------------------------------------

async function SessionsSection({
  td,
  limit,
  locale,
}: {
  td: SessionsDict;
  limit: number;
  locale: AdminLocale;
}) {
  const res = await loadRecentSessions(limit);

  if (res.status === "not_configured") {
    return (
      <Panel title={td.notConfiguredTitle}>
        <p className="text-sm text-cream/70">{td.notConfiguredBody}</p>
      </Panel>
    );
  }
  if (res.status === "error") {
    return (
      <Panel title={td.listTitle}>
        <div role="alert" className="text-sm text-cream/70">
          {td.loadError}
          <span className="mt-1 block font-mono text-xs text-cream/55">
            {res.message}
          </span>
        </div>
      </Panel>
    );
  }
  if (res.sessions.length === 0) {
    return (
      <Panel title={td.listTitle}>
        <EmptyState title={td.empty} />
      </Panel>
    );
  }

  const countryName = countryNameResolver(locale);
  return (
    <Panel title={`${td.listTitle} (${res.sessions.length})`}>
      <div>
        {res.sessions.map((s) => (
          <SessionRow
            key={s.id}
            s={s}
            td={td}
            now={res.now}
            locale={locale}
            countryName={countryName}
          />
        ))}
      </div>
      {res.sessions.length >= limit && limit < SESSIONS_MAX_LIMIT ? (
        <div className="mt-4 text-center">
          <Link
            href={`/admin/analytics/sessions?n=${Math.min(limit * 2, SESSIONS_MAX_LIMIT)}`}
            className={adminButton({ variant: "secondary", size: "sm" })}
          >
            {td.showMore}
          </Link>
        </div>
      ) : null}
    </Panel>
  );
}

// ---- Session row -----------------------------------------------------------

function SessionRow({
  s,
  td,
  now,
  locale,
  countryName,
}: {
  s: SessionSummary;
  td: SessionsDict;
  now: number;
  locale: AdminLocale;
  countryName: (iso: string) => string;
}) {
  const source = sourceLabel(s, td);
  // Since #466 PostHog holds no email: a session is "signed in" when one of
  // its events carried a Clerk id (lib/posthog-sessions.ts). The id is shown
  // shortened — enough to tell two visits apart, no address anywhere.
  const identified = s.userId != null;
  const replay = s.hasReplay ? sessionReplayUrl(s.id) : null;

  return (
    <details className="group border-b border-white/[0.06] last:border-b-0">
      <summary className="flex cursor-pointer list-none items-center gap-3 rounded-lg py-3.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70 [&::-webkit-details-marker]:hidden">
        <span
          aria-hidden
          className={`h-2 w-2 shrink-0 rounded-full ${
            identified ? "bg-gold" : "bg-cream/30"
          }`}
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="text-sm font-semibold text-cream">
              {identified ? td.signedIn : td.anonymous}
            </span>
            {s.userId ? (
              <span
                className="font-mono text-xs text-cream/60"
                title={td.signedInTitle(s.userId)}
              >
                {shortUserId(s.userId)}
              </span>
            ) : null}
            {s.country ? (
              <span className="text-xs font-semibold text-cream/70">
                {countryName(s.country)}
              </span>
            ) : null}
            <span className={`text-xs font-semibold ${source.cls}`}>
              {source.text}
            </span>
            <span className="text-xs text-cream/60">
              · {formatAdminAge(new Date(s.endedAt), new Date(now), locale)}
            </span>
          </div>
          <div className="mt-1 flex gap-2.5 text-xs text-cream/60">
            <span className="shrink-0">{td.eventsCount(s.eventCount)}</span>
            <span className="shrink-0">{duration(s, td)}</span>
            {s.device ? <span className="shrink-0">{s.device}</span> : null}
            {s.paths.length > 0 ? (
              <span className="truncate">{s.paths.join(" → ")}</span>
            ) : null}
          </div>
        </div>
        <svg
          aria-hidden
          className="shrink-0 text-cream/55 transition-transform group-open:rotate-180"
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </summary>

      <div className="pb-4 pl-1">
        {s.events.map((e, i) => (
          <TimelineItem
            key={i}
            e={e}
            last={i === s.events.length - 1}
            // A truncated timeline's last shown item is NOT the session's
            // latest event — only a complete timeline gets the gold dot.
            latest={i === s.events.length - 1 && s.hiddenEvents === 0}
            td={td}
            locale={locale}
          />
        ))}
        {s.hiddenEvents > 0 ? (
          <p className="ml-7 mt-1 text-xs text-cream/60">
            {td.moreEvents(s.hiddenEvents)}
          </p>
        ) : null}
        <div className="ml-7 mt-2 flex flex-wrap items-center gap-3">
          {s.exitPath ? (
            <span className="text-xs italic text-cream/60">
              {td.endedOn(s.exitPath)}
            </span>
          ) : null}
          {replay ? (
            <a
              href={replay}
              target="_blank"
              rel="noreferrer"
              className="rounded-sm text-xs font-bold text-gold hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70"
            >
              {td.replay}
            </a>
          ) : null}
        </div>
      </div>
    </details>
  );
}

function TimelineItem({
  e,
  last,
  latest,
  td,
  locale,
}: {
  e: SessionEvent;
  /** Last rendered item — terminates the connecting line. */
  last: boolean;
  /** True session end — gets the gold dot. */
  latest: boolean;
  td: SessionsDict;
  locale: AdminLocale;
}) {
  const label =
    (td.eventLabels as Record<string, string>)[e.event] ??
    e.event.replace(/^\$/, "").replace(/_/g, " ");
  return (
    <div className="flex gap-3">
      <div className="flex w-4 shrink-0 flex-col items-center">
        <span
          className={`mt-2 h-1.5 w-1.5 shrink-0 rounded-full ${
            latest ? "bg-gold" : "bg-white/20"
          }`}
        />
        {!last ? <span className="mt-1 w-px flex-1 bg-white/[0.08]" /> : null}
      </div>
      <div className="min-w-0 flex-1 pb-2">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="text-xs font-semibold text-cream">{label}</span>
          {e.showSlug ? (
            <span className="text-xs text-gold/90">/{e.showSlug}</span>
          ) : null}
          {e.episodeNumber != null ? (
            <span className="text-[11px] text-cream/65">
              {td.epShort(e.episodeNumber)}
            </span>
          ) : null}
          {e.mode ? (
            <span className="text-[11px] text-cream/60">{e.mode}</span>
          ) : null}
          {e.auth ? (
            <span className="text-[11px] text-cream/60">{e.auth}</span>
          ) : null}
          {e.path && !e.showSlug ? (
            <span className="max-w-[18rem] truncate text-[11px] text-cream/55">
              {e.path}
            </span>
          ) : null}
        </div>
        <span className="font-mono text-[11px] text-cream/55">
          {formatTimeOfDay(new Date(e.ts), locale)}
        </span>
      </div>
    </div>
  );
}

// ---- Formatting helpers ----------------------------------------------------

function sourceLabel(
  s: SessionSummary,
  td: SessionsDict,
): { text: string; cls: string } {
  if (s.utmSource) {
    const campaign = s.utmCampaign
      ? ` / ${
          s.utmCampaign.length > 12
            ? `${s.utmCampaign.slice(0, 10)}…`
            : s.utmCampaign
        }`
      : "";
    return { text: `${s.utmSource}${campaign}`, cls: "text-gold/90" };
  }
  if (s.referrer) {
    let host = s.referrer;
    try {
      host = new URL(s.referrer).hostname;
    } catch {
      // keep the raw value
    }
    return { text: host, cls: "text-cream/65" };
  }
  return { text: td.direct, cls: "text-cream/60" };
}

function duration(s: SessionSummary, td: SessionsDict): string {
  const sec = Math.max(
    0,
    Math.round(
      (new Date(s.endedAt).getTime() - new Date(s.startedAt).getTime()) / 1000,
    ),
  );
  if (sec < 60) return td.durationSec(sec);
  return td.durationMin(Math.round(sec / 60));
}

// ---- Shells ----------------------------------------------------------------

function ListSkeleton({ title }: { title: string }) {
  return (
    <Panel title={title}>
      <div className="h-64 animate-pulse rounded-lg bg-white/[0.03]" />
    </Panel>
  );
}
