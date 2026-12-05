import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import {
  loadContentTable,
  loadCountryOptions,
  loadPulse,
  loadReleaseStats,
  loadRetentionCurve,
  loadSourceGeoMatrix,
  loadSpecFunnel,
  loadSpecGeo,
  loadSpecKpis,
  loadWatchTimeWidget,
  parseSpecFilters,
  shapeReleaseRetention,
  type ContentRow,
  type SpecFilters,
} from "@/lib/admin-analytics-v2";
import {
  BLOCK_FILTER_SCOPE,
  describeFilterScope,
  SOURCE_BUCKETS,
  sourceBucketLabel,
  type BlockKey,
} from "@/lib/analytics-spec-shared";
import {
  countryNameResolver,
  curveSummary,
  formatPercentValue,
  formatShortDay,
  pulseSummary,
  rateCell,
  SMALL_SAMPLE_MIN,
  specFiltersNarrowed,
  trailingDays,
  type RateCell,
} from "@/lib/admin-analytics-rules";
import { formatAdminDate, formatAdminNumber } from "@/lib/admin-format";
import { paymentsEnabled } from "@/lib/free-mode";
import { resolveAnalyticsView } from "@/lib/admin-analytics-view";
import { getAdminDict } from "@/lib/i18n/admin-server";
import type { AdminDict, AdminLocale } from "@/lib/i18n/admin-dictionaries";
import { FunnelChart, KpiTile } from "@/components/admin/charts";
import {
  DurationCompletionPlot,
  PulseChart,
  RetentionCurveChart,
} from "@/components/admin/spec-charts";
import { AnalyticsTabs } from "@/components/admin/analytics-tabs";
import {
  SpecAnalyticsFilters,
  SpecFiltersProvider,
  SpecPendingRegion,
  SpecWindowToggle,
} from "@/components/admin/spec-filters";
import BlockErrorBoundary from "@/components/admin/block-error-boundary";
import { WorldMap } from "@/components/admin/world-map";
import { AdminPageHeader, adminButton, EmptyState, Panel } from "@/components/admin/ui";
import { WORLD_TILE_GRID } from "@/lib/world-map-grid";
import { LegacyDashboard } from "./legacy-dashboard";

type SearchParams = Record<string, string | string[] | undefined>;
type SpecDict = AdminDict["analyticsSpec"];

export const dynamic = "force-dynamic";

// Static label only — no DB read for a tab title.
export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getAdminDict();
  return { title: t.pageTitle.analytics };
}

// English names from the tile grid — the fallback when Intl does not know a
// code. The displayed names come from Intl.DisplayNames in the admin locale.
const GRID_NAMES: Record<string, string> = Object.fromEntries(
  Object.entries(WORLD_TILE_GRID).map(([iso, tile]) => [iso, tile.name]),
);

function countryLabel(
  iso: string | null | undefined,
  name: (iso: string) => string,
  unknownLabel: string,
): string {
  return iso ? name(iso) : unknownLabel;
}

// Serialize the current filter state back into a query string, with a
// patch — used by the episode-table links so selecting a curve keeps the
// period/source/geo intact.
function qs(f: SpecFilters, patch: Record<string, string | null>): string {
  const params = new URLSearchParams();
  if (f.preset !== "30d") params.set("range", f.preset);
  if (f.customFrom) params.set("from", f.customFrom);
  if (f.customTo) params.set("to", f.customTo);
  if (f.source !== "all") params.set("src", f.source);
  if (f.country !== "all") params.set("geo", f.country);
  if (f.window !== 7) params.set("w", String(f.window));
  if (f.episode) params.set("ep", f.episode);
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) params.delete(k);
    else params.set(k, v);
  }
  const s = params.toString();
  return s ? `?${s}` : "?";
}

function scopeLine(block: BlockKey, ts: SpecDict): string {
  return describeFilterScope(BLOCK_FILTER_SCOPE[block], {
    period: ts.scopePeriod,
    source: ts.scopeSource,
    country: ts.scopeCountry,
    applies: ts.scopeApplies,
    ignores: ts.scopeIgnores,
  });
}

export default async function AnalyticsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await searchParams;
  // The retention dashboard below is THE dashboard in both modes; the
  // pre-2026-07-18 legacy page (MRR, subscription mix, paid funnels) stays
  // reachable in paid mode via ?view=legacy — see lib/admin-analytics-view.
  if (resolveAnalyticsView(paymentsEnabled(), sp.view) === "legacy") {
    return <LegacyDashboard searchParams={searchParams} />;
  }

  // The country list only feeds the filter dropdown: a failure there must
  // not take the page down (it used to, being awaited outside every block).
  // Started first so it runs alongside the dictionary read.
  const countriesPromise = loadCountryOptions().catch(() => [] as string[]);
  const { t, locale } = await getAdminDict();
  const ts = t.analyticsSpec;
  const f = parseSpecFilters(sp, new Date());
  const countries = await countriesPromise;
  const countryName = countryNameResolver(locale, GRID_NAMES);
  const countryNames = Object.fromEntries(countries.map((c) => [c, countryName(c)]));
  const sourceWords = { direct: ts.sourceDirect, other: ts.sourceOther };

  const selection = [
    ts.selectionSummary(formatAdminDate(f.from, locale), formatAdminDate(f.to, locale)),
    f.source !== "all" ? sourceBucketLabel(f.source, sourceWords) : null,
    f.country !== "all" ? countryName(f.country) : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="space-y-6">
      <AdminPageHeader
        kicker={ts.eyebrow}
        title={ts.heading}
        subtitle={
          <>
            <p className="text-cream/80">{selection}</p>
            <p className="mt-1 text-xs text-cream/60">{ts.ledgerNote}</p>
          </>
        }
      />

      <AnalyticsTabs active="overview" />

      <SpecFiltersProvider>
        <div className="space-y-6">
          <SpecAnalyticsFilters
            filters={f}
            countries={countries}
            countryNames={countryNames}
          />

          <SpecPendingRegion>
            <Block title={ts.kpiRowTitle} ts={ts}>
              <Suspense fallback={<RowSkeleton n={4} />}>
                <KpiRow f={f} />
              </Suspense>
            </Block>

            <Block title={ts.sectionPulse} ts={ts}>
              <Suspense fallback={<SectionSkeleton title={ts.sectionPulse} />}>
                <PulseSection f={f} />
              </Suspense>
            </Block>

            <Block title={ts.sectionFunnel} ts={ts}>
              <Suspense fallback={<SectionSkeleton title={ts.sectionFunnel} />}>
                <FunnelSection f={f} />
              </Suspense>
            </Block>

            <Block title={ts.sectionGeo} ts={ts}>
              <Suspense fallback={<SectionSkeleton title={ts.sectionGeo} />}>
                <GeoSection f={f} />
              </Suspense>
            </Block>

            <Block title={ts.sectionMatrix} ts={ts}>
              <Suspense fallback={<SectionSkeleton title={ts.sectionMatrix} />}>
                <MatrixSection f={f} />
              </Suspense>
            </Block>

            <Block title={ts.sectionContent} ts={ts}>
              <Suspense fallback={<SectionSkeleton title={ts.sectionContent} />}>
                <ContentSection f={f} />
              </Suspense>
            </Block>

            <Block title={ts.sectionRelease} ts={ts}>
              <Suspense fallback={<SectionSkeleton title={ts.sectionRelease} />}>
                <ReleaseSection f={f} />
              </Suspense>
            </Block>
          </SpecPendingRegion>
        </div>
      </SpecFiltersProvider>
    </div>
  );
}

// One block = its own error boundary around its own Suspense island: a
// failing loader shows a small retry card in place of THAT block only.
function Block({
  title,
  ts,
  children,
}: {
  title: string;
  ts: SpecDict;
  children: React.ReactNode;
}) {
  return (
    <BlockErrorBoundary
      title={title}
      message={ts.blockError}
      retryLabel={ts.blockRetry}
    >
      {children}
    </BlockErrorBoundary>
  );
}

// ---- Presentation helpers --------------------------------------------------

function pct(v: number | null, locale: AdminLocale, ts: SpecDict): string {
  return formatPercentValue(v, locale) ?? ts.na;
}

/** A rate that knows its sample size: "—" with nothing to divide by, the
 *  raw fraction under SMALL_SAMPLE_MIN, the percentage above it. */
function RateText({
  cell,
  locale,
  ts,
}: {
  cell: RateCell;
  locale: AdminLocale;
  ts: SpecDict;
}) {
  if (cell.kind === "none") return <>{ts.na}</>;
  if (cell.kind === "small") {
    const title = ts.smallSampleTitle(cell.part, cell.whole);
    return (
      <span className="text-cream/55" title={title}>
        <span aria-hidden>{`${cell.part}/${cell.whole}`}</span>
        <span className="sr-only">{title}</span>
      </span>
    );
  }
  return <>{pct(cell.percent, locale, ts)}</>;
}

/** "No data for the selected period and filters" — with a reset offer when
 *  a source/country filter may be the reason. */
function NoData({ f, ts }: { f: SpecFilters; ts: SpecDict }) {
  return (
    <EmptyState
      title={ts.freshNote}
      action={
        specFiltersNarrowed(f) ? (
          <Link
            href="/admin/analytics"
            className={adminButton({ variant: "secondary", size: "sm" })}
          >
            {ts.resetFilters}
          </Link>
        ) : undefined
      }
    />
  );
}

// ---- Block 1: KPI row ------------------------------------------------------

async function KpiRow({ f }: { f: SpecFilters }) {
  const { t, locale } = await getAdminDict();
  const ts = t.analyticsSpec;
  const k = await loadSpecKpis(f);
  return (
    <section aria-label={ts.kpiRowTitle} className="space-y-2">
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <KpiTile
          label={ts.kpiVisits}
          value={formatAdminNumber(k.visits.current, locale)}
          current={k.visits.current}
          prev={k.visits.previous}
          hint={ts.kpiVisitsHint}
        />
        <KpiTile
          label={ts.kpiRegistrations}
          value={formatAdminNumber(k.registrations.current, locale)}
          current={k.registrations.current}
          prev={k.registrations.previous}
          sub={
            k.registrations.conversion != null
              ? ts.kpiConversion(pct(k.registrations.conversion, locale, ts))
              : undefined
          }
          hint={ts.kpiRegistrationsHint}
        />
        <KpiTile
          label={ts.kpiNorthStar}
          value={pct(k.northStar.current, locale, ts)}
          current={k.northStar.current}
          prev={k.northStar.previous}
          deltaKind="rate"
          sub={ts.kpiNorthStarSub(k.northStar.deepWatchers, k.northStar.newUsers)}
          hint={ts.kpiNorthStarHint}
        />
        <KpiTile
          label={ts.kpiReleaseRetention}
          value={pct(k.releaseRetention.current, locale, ts)}
          current={k.releaseRetention.current}
          prev={k.releaseRetention.previous}
          deltaKind="rate"
          sub={ts.kpiReleaseRetentionSub(
            k.releaseRetention.returned,
            k.releaseRetention.finishers,
          )}
          hint={ts.kpiReleaseRetentionHint}
        />
      </div>
      <p className="text-xs text-cream/55">{scopeLine("kpis", ts)}</p>
    </section>
  );
}

// ---- Block 2: active audience ----------------------------------------------

async function PulseSection({ f }: { f: SpecFilters }) {
  const { t, locale } = await getAdminDict();
  const ts = t.analyticsSpec;
  const pulse = await loadPulse(f);
  const net = pulse.netWeek.new - pulse.netWeek.lost;
  const hasData = pulse.points.some(
    (p) => p.wau > 0 || p.newUsers > 0 || p.lost > 0,
  );
  const sum = pulseSummary(pulse.points);
  const day = (d: string | null) => (d ? formatShortDay(d, locale) : ts.na);
  return (
    <Section
      title={ts.sectionPulse}
      hint={ts.pulseHint(pulse.windowDays)}
      scope={scopeLine("pulse", ts)}
      right={<SpecWindowToggle days={f.window} />}
    >
      {hasData ? (
        <>
          <div className="mb-3 flex items-baseline gap-3">
            <p className="text-2xl font-extrabold tracking-tight text-cream">
              {net > 0 ? `+${net}` : net}
            </p>
            <p className="text-sm text-cream/65">
              {ts.pulseNetWeek(
                pulse.netWeek.new,
                pulse.netWeek.lost,
                trailingDays(pulse.points.length),
              )}
            </p>
          </div>
          <PulseChart
            data={pulse}
            formatDay={(d) => formatShortDay(d, locale)}
            labels={{
              wau: ts.pulseWau(pulse.windowDays),
              newUsers: ts.pulseNew,
              returning: ts.pulseReturning,
              lost: ts.pulseLost,
              release: ts.pulseRelease,
              summary: ts.pulseAria(
                day(sum.firstDay),
                day(sum.lastDay),
                sum.peakWau,
                day(sum.peakDay),
                sum.newTotal,
                sum.lostTotal,
              ),
            }}
          />
        </>
      ) : (
        <NoData f={f} ts={ts} />
      )}
    </Section>
  );
}

// ---- Block 3: funnel -------------------------------------------------------

async function FunnelSection({ f }: { f: SpecFilters }) {
  const { t } = await getAdminDict();
  const ts = t.analyticsSpec;
  const fu = await loadSpecFunnel(f);
  return (
    <Section title={ts.sectionFunnel} hint={ts.funnelHint} scope={scopeLine("funnel", ts)}>
      {fu.cohort === 0 ? (
        <NoData f={f} ts={ts} />
      ) : (
        <FunnelChart
          steps={[
            {
              label: ts.fVisited,
              value: fu.cohort,
              hint: ts.fVisitedHint(fu.landedHome),
            },
            { label: ts.fShow, value: fu.showViewed },
            { label: ts.fWall, value: fu.wallSeen },
            { label: ts.fRegistered, value: fu.registered },
            { label: ts.fStarted, value: fu.started },
            { label: ts.f25, value: fu.d25 },
            { label: ts.f50, value: fu.d50 },
            { label: ts.f80, value: fu.d80 },
            { label: ts.f100, value: fu.d100 },
          ]}
        />
      )}
    </Section>
  );
}

// ---- Block 4: geo ----------------------------------------------------------

async function GeoSection({ f }: { f: SpecFilters }) {
  const { t, locale } = await getAdminDict();
  const ts = t.analyticsSpec;
  const geo = await loadSpecGeo(f);
  const name = countryNameResolver(locale, GRID_NAMES);
  const rows = geo.rows.filter((r) => r.visits > 0 || r.registrations > 0);
  const shown = rows.slice(0, 12);
  const mapCount = Object.values(geo.mapData).filter((v) => v > 0).length;
  return (
    <Section title={ts.sectionGeo} hint={ts.geoHint} scope={scopeLine("geo", ts)}>
      <div className="grid gap-5 lg:grid-cols-2">
        <WorldMap
          data={geo.mapData}
          emptyLabel={ts.geoEmpty}
          formatValue={(n) => ts.geoMapValue(n)}
          countryName={name}
          ariaLabel={
            mapCount > 0
              ? ts.worldMapAria(ts.worldMapTitle, mapCount)
              : ts.worldMapEmptyAria(ts.worldMapTitle)
          }
        />
        <div className="min-w-0">
          {rows.length === 0 ? (
            <NoData f={f} ts={ts} />
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-white/10 text-[11px] uppercase tracking-wide text-cream/60">
                      <th scope="col" className="py-2 pr-3 font-semibold">{ts.thCountry}</th>
                      <th scope="col" className="py-2 pr-3 text-right font-semibold">{ts.thVisits}</th>
                      <th scope="col" className="py-2 pr-3 text-right font-semibold" title={ts.thConversionHint}>
                        {ts.thConversion}
                      </th>
                      <th scope="col" className="py-2 pr-3 text-right font-semibold" title={ts.thCompletionHint}>
                        {ts.thCompletion}
                      </th>
                      <th scope="col" className="py-2 text-right font-semibold" title={ts.thReleaseRetHint}>
                        {ts.thReleaseRet}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((r) => (
                      <tr key={r.country || "unknown"} className="border-b border-white/[0.04]">
                        <th scope="row" className="py-2 pr-3 text-left font-semibold text-cream">
                          {countryLabel(r.country || null, name, ts.geoUnknown)}
                        </th>
                        <td className="py-2 pr-3 text-right font-mono text-cream/80">
                          {formatAdminNumber(r.visits, locale)}
                        </td>
                        <td className="py-2 pr-3 text-right font-mono text-cream/80">
                          <RateText cell={rateCell(r.registrations, r.visits)} locale={locale} ts={ts} />
                        </td>
                        <td className="py-2 pr-3 text-right font-mono text-cream/80">
                          <RateText cell={rateCell(r.finished, r.started)} locale={locale} ts={ts} />
                        </td>
                        <td className="py-2 text-right font-mono text-cream/80">
                          <RateText cell={rateCell(r.rrReturned, r.rrFinishers)} locale={locale} ts={ts} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <ul className="mt-3 space-y-1 text-xs text-cream/60">
                <li>
                  <span className="font-semibold text-cream/75">{ts.thConversion}</span> — {ts.thConversionHint}
                </li>
                <li>
                  <span className="font-semibold text-cream/75">{ts.thCompletion}</span> — {ts.thCompletionHint}
                </li>
                <li>
                  <span className="font-semibold text-cream/75">{ts.thReleaseRet}</span> — {ts.thReleaseRetHint}
                </li>
                <li>{ts.smallSampleNote(SMALL_SAMPLE_MIN)}</li>
                {shown.some((r) => !r.country) ? <li>{ts.geoUnknownNote}</li> : null}
              </ul>
            </>
          )}
        </div>
      </div>
    </Section>
  );
}

// ---- Block 5: source × geo matrix ------------------------------------------

async function MatrixSection({ f }: { f: SpecFilters }) {
  const { t, locale } = await getAdminDict();
  const ts = t.analyticsSpec;
  const m = await loadSourceGeoMatrix(f);
  const name = countryNameResolver(locale, GRID_NAMES);
  const cellByKey = new Map(m.cells.map((c) => [`${c.source}|${c.country}`, c]));
  const sourceWords = { direct: ts.sourceDirect, other: ts.sourceOther };
  return (
    <Section title={ts.sectionMatrix} hint={ts.matrixHint} scope={scopeLine("matrix", ts)}>
      {m.countries.length === 0 ? (
        <NoData f={f} ts={ts} />
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/10 text-[11px] uppercase tracking-wide text-cream/60">
                  <th scope="col" className="py-2 pr-3 font-semibold">{ts.thSource}</th>
                  {m.countries.map((c) => (
                    <th key={c} scope="col" className="px-2 py-2 text-right font-semibold">
                      {name(c)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {SOURCE_BUCKETS.map((s) => {
                  const sourceName = sourceBucketLabel(s, sourceWords);
                  return (
                    <tr key={s} className="border-b border-white/[0.04]">
                      <th scope="row" className="py-2 pr-3 text-left font-semibold text-cream">
                        {sourceName}
                      </th>
                      {m.countries.map((c) => {
                        const cell = cellByKey.get(`${s}|${c}`);
                        // Heat encodes the QUALITY signal (deep watch) — only
                        // once the cell has visitors AND enough registrations
                        // that one deep-watcher can't paint the brightest cell.
                        const heat =
                          cell &&
                          cell.deepWatch != null &&
                          cell.visits > 0 &&
                          cell.registrations >= SMALL_SAMPLE_MIN
                            ? Math.min(0.38, (cell.deepWatch / 100) * 0.45)
                            : 0;
                        return (
                          <td
                            key={c}
                            className="px-2 py-2 text-right font-mono"
                            style={{
                              background: heat > 0 ? `rgba(230, 179, 102, ${heat})` : undefined,
                            }}
                            title={
                              cell
                                ? `${sourceName} · ${name(c)}: ${ts.matrixCellTitle(cell.visits, cell.registrations)}`
                                : undefined
                            }
                          >
                            {cell && cell.visits > 0 ? (
                              <span className="text-cream/85">
                                <RateText
                                  cell={rateCell(cell.registrations, cell.visits)}
                                  locale={locale}
                                  ts={ts}
                                />
                                <span aria-hidden className="text-cream/55"> · </span>
                                <RateText
                                  cell={rateCell(cell.deepWatchers, cell.registrations)}
                                  locale={locale}
                                  ts={ts}
                                />
                              </span>
                            ) : (
                              <span className="text-cream/55">{ts.na}</span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-cream/60">{ts.matrixCellHint}</p>
          <p className="mt-1 text-xs text-cream/60">{ts.smallSampleNote(SMALL_SAMPLE_MIN)}</p>
        </>
      )}
    </Section>
  );
}

// ---- Block 6: content ------------------------------------------------------

async function ContentSection({ f }: { f: SpecFilters }) {
  const { t, locale } = await getAdminDict();
  const ts = t.analyticsSpec;
  const [rows, widget] = await Promise.all([
    loadContentTable(f),
    loadWatchTimeWidget(f),
  ]);
  const selectedId =
    f.episode ??
    rows.reduce<ContentRow | null>(
      (best, r) => (r.starts > (best?.starts ?? 0) ? r : best),
      null,
    )?.episodeId ??
    null;
  const curve = selectedId ? await loadRetentionCurve(selectedId, f) : null;
  const plotItems = rows
    .filter((r) => r.durationSeconds && r.starts > 0 && r.completionRate != null)
    .map((r) => ({
      label: `${r.showTitle} S${r.seasonNumber}E${r.episodeNumber}`,
      durationMinutes: r.durationSeconds! / 60,
      completionRate: r.completionRate!,
    }));
  const curveSum = curve ? curveSummary(curve.buckets, curve.bucketSeconds) : null;
  const hours = Math.round(widget.totalWatchedSeconds / 360) / 10;

  return (
    <Section title={ts.sectionContent} hint={ts.contentHint} scope={scopeLine("content", ts)}>
      {/* watch-time widget — all viewers, no source/country lens */}
      <div className="mb-2 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <MiniStat
          label={ts.widgetAvgPerDay}
          value={
            widget.avgPerViewerDay != null
              ? fmtMmSs(widget.avgPerViewerDay)
              : ts.na
          }
        />
        <MiniStat
          label={ts.widgetTotal}
          value={`${formatAdminNumber(hours, locale)}${ts.hoursSuffix}`}
        />
        <MiniStat
          label={ts.widgetViewerDays}
          value={formatAdminNumber(widget.viewerDays, locale)}
        />
      </div>
      <p className="mb-4 text-xs text-cream/60">{ts.widgetScope}</p>

      {rows.length === 0 ? (
        <NoData f={f} ts={ts} />
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/10 text-[11px] uppercase tracking-wide text-cream/60">
                  <th scope="col" className="py-2 pr-3 font-semibold">{ts.thEpisode}</th>
                  <th scope="col" className="py-2 pr-3 text-right font-semibold" title={ts.thStartsHint}>
                    {ts.thStarts}
                  </th>
                  <th scope="col" className="py-2 pr-3 text-right font-semibold" title={ts.thCompletionHint}>
                    {ts.thCompletionRate}
                  </th>
                  <th scope="col" className="hidden py-2 pr-3 text-right font-semibold md:table-cell">
                    {ts.thAvgWatched}
                  </th>
                  <th scope="col" className="py-2 text-right font-semibold" title={ts.thRewatchesHint}>
                    {ts.thRewatches}
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const selected = r.episodeId === selectedId;
                  return (
                    <tr
                      key={r.episodeId}
                      className={`border-b border-white/[0.04] ${selected ? "bg-gold/[0.08]" : ""}`}
                    >
                      <td className="py-2 pr-3">
                        <Link
                          href={qs(f, { ep: r.episodeId })}
                          scroll={false}
                          aria-current={selected ? "true" : undefined}
                          className={`rounded-sm font-semibold transition-colors hover:text-gold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70 ${
                            selected ? "text-gold" : "text-cream"
                          }`}
                        >
                          {r.showTitle} · S{r.seasonNumber}E{r.episodeNumber}{" "}
                          <span className="text-cream/60">{r.title}</span>
                        </Link>
                      </td>
                      <td className="py-2 pr-3 text-right font-mono text-cream/80">
                        {formatAdminNumber(r.starts, locale)}
                      </td>
                      <td className="py-2 pr-3 text-right font-mono text-cream/80">
                        <RateText cell={rateCell(r.finished, r.starts)} locale={locale} ts={ts} />
                      </td>
                      <td className="hidden py-2 pr-3 text-right font-mono text-cream/80 md:table-cell">
                        {pct(r.avgWatchedPct, locale, ts)}
                      </td>
                      <td className="py-2 text-right font-mono text-cream/80">
                        {formatAdminNumber(r.rewatchers, locale)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <ul className="mt-3 space-y-1 text-xs text-cream/60">
            <li>
              <span className="font-semibold text-cream/75">{ts.thStarts}</span> — {ts.thStartsHint}
            </li>
            <li>
              <span className="font-semibold text-cream/75">{ts.thRewatches}</span> — {ts.thRewatchesHint}
            </li>
            <li>{ts.smallSampleNote(SMALL_SAMPLE_MIN)}</li>
          </ul>
        </>
      )}

      {curve ? (
        <div className="mt-5 grid gap-5 lg:grid-cols-3">
          <div className="lg:col-span-2">
            <h3 className="mb-2 text-xs font-bold text-cream">
              {ts.curveTitle(
                `${curve.showTitle} · S${curve.seasonNumber}E${curve.episodeNumber} ${curve.title}`,
              )}
            </h3>
            <RetentionCurveChart
              curve={curve}
              labels={{
                yAxis: ts.curveYAxis,
                views: ts.curveViews,
                noData: ts.curveNoData,
                summary: curveSum
                  ? ts.curveAria(
                      curveSum.starts,
                      pct(curveSum.midPercent, locale, ts),
                      pct(curveSum.endPercent, locale, ts),
                    )
                  : ts.curveNoData,
              }}
            />
          </div>
          <div>
            <h3 className="mb-2 text-xs font-bold text-cream">
              {ts.durationPlotTitle}
            </h3>
            <DurationCompletionPlot
              items={plotItems}
              emptyLabel={ts.freshNote}
              ariaLabel={ts.durationPlotAria(plotItems.length)}
            />
          </div>
        </div>
      ) : null}
    </Section>
  );
}

function fmtMmSs(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60);
  const s = Math.floor(totalSeconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

// ---- Block 7: return to new episodes per show ------------------------------

async function ReleaseSection({ f }: { f: SpecFilters }) {
  const { t, locale } = await getAdminDict();
  const ts = t.analyticsSpec;
  const stats = await loadReleaseStats();
  const showsData = shapeReleaseRetention(stats, f);
  const withPairs = showsData.filter((s) => s.pairs.length > 0);
  return (
    <Section title={ts.sectionRelease} hint={ts.releaseHint} scope={scopeLine("release", ts)}>
      {withPairs.length === 0 ? (
        <EmptyState title={ts.releaseEmpty} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {withPairs.map((s) => (
            <div
              key={s.showId}
              className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-4"
            >
              <p className="mb-2 text-sm font-bold text-cream">{s.showTitle}</p>
              <ul className="space-y-2">
                {s.pairs.map((p) => {
                  const cell = rateCell(p.returned, p.finishers);
                  return (
                    <li key={p.label} className="text-xs">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="font-mono text-cream/80">{p.label}</span>
                        <span className="font-mono text-cream/70">
                          {cell.kind === "rate" ? (
                            `${pct(cell.percent, locale, ts)} (${p.returned}/${p.finishers})`
                          ) : (
                            <RateText cell={cell} locale={locale} ts={ts} />
                          )}
                        </span>
                      </div>
                      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
                        <div
                          className={`h-full rounded-full ${cell.kind === "rate" ? "bg-gold" : "bg-gold/40"}`}
                          style={{ width: `${Math.min(p.pct ?? 0, 100)}%` }}
                        />
                      </div>
                      <p className="mt-0.5 text-xs text-cream/60">
                        {p.nextTitle}
                        {p.release ? ` · ${formatAdminDate(p.release, locale)}` : ""}
                      </p>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

// ---- Shared shells ---------------------------------------------------------

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-white/[0.08] bg-white/[0.03] p-3">
      <p className="text-[11px] uppercase tracking-[0.08em] text-cream/65">
        {label}
      </p>
      <p className="mt-1 text-lg font-extrabold tracking-tight text-cream">
        {value}
      </p>
    </div>
  );
}

/** The admin Panel plus the line every block now carries: which filters it
 *  honours (BLOCK_FILTER_SCOPE). */
function Section({
  title,
  hint,
  scope,
  right,
  children,
}: {
  title: string;
  hint?: string;
  scope?: string;
  right?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Panel
      title={title}
      hint={hint}
      right={
        right || scope ? (
          <div className="flex max-w-xs shrink-0 flex-col items-end gap-2 text-right">
            {right}
            {scope ? <p className="text-xs text-cream/55">{scope}</p> : null}
          </div>
        ) : undefined
      }
    >
      {children}
    </Panel>
  );
}

function SectionSkeleton({ title }: { title: string }) {
  return (
    <Panel title={title}>
      <div className="h-40 animate-pulse rounded-lg bg-white/[0.03]" />
    </Panel>
  );
}

function RowSkeleton({ n }: { n: number }) {
  return (
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
      {Array.from({ length: n }, (_, i) => (
        <div
          key={i}
          className="h-24 animate-pulse rounded-xl border border-white/[0.08] bg-white/[0.03]"
        />
      ))}
    </div>
  );
}
