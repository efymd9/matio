"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useTransition,
} from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useAdminT } from "@/lib/i18n/admin-client";
import type { SpecFilters } from "@/lib/admin-analytics-v2";
import {
  SOURCE_BUCKETS,
  sourceBucketLabel,
} from "@/lib/analytics-spec-shared";
import { specFiltersCustomized } from "@/lib/admin-analytics-rules";
import { adminButton, Spinner } from "@/components/admin/ui";
import { cn } from "@/lib/utils";
import { DateRangeInputs } from "./date-range-inputs";

// Filter bar for the spec'd analytics dashboard. Same contract as the legacy
// AnalyticsFilters: all state lives in the URL search params (shareable,
// server-rendered); every control pushes a patched query and the server
// components re-query. Native controls only.
//
// #512: one navigation context for the whole dashboard. The bar, the pulse
// block's window toggle and the dimmed region around the blocks share ONE
// transition, so while the server re-renders after a click every block reads
// as "refreshing" (dimmed + aria-busy, a spinner and a live "Refreshing…"
// in the bar) instead of the old numbers sitting there looking current.

const PRESETS = ["24h", "7d", "30d", "90d"] as const;

type SpecNav = {
  pending: boolean;
  /** Merge a patch into the current query (null / "" deletes a key). */
  navigate: (patch: Record<string, string | null>) => void;
  reset: () => void;
};

const SpecNavCtx = createContext<SpecNav | null>(null);

/** Builds the next URL of the dashboard from the current query + a patch. */
export function patchedHref(
  pathname: string,
  current: string,
  patch: Record<string, string | null>,
): string {
  const params = new URLSearchParams(current);
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === "") params.delete(k);
    else params.set(k, v);
  }
  const qs = params.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

export function SpecFiltersProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const [pending, startTransition] = useTransition();

  const navigate = useCallback(
    (patch: Record<string, string | null>) => {
      const href = patchedHref(pathname, sp.toString(), patch);
      startTransition(() => {
        router.push(href, { scroll: false });
      });
    },
    [router, pathname, sp],
  );
  const reset = useCallback(() => {
    startTransition(() => {
      router.push(pathname, { scroll: false });
    });
  }, [router, pathname]);

  const value = useMemo(() => ({ pending, navigate, reset }), [pending, navigate, reset]);
  return <SpecNavCtx.Provider value={value}>{children}</SpecNavCtx.Provider>;
}

function useSpecNav(): SpecNav {
  const nav = useContext(SpecNavCtx);
  if (!nav) throw new Error("SpecAnalyticsFilters needs a SpecFiltersProvider");
  return nav;
}

/** Wraps the dashboard's blocks: dimmed and aria-busy while a filter change
 *  is being rendered on the server. */
export function SpecPendingRegion({ children }: { children: React.ReactNode }) {
  const { pending } = useSpecNav();
  return (
    <div
      aria-busy={pending || undefined}
      className={cn("space-y-6 transition-opacity", pending && "opacity-55")}
    >
      {children}
    </div>
  );
}

const segmentCls = (active: boolean) =>
  cn(
    "h-8 px-3 text-xs font-bold transition-colors focus-visible:relative focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-gold/70",
    active
      ? "bg-gold text-gold-deep"
      : "bg-transparent text-cream/70 hover:bg-white/[0.05] hover:text-cream",
  );

const selectCls =
  "h-8 rounded-lg border border-white/10 bg-espresso-2 px-2.5 text-xs font-semibold text-cream outline-none transition-colors hover:border-white/20 focus-visible:border-gold/60 focus-visible:ring-2 focus-visible:ring-gold/70 [color-scheme:dark]";

export function SpecAnalyticsFilters({
  filters,
  countries,
  countryNames,
}: {
  filters: SpecFilters;
  /** ISO2 codes present in the data, sorted by volume */
  countries: string[];
  /** iso2 → display name in the admin's language */
  countryNames: Record<string, string>;
}) {
  const t = useAdminT();
  const ts = t.analyticsSpec;
  const { pending, navigate, reset } = useSpecNav();
  const customized = specFiltersCustomized(filters);
  const isoDay = (d: Date) => d.toISOString().slice(0, 10);

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-white/[0.08] bg-white/[0.02] p-3">
      {/* Range presets */}
      <div
        role="group"
        aria-label={ts.rangeGroupAria}
        className="flex overflow-hidden rounded-lg border border-white/10"
      >
        {PRESETS.map((p) => (
          <button
            key={p}
            type="button"
            aria-pressed={filters.preset === p}
            onClick={() => navigate({ range: p === "30d" ? null : p, from: null, to: null })}
            className={segmentCls(filters.preset === p)}
          >
            {ts.presetLabel(p)}
          </button>
        ))}
        <button
          type="button"
          aria-pressed={filters.preset === "custom"}
          onClick={() =>
            navigate({
              range: "custom",
              from: filters.customFrom ?? isoDay(filters.from),
              to: filters.customTo ?? isoDay(filters.to),
            })
          }
          className={segmentCls(filters.preset === "custom")}
        >
          {ts.filterCustom}
        </button>
      </div>
      {filters.preset === "custom" ? (
        <DateRangeInputs
          key={`${filters.customFrom ?? ""}|${filters.customTo ?? ""}`}
          from={filters.customFrom ?? ""}
          to={filters.customTo ?? isoDay(filters.to)}
          labels={{ from: ts.filterFrom, to: ts.filterTo, apply: ts.applyRange }}
          pending={pending}
          inputClassName={selectCls}
          onApply={(from, to) => navigate({ range: "custom", from, to })}
        />
      ) : null}

      {/* Source */}
      <select
        value={filters.source}
        onChange={(e) => navigate({ src: e.target.value === "all" ? null : e.target.value })}
        className={selectCls}
        aria-label={ts.filterSource}
      >
        <option value="all">{ts.filterAllSources}</option>
        {SOURCE_BUCKETS.map((s) => (
          <option key={s} value={s}>
            {sourceBucketLabel(s, { direct: ts.sourceDirect, other: ts.sourceOther })}
          </option>
        ))}
      </select>

      {/* Country */}
      <select
        value={filters.country}
        onChange={(e) => navigate({ geo: e.target.value === "all" ? null : e.target.value })}
        className={selectCls}
        aria-label={ts.filterCountry}
      >
        <option value="all">{ts.filterAllCountries}</option>
        {countries.map((c) => (
          <option key={c} value={c}>
            {countryNames[c] ?? c}
          </option>
        ))}
      </select>

      <div className="ml-auto flex items-center gap-3">
        <span
          role="status"
          aria-live="polite"
          className="inline-flex items-center gap-1.5 text-xs text-cream/65"
        >
          {pending ? (
            <>
              <Spinner className="size-3.5 text-gold" />
              {ts.refreshing}
            </>
          ) : null}
        </span>
        {customized ? (
          <button
            type="button"
            onClick={reset}
            className={adminButton({ variant: "ghost", size: "sm" })}
          >
            {ts.resetFilters}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** The active-audience window (7 or 14 days). It changes only the daily
 *  chart, so it sits in that block's header, not in the global bar. */
export function SpecWindowToggle({ days }: { days: 7 | 14 }) {
  const t = useAdminT();
  const ts = t.analyticsSpec;
  const { navigate } = useSpecNav();
  return (
    <div className="flex items-center gap-2 text-xs text-cream/65">
      <span>{ts.filterWindow}</span>
      <div
        role="group"
        aria-label={ts.windowGroupAria}
        className="flex overflow-hidden rounded-lg border border-white/10"
      >
        {([7, 14] as const).map((w) => (
          <button
            key={w}
            type="button"
            aria-pressed={days === w}
            onClick={() => navigate({ w: w === 7 ? null : String(w) })}
            className={segmentCls(days === w)}
          >
            {ts.windowOption(w)}
          </button>
        ))}
      </div>
    </div>
  );
}
