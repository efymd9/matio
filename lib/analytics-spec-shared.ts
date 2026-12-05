// Universal constants shared by the spec dashboard's server data layer
// (lib/admin-analytics-v2.ts) and its client filter bar — kept out of the
// server-only module so the client bundle can import them.

export const SOURCE_BUCKETS = [
  "tiktok",
  "ig",
  "fb",
  "youtube",
  "direct",
  "other",
] as const;
export type SourceBucket = (typeof SOURCE_BUCKETS)[number];

// Row/option labels. Platform names are brands — not localized; "direct" and
// "other" have real translations, so every call site resolves them through
// sourceBucketLabel with the admin dict's words.
export const SOURCE_BUCKET_LABELS: Record<SourceBucket, string> = {
  tiktok: "TikTok",
  ig: "Instagram",
  fb: "Facebook",
  youtube: "YouTube",
  direct: "Direct",
  other: "Other",
};

/** The label a bucket key shows in the admin's language: brands as they
 *  are, "direct" / "other" from the dictionary. An unknown key prints as is. */
export function sourceBucketLabel(
  bucket: string,
  words: { direct: string; other: string },
): string {
  if (bucket === "direct") return words.direct;
  if (bucket === "other") return words.other;
  return (SOURCE_BUCKET_LABELS as Record<string, string>)[bucket] ?? bucket;
}

// Which of the three filters each dashboard block honours (#512). Read from
// the loaders in lib/admin-analytics-v2.ts — the blocks describe different
// populations by design (a geo breakdown cannot be filtered by country, a
// curve built from anonymous watch segments cannot be filtered by viewer),
// and until this map the page never said so: "TikTok + Mexico" silently
// applied to some blocks and not others.
export type FilterScope = {
  /** the date range applies */
  period: boolean;
  source: boolean;
  country: boolean;
};

export const BLOCK_FILTER_SCOPE = {
  // countVisits / countRegistrations / northStarCounts / release pairs in range
  kpis: { period: true, source: true, country: true },
  // watch_days through filteredUserIdsSq; the range is the day axis
  pulse: { period: true, source: true, country: true },
  // visitors first seen in range, by first-visit source and country
  funnel: { period: true, source: true, country: true },
  // a breakdown BY country: visits, registrations and watch data take the
  // range and the source, never the country (the release column: see geoRelease)
  geo: { period: true, source: true, country: false },
  // per-country release retention: every release pair, source only
  geoRelease: { period: false, source: true, country: false },
  // a breakdown by source AND country — the range only
  matrix: { period: true, source: false, country: false },
  // the episode table: watch_progress first watched in range + the user lens
  content: { period: true, source: true, country: true },
  // watch-time widget + retention curve: watch_segments / watch_days by day
  // only (segments carry no viewer)
  watchTime: { period: true, source: false, country: false },
  // block 7: all release pairs, period-independent by design
  release: { period: false, source: true, country: true },
} as const satisfies Record<string, FilterScope>;

export type BlockKey = keyof typeof BLOCK_FILTER_SCOPE;

/** "Учитывает: период · источник; не учитывает: страна". The words come in
 *  from the dictionary so this stays dict-free and testable. */
export function describeFilterScope(
  scope: FilterScope,
  words: {
    period: string;
    source: string;
    country: string;
    applies: (list: string) => string;
    ignores: (list: string) => string;
    separator?: string;
  },
): string {
  const sep = words.separator ?? " · ";
  const all: Array<[keyof FilterScope, string]> = [
    ["period", words.period],
    ["source", words.source],
    ["country", words.country],
  ];
  const applied = all.filter(([k]) => scope[k]).map(([, w]) => w);
  const ignored = all.filter(([k]) => !scope[k]).map(([, w]) => w);
  const parts: string[] = [];
  if (applied.length > 0) parts.push(words.applies(applied.join(sep)));
  if (ignored.length > 0) parts.push(words.ignores(ignored.join(sep)));
  return parts.join("; ");
}
