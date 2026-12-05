import Link from "next/link";

import { getAdminDict } from "@/lib/i18n/admin-server";
import { formatAdminNumber } from "@/lib/admin-format";
import {
  deltaModel,
  formatPercentValue,
  type DeltaKind,
} from "@/lib/admin-analytics-rules";

// Static, dependency-free chart primitives for the admin analytics dashboard.
// SVG + Tailwind, theme-matched (accent #e6b366 gold). Server components — no
// client JS — using native `title` tooltips. The one interactive chart
// (metric switch) lives in components/admin/time-series.tsx.

const ACCENT = "#e6b366";

function fmtPct(n: number): string {
  const v = Math.abs(n);
  return `${v < 10 ? v.toFixed(1) : Math.round(v)}%`;
}

// ---- KPI tile with period-over-period delta + optional sparkline -----------

export async function KpiTile({
  label,
  value,
  sub,
  hint,
  current,
  prev,
  deltaKind = "count",
  spark,
  approx,
  goodWhenDown,
}: {
  label: string;
  value: string;
  sub?: string;
  /** One line saying what the number counts (#512). */
  hint?: string;
  // Pass current+prev to render a period-over-period delta chip. `null` =
  // not measured (a rate with an empty denominator): never coerce it to 0,
  // or "no data" reads as a red ▼ 100%.
  current?: number | null;
  prev?: number | null;
  /** "rate": the values are percentages — the chip shows percentage points. */
  deltaKind?: DeltaKind;
  spark?: number[];
  approx?: boolean;
  goodWhenDown?: boolean;
}) {
  const { t } = await getAdminDict();
  const showDelta = current !== undefined && prev !== undefined;
  return (
    <div className="rounded-xl border border-white/[0.08] bg-white/[0.04] p-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] uppercase tracking-[0.08em] text-cream/65">
          {label}
          {approx ? (
            <span
              className="ml-1 rounded bg-white/10 px-1 py-0.5 text-[11px] font-bold normal-case tracking-normal text-cream/65"
              title={t.charts.approxTooltip}
            >
              {t.charts.approxBadge}
            </span>
          ) : null}
        </p>
        {spark && spark.length > 1 ? <Sparkline data={spark} /> : null}
      </div>
      <p className="mt-1.5 text-2xl font-extrabold tracking-tight text-cream">
        {value}
      </p>
      <div className="mt-0.5 flex flex-wrap items-center gap-x-2">
        {showDelta ? (
          <DeltaChip
            current={current ?? null}
            prev={prev ?? null}
            kind={deltaKind}
            goodWhenDown={goodWhenDown}
          />
        ) : null}
        {sub ? <p className="text-xs text-cream/60">{sub}</p> : null}
      </div>
      {hint ? (
        <p className="mt-2 text-xs leading-snug text-cream/55">{hint}</p>
      ) : null}
    </div>
  );
}

// Period-over-period delta chip. The rule (deltaModel) is pure and tested in
// lib/admin-analytics-rules.test.ts; this only draws it.
export async function DeltaChip({
  current,
  prev,
  kind = "count",
  goodWhenDown,
}: {
  current: number | null;
  prev: number | null;
  kind?: DeltaKind;
  goodWhenDown?: boolean;
}) {
  const { t, locale } = await getAdminDict();
  const model = deltaModel(current, prev, kind);
  if (model.kind === "none") return null;
  if (model.kind === "noPrevious") {
    return <span className="text-xs text-cream/55">{t.charts.noPrevious}</span>;
  }
  if (model.kind === "flat") {
    return <span className="text-xs text-cream/55">{t.charts.noChange}</span>;
  }
  if (model.kind === "new") {
    return (
      <span className="text-xs font-semibold text-admin-green">
        {t.charts.newDelta}
      </span>
    );
  }
  const up = model.direction === "up";
  const positive = goodWhenDown ? !up : up;
  const amount =
    model.unit === "points"
      ? t.charts.deltaPoints(
          formatAdminNumber(Math.round(model.magnitude * 10) / 10, locale),
        )
      : (formatPercentValue(model.magnitude, locale) ?? "");
  const prevText =
    kind === "rate"
      ? (formatPercentValue(prev, locale) ?? "")
      : formatAdminNumber(prev ?? 0, locale);
  return (
    <span
      className={`inline-flex items-center gap-0.5 text-xs font-semibold ${
        positive ? "text-admin-green" : "text-admin-red"
      }`}
      title={t.charts.vsPreviousPeriod(prevText)}
    >
      <span aria-hidden>{up ? "▲" : "▼"}</span>
      <span className="sr-only">
        {up ? t.charts.deltaUpAria : t.charts.deltaDownAria}
      </span>{" "}
      {amount}
    </span>
  );
}

function Sparkline({ data }: { data: number[] }) {
  const max = Math.max(...data, 1);
  const w = 64;
  const h = 20;
  const step = data.length > 1 ? w / (data.length - 1) : w;
  const pts = data
    .map((v, i) => `${(i * step).toFixed(1)},${(h - (v / max) * h).toFixed(1)}`)
    .join(" ");
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden className="opacity-70">
      <polyline
        points={pts}
        fill="none"
        stroke={ACCENT}
        strokeWidth="1.5"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}

// ---- Ranked horizontal bar list (top shows / channels / Mux per-show) ------

export type BarItem = {
  label: string;
  value: number;
  sub?: string;
  href?: string;
};

export async function BarList({
  items,
  format,
  emptyLabel,
}: {
  items: BarItem[];
  format: (n: number) => string;
  emptyLabel?: string;
}) {
  const { t } = await getAdminDict();
  if (items.length === 0) {
    return (
      <p className="py-6 text-center text-sm text-cream/55">
        {emptyLabel ?? t.charts.noDataYet}
      </p>
    );
  }
  const max = Math.max(...items.map((i) => i.value), 1);
  return (
    <ul className="space-y-2.5">
      {items.map((it, i) => {
        const pct = (it.value / max) * 100;
        const label = it.href ? (
          <Link
            href={it.href}
            className="w-40 shrink-0 truncate rounded-sm text-sm font-semibold text-cream transition-colors hover:text-gold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70"
          >
            {it.label}
          </Link>
        ) : (
          <span className="w-40 shrink-0 truncate text-sm font-semibold text-cream">
            {it.label}
          </span>
        );
        return (
          <li key={`${it.label}-${i}`} className="flex items-center gap-3">
            <span className="w-5 shrink-0 font-mono text-xs text-cream/55">
              {i + 1}
            </span>
            {label}
            <div className="h-2 flex-1 overflow-hidden rounded-full bg-white/[0.06]">
              <div className="h-full rounded-full bg-gold" style={{ width: `${pct}%` }} />
            </div>
            <span className="w-28 shrink-0 text-right font-mono text-[11px] leading-tight text-cream/65">
              {format(it.value)}
              {it.sub ? <span className="block text-cream/55">{it.sub}</span> : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

// ---- Acquisition funnel ----------------------------------------------------

export type FunnelStep = { label: string; value: number; hint?: string };

export async function FunnelChart({ steps }: { steps: FunnelStep[] }) {
  const { t, locale } = await getAdminDict();
  const top = steps[0]?.value ?? 0;
  return (
    <div className="space-y-1.5">
      {steps.map((s, i) => {
        // Clamped at 100: the steps aren't always strictly nested (e.g. a
        // converted session that never hit ≥55s), and a >100% bar reads as
        // a rendering bug rather than a population quirk.
        const ofTop = top > 0 ? Math.min(100, (s.value / top) * 100) : 0;
        const prev = i > 0 ? steps[i - 1].value : null;
        const stepPct =
          prev && prev > 0
            ? Math.min(100, (s.value / prev) * 100)
            : i === 0
              ? 100
              : 0;
        return (
          <div key={s.label}>
            <div className="flex items-baseline justify-between gap-3 text-xs">
              <span className="font-semibold text-cream">{s.label}</span>
              <span className="font-mono text-cream/70">
                {formatAdminNumber(s.value, locale)}
                {i > 0 ? (
                  <span className="ml-2 text-cream/55">
                    {t.charts.ofPrev(formatPercentValue(stepPct, locale) ?? "")}
                  </span>
                ) : null}
              </span>
            </div>
            <div
              className="mt-1 h-7 overflow-hidden rounded-md bg-white/[0.04]"
              title={s.hint}
            >
              <div
                className="flex h-full items-center rounded-md bg-gradient-to-r from-gold-hi to-gold-lo pl-2"
                style={{ width: `${Math.max(ofTop, s.value > 0 ? 3 : 0)}%` }}
              >
                <span className="text-[11px] font-bold text-gold-deep/90">
                  {formatPercentValue(ofTop, locale)}
                </span>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ---- Vertical histogram (trial preview depth) ------------------------------

export function Histogram({ bars }: { bars: { label: string; n: number }[] }) {
  const max = Math.max(...bars.map((b) => b.n), 1);
  const total = bars.reduce((a, b) => a + b.n, 0);
  return (
    <div>
      <div className="flex h-32 items-end gap-1.5">
        {bars.map((b) => (
          <div
            key={b.label}
            className="group/bar flex h-full flex-1 flex-col items-center justify-end"
            title={`${b.label}: ${b.n}${total > 0 ? ` (${fmtPct((b.n / total) * 100)})` : ""}`}
          >
            <div
              className={`w-full rounded-sm transition-colors ${
                b.n > 0 ? "bg-gold/70 group-hover/bar:bg-gold" : "bg-white/[0.04]"
              }`}
              style={{ height: `${Math.max((b.n / max) * 100, b.n > 0 ? 4 : 1)}%` }}
            />
          </div>
        ))}
      </div>
      <div className="mt-2 flex gap-1.5">
        {bars.map((b) => (
          <span
            key={b.label}
            className="flex-1 text-center font-mono text-[11px] text-cream/55"
          >
            {b.label}
          </span>
        ))}
      </div>
    </div>
  );
}

// ---- Donut (subscription status mix) ---------------------------------------

// Green and amber are the admin's status tokens (app/globals.css) — the same
// "healthy" and "needs attention" the badges use; blue and grey exist only
// in this donut.
const STATUS_COLORS: Record<string, string> = {
  active: "var(--color-admin-green)",
  trialing: "#5ab0ff",
  past_due: "var(--color-admin-amber)",
  canceled: "#9ca3af",
};

export async function Donut({
  segments,
}: {
  segments: { label: string; value: number }[];
}) {
  const { t } = await getAdminDict();
  const total = segments.reduce((a, s) => a + s.value, 0);
  if (total === 0) {
    return (
      <p className="py-6 text-center text-sm text-cream/55">
        {t.charts.noSubscriptionsYet}
      </p>
    );
  }
  const r = 42;
  const c = 2 * Math.PI * r;
  // Precompute each arc's start offset (cumulative prior fraction) without
  // mutating across the render map — the lint rule forbids post-render reassign.
  const arcs = segments.map((s, i) => {
    const priorValue = segments
      .slice(0, i)
      .reduce((acc, x) => acc + x.value, 0);
    return {
      label: s.label,
      dash: (s.value / total) * c,
      offset: (priorValue / total) * c,
    };
  });
  return (
    <div className="flex items-center gap-5">
      <svg width="110" height="110" viewBox="0 0 110 110" className="shrink-0">
        <g transform="translate(55,55) rotate(-90)">
          {arcs.map((a) => (
            <circle
              key={a.label}
              r={r}
              fill="none"
              stroke={STATUS_COLORS[a.label] ?? ACCENT}
              strokeWidth="14"
              strokeDasharray={`${a.dash} ${c - a.dash}`}
              strokeDashoffset={-a.offset}
            />
          ))}
        </g>
        <text
          x="55"
          y="50"
          textAnchor="middle"
          className="fill-cream text-[18px] font-extrabold"
        >
          {total}
        </text>
        <text x="55" y="66" textAnchor="middle" className="fill-cream/65 text-[8px]">
          {t.charts.subs}
        </text>
      </svg>
      <ul className="space-y-1.5 text-xs">
        {segments.map((s) => (
          <li key={s.label} className="flex items-center gap-2">
            <span
              className="inline-block size-2.5 rounded-sm"
              style={{ background: STATUS_COLORS[s.label] ?? ACCENT }}
            />
            <span className="text-cream/70">{s.label}</span>
            <span className="font-mono text-cream/65">{s.value}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
