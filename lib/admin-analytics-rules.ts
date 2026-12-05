import type { AdminLocale } from "@/lib/i18n/admin-dictionaries";
import { formatAdminPercent } from "@/lib/admin-format";

// The pure rules behind the admin analytics pages (#512) — universal (no
// `server-only`, no `@/db`), so both data layers, the server pages and the
// client filter bar share one copy, and every rule is unit-tested without a
// database. Nothing here changes what a metric COUNTS: these are the bounds
// a query may ask about, how a number is presented, and which rows a pairing
// may use.

const INTL_LOCALE: Record<AdminLocale, string> = { ru: "ru-RU", en: "en-GB" };

// ─── Date window ────────────────────────────────────────────────────────

/** The earliest instant an analytics query may ask about. It predates every
 *  row the project holds (the legacy all-time range has always started
 *  here), so clamping to it changes no real number — it only keeps a
 *  half-typed year ("0002-…") or a far-future "to" from pushing the
 *  comparison window into a negative year, which Postgres cannot parse and
 *  which used to take the whole page down. */
export const ANALYTICS_DATE_FLOOR = new Date("2020-01-01T00:00:00.000Z");

export function clampToFloor(d: Date): Date {
  return d.getTime() < ANALYTICS_DATE_FLOOR.getTime()
    ? new Date(ANALYTICS_DATE_FLOOR.getTime())
    : d;
}

/** The comparison window: the same length, ending where the current one
 *  starts — never before the floor. */
export function previousWindow(
  from: Date,
  to: Date,
): { prevFrom: Date; prevTo: Date } {
  const len = Math.max(0, to.getTime() - from.getTime());
  return { prevFrom: clampToFloor(new Date(from.getTime() - len)), prevTo: from };
}

// ─── Who was signed in ──────────────────────────────────────────────────

const CLERK_USER_ID_RE = /^user_[A-Za-z0-9]+$/;

/** A Clerk user id, or null. Since #466 the site identifies a PostHog person
 *  by the Clerk id alone (no email), so "this session was signed in" means
 *  "an event of this session carried a `user_…` distinct id". */
export function clerkUserIdOrNull(value: unknown): string | null {
  return typeof value === "string" && CLERK_USER_ID_RE.test(value) ? value : null;
}

/** "user_2abcdefgh…" — enough to tell two sessions apart at a glance. */
export function shortUserId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 12)}…` : id;
}

// ─── Small samples ──────────────────────────────────────────────────────

/** Below this many people a percentage is shown as the raw fraction ("2/3"):
 *  "67%" from three people reads as authoritative as 67% from three
 *  thousand. A presentation threshold on an admin page, not a product rule. */
export const SMALL_SAMPLE_MIN = 5;

export type RateCell =
  | { kind: "none" }
  | { kind: "small"; part: number; whole: number }
  | { kind: "rate"; percent: number; part: number; whole: number };

export function rateCell(
  part: number,
  whole: number,
  min: number = SMALL_SAMPLE_MIN,
): RateCell {
  if (!Number.isFinite(whole) || whole <= 0) return { kind: "none" };
  if (whole < min) return { kind: "small", part, whole };
  return { kind: "rate", percent: (part / whole) * 100, part, whole };
}

/** A 0–100 percentage in the admin locale, one decimal below 10%, whole
 *  above (the dashboard's long-standing rounding). `null` → `null`. */
export function formatPercentValue(
  percent: number | null,
  locale: AdminLocale,
): string | null {
  if (percent === null || !Number.isFinite(percent)) return null;
  return formatAdminPercent(percent / 100, locale, Math.abs(percent) < 10 ? 1 : 0);
}

// ─── Period-over-period delta ───────────────────────────────────────────

export type DeltaKind = "count" | "rate";

export type DeltaModel =
  /** Nothing measured this period — draw no chip at all. */
  | { kind: "none" }
  /** Measured now, but nothing to compare with (no release last period). */
  | { kind: "noPrevious" }
  | { kind: "flat" }
  /** A count that rose from zero — a percentage would be infinite. */
  | { kind: "new" }
  | {
      kind: "change";
      direction: "up" | "down";
      /** Relative change in % for counts, percentage points for rates. */
      magnitude: number;
      unit: "percent" | "points";
    };

export function deltaModel(
  current: number | null | undefined,
  prev: number | null | undefined,
  kind: DeltaKind = "count",
): DeltaModel {
  if (current === null || current === undefined) return { kind: "none" };
  if (prev === null || prev === undefined) return { kind: "noPrevious" };
  if (kind === "rate") {
    const diff = current - prev;
    if (Math.abs(diff) < 0.05) return { kind: "flat" };
    return {
      kind: "change",
      direction: diff > 0 ? "up" : "down",
      magnitude: Math.abs(diff),
      unit: "points",
    };
  }
  if (prev === 0) return current === 0 ? { kind: "flat" } : { kind: "new" };
  const delta = ((current - prev) / prev) * 100;
  if (delta === 0) return { kind: "flat" };
  return {
    kind: "change",
    direction: delta > 0 ? "up" : "down",
    magnitude: Math.abs(delta),
    unit: "percent",
  };
}

// ─── Chart axis ─────────────────────────────────────────────────────────

/** Integer gridlines for a count axis: a "nice" step (1, 2, 2.5, 5 × 10ⁿ —
 *  integers only), ticks at exact multiples, and an axis top that is one of
 *  them. The old fractions-of-max rule printed "0, 1, 1, 1" for a max of 1
 *  and put the label "3" at height 2.5 for a max of 5. */
export function niceAxis(
  max: number,
  targetTicks = 4,
): { max: number; ticks: number[] } {
  const top = Number.isFinite(max) && max > 0 ? max : 1;
  const raw = top / targetTicks;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step =
    [1, 2, 2.5, 5, 10]
      .map((m) => m * magnitude)
      .find((s) => s >= raw && Number.isInteger(s) && s >= 1) ??
    Math.max(1, Math.ceil(raw));
  const axisMax = Math.ceil(top / step) * step;
  const ticks: number[] = [];
  for (let v = step; v <= axisMax + 1e-9; v += step) ticks.push(v);
  return { max: axisMax, ticks };
}

/** "5 дек." / "5 Dec" for a UTC day key (YYYY-MM-DD). */
export function formatShortDay(day: string, locale: AdminLocale): string {
  const d = new Date(`${day}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime())) return day;
  return new Intl.DateTimeFormat(INTL_LOCALE[locale], {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(d);
}

/** "10:15:30" — the UTC time of day of an event. */
export function formatTimeOfDay(date: Date, locale: AdminLocale): string {
  return new Intl.DateTimeFormat(INTL_LOCALE[locale], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZone: "UTC",
  }).format(date);
}

// ─── Country names ──────────────────────────────────────────────────────

/** iso2 → the country's name in the admin's language (Intl.DisplayNames,
 *  built into the runtime — no dependency). A code Intl does not know falls
 *  back to `fallbackNames` (the tile grid's English names), then to the code. */
export function countryNameResolver(
  locale: AdminLocale,
  fallbackNames: Record<string, string> = {},
): (iso: string) => string {
  let names: Intl.DisplayNames | null = null;
  try {
    names = new Intl.DisplayNames([locale], { type: "region" });
  } catch {
    names = null;
  }
  return (iso: string) => {
    const code = iso.toUpperCase();
    let name: string | undefined;
    try {
      name = names?.of(code);
    } catch {
      // RangeError on a malformed code — fall through to the fallback.
      name = undefined;
    }
    if (name && name !== code) return name;
    return fallbackNames[code] ?? code;
  };
}

// ─── Release pairs ──────────────────────────────────────────────────────

export type ReleaseEpisodeRow = {
  id: string;
  number: number;
  title: string;
  seasonNumber: number;
  showId: string;
  showTitle: string;
  showSlug: string;
  releasedAt: Date | null;
  /** Set on a branch (a fork's alternative episode) — not a release. */
  branchOfEpisodeId: string | null;
};

export type ReleasePairBase = {
  showId: string;
  showTitle: string;
  showSlug: string;
  prevEpisodeId: string;
  prevEpisodeNumber: number;
  prevSeasonNumber: number;
  nextEpisodeId: string;
  nextEpisodeNumber: number;
  nextSeasonNumber: number;
  nextTitle: string;
  /** effective release of the NEXT episode (released_at, else first watch) */
  release: Date | null;
};

/** Consecutive (ep N, ep N+1) pairs of each show, in the order given
 *  (show, season, episode). Branch episodes are dropped BEFORE pairing:
 *  "a branch is not a release" (CLAUDE.md, Branching video) — both
 *  released_at writers skip branches, and pairing them here would print
 *  "S1E8 → S1E901" in block 7, put an "Ep 901" marker on the pulse chart and
 *  replace the real season boundary "S1E8 → S2E1" with "S1E902 → S2E1".
 *  A branch that somehow carries a released_at stamp is dropped too. */
export function buildReleasePairs(
  eps: readonly ReleaseEpisodeRow[],
  firstWatchByEp: ReadonlyMap<string, Date | null>,
): ReleasePairBase[] {
  const listed = eps.filter((e) => e.branchOfEpisodeId === null);
  const pairs: ReleasePairBase[] = [];
  for (let i = 1; i < listed.length; i++) {
    const prev = listed[i - 1];
    const next = listed[i];
    if (prev.showId !== next.showId) continue;
    pairs.push({
      showId: next.showId,
      showTitle: next.showTitle,
      showSlug: next.showSlug,
      prevEpisodeId: prev.id,
      prevEpisodeNumber: prev.number,
      prevSeasonNumber: prev.seasonNumber,
      nextEpisodeId: next.id,
      nextEpisodeNumber: next.number,
      nextSeasonNumber: next.seasonNumber,
      nextTitle: next.title,
      release: next.releasedAt ?? firstWatchByEp.get(next.id) ?? null,
    });
  }
  return pairs;
}

// ─── Chart summaries (the text alternative of each chart) ──────────────

export type PulseSummary = {
  firstDay: string | null;
  lastDay: string | null;
  peakWau: number;
  peakDay: string | null;
  latestWau: number;
  newTotal: number;
  returningTotal: number;
  lostTotal: number;
};

export function pulseSummary(
  points: readonly {
    day: string;
    wau: number;
    newUsers: number;
    returning: number;
    lost: number;
  }[],
): PulseSummary {
  let peak: (typeof points)[number] | null = null;
  let newTotal = 0;
  let returningTotal = 0;
  let lostTotal = 0;
  for (const p of points) {
    if (!peak || p.wau > peak.wau) peak = p;
    newTotal += p.newUsers;
    returningTotal += p.returning;
    lostTotal += p.lost;
  }
  return {
    firstDay: points[0]?.day ?? null,
    lastDay: points[points.length - 1]?.day ?? null,
    peakWau: peak?.wau ?? 0,
    peakDay: peak?.day ?? null,
    latestWau: points[points.length - 1]?.wau ?? 0,
    newTotal,
    returningTotal,
    lostTotal,
  };
}

export type CurveSummary = {
  starts: number;
  /** % of starts still watching at the middle bucket / the last bucket */
  midPercent: number;
  endPercent: number;
  /** clock second where fewer than half of the starters remain, or null */
  halfGoneAtSeconds: number | null;
};

export function curveSummary(
  buckets: readonly { bucket: number; views: number }[],
  bucketSeconds: number,
): CurveSummary | null {
  const starts = buckets[0]?.views ?? 0;
  if (starts <= 0) return null;
  const pct = (v: number) => (v / starts) * 100;
  const mid = buckets[Math.floor((buckets.length - 1) / 2)];
  const end = buckets[buckets.length - 1];
  const halfGone = buckets.find((b) => b.views < starts / 2);
  return {
    starts,
    midPercent: pct(mid.views),
    endPercent: pct(end.views),
    halfGoneAtSeconds: halfGone ? halfGone.bucket * bucketSeconds : null,
  };
}

// ─── Filters ────────────────────────────────────────────────────────────

export type SpecFilterState = {
  preset: string;
  source: string;
  country: string;
  window: number;
  episode: string | null;
};

/** The source or country lens is on — the filters that shrink the data, so
 *  an empty block may be the filter's doing. */
export function specFiltersNarrowed(f: SpecFilterState): boolean {
  return f.source !== "all" || f.country !== "all";
}

/** Anything differs from the default view — show the reset control. */
export function specFiltersCustomized(f: SpecFilterState): boolean {
  return (
    specFiltersNarrowed(f) ||
    f.preset !== "30d" ||
    f.window !== 7 ||
    f.episode !== null
  );
}

/** A day count for copy ("за последние 7 дн."): days of the range actually on
 *  the chart, at most `cap`. */
export function trailingDays(pointCount: number, cap = 7): number {
  return Math.max(0, Math.min(cap, pointCount));
}
