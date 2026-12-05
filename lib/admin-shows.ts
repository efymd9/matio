// Pure rules of the admin's shows screens (#512): the list's status filter,
// the season → episodes tree on the show page, the next season
// number, and the episodes a reminder may announce. UNIVERSAL and free of
// I/O, so every rule here is unit-tested without a database.

// ─── The list's ?status= filter ─────────────────────────────────────────

export const SHOW_STATUS_FILTERS = ["all", "published", "draft"] as const;
export type ShowStatusFilter = (typeof SHOW_STATUS_FILTERS)[number];

/** `?status=` → a filter. Anything that is not exactly `published` or
 *  `draft` (absent, repeated, mistyped) is `all` — the careers
 *  `?position=` precedent: an unknown value never empties the list. */
export function parseShowStatusFilter(
  raw: string | string[] | undefined,
): ShowStatusFilter {
  return raw === "published" || raw === "draft" ? raw : "all";
}

/** The list URL for a filter; `all` is the bare path. */
export function showStatusHref(filter: ShowStatusFilter): string {
  return filter === "all" ? "/admin" : `/admin?status=${filter}`;
}

/** How many shows each tab holds — counted over the WHOLE list, so a tab
 *  says what it will show before it is opened. */
export function showStatusCounts(
  shows: ReadonlyArray<{ status: "draft" | "published" }>,
): Record<ShowStatusFilter, number> {
  const published = shows.filter((s) => s.status === "published").length;
  return { all: shows.length, published, draft: shows.length - published };
}

// ─── Episode counts ─────────────────────────────────────────────────────

export type EpisodeCounts = {
  /** Numbered episodes — what a viewer sees in the episode list. */
  total: number;
  /** Of those, how many have a video ready to play. */
  ready: number;
  /** Branch episodes (branching video): reachable only through a fork,
   *  never listed, so they are counted apart. */
  branches: number;
};

type CountableEpisode = {
  status: "processing" | "ready" | "errored";
  branchOfEpisodeId: string | null;
};

export function countEpisodes(
  episodes: ReadonlyArray<CountableEpisode>,
): EpisodeCounts {
  let total = 0;
  let ready = 0;
  let branches = 0;
  for (const episode of episodes) {
    if (episode.branchOfEpisodeId) {
      branches += 1;
      continue;
    }
    total += 1;
    if (episode.status === "ready") ready += 1;
  }
  return { total, ready, branches };
}

// ─── The season → episodes tree on the show page ────────────────────────

type TreeEpisode = CountableEpisode & {
  id: string;
  seasonId: string;
  number: number;
};

export type SeasonNode<S, E> = {
  season: S;
  /** Numbered episodes in order. */
  listed: E[];
  /** Branch episodes, after the numbered ones, in number order. */
  branches: E[];
  counts: EpisodeCounts;
};

/** Seasons (already in display order) with their episodes attached. A
 *  season with no episodes is kept — it still needs its row and its "add
 *  an episode" link; an episode whose season is not in the list is dropped. */
export function buildSeasonTree<S extends { id: string }, E extends TreeEpisode>(
  seasons: ReadonlyArray<S>,
  episodes: ReadonlyArray<E>,
): SeasonNode<S, E>[] {
  const bySeason = new Map<string, E[]>();
  for (const episode of episodes) {
    const list = bySeason.get(episode.seasonId);
    if (list) list.push(episode);
    else bySeason.set(episode.seasonId, [episode]);
  }
  return seasons.map((season) => {
    const own = [...(bySeason.get(season.id) ?? [])].sort(
      (a, b) => a.number - b.number,
    );
    return {
      season,
      listed: own.filter((e) => !e.branchOfEpisodeId),
      branches: own.filter((e) => !!e.branchOfEpisodeId),
      counts: countEpisodes(own),
    };
  });
}

/** How many branches outlive a delete of `deleted`: episodes NOT being
 *  deleted whose parent is. episodes.branch_of_episode_id is ON DELETE SET
 *  NULL, so each one turns into an ordinary episode that the public lists
 *  show — the delete dialog has to say so. */
export function branchesLeftBehind(
  deleted: ReadonlyArray<{ id: string }>,
  episodes: ReadonlyArray<{ id: string; branchOfEpisodeId: string | null }>,
): number {
  const gone = new Set(deleted.map((e) => e.id));
  return episodes.filter(
    (e) => !gone.has(e.id) && e.branchOfEpisodeId !== null && gone.has(e.branchOfEpisodeId),
  ).length;
}

/** One LEFT JOIN (seasons ⟕ episodes) → the two lists the page works with.
 *  A season with no episodes comes back as a single row with a null
 *  episode; a season with five comes back five times. Order is the query's
 *  (season number, then episode number), first sight of a season wins. */
export function splitSeasonRows<S extends { id: string }, E>(
  rows: ReadonlyArray<{ season: S; episode: E | null }>,
): { seasons: S[]; episodes: E[] } {
  const seen = new Set<string>();
  const seasons: S[] = [];
  const episodes: E[] = [];
  for (const row of rows) {
    if (!seen.has(row.season.id)) {
      seen.add(row.season.id);
      seasons.push(row.season);
    }
    if (row.episode) episodes.push(row.episode);
  }
  return { seasons, episodes };
}

/** The number the add-season form starts with: one past the highest
 *  existing number (not `length + 1` — a deleted season 2 of three must
 *  not offer the taken 3). */
export function nextSeasonNumber(
  seasons: ReadonlyArray<{ number: number }>,
): number {
  return seasons.reduce((max, s) => Math.max(max, s.number), 0) + 1;
}

// ─── What a reminder email may announce ─────────────────────────────────

/** Ready, numbered episodes, newest first (season desc, then number desc):
 *  the default pick is the episode that just came out. Never a branch —
 *  its `?ep=` link opens nothing a reader can reach, and the send action
 *  refuses it. */
export function reminderEpisodeChoices<
  S extends { id: string; number: number },
  E extends TreeEpisode,
>(seasons: ReadonlyArray<S>, episodes: ReadonlyArray<E>): Array<E & { seasonNumber: number }> {
  const seasonNumber = new Map(seasons.map((s) => [s.id, s.number]));
  return episodes
    .filter(
      (e) =>
        e.status === "ready" &&
        !e.branchOfEpisodeId &&
        seasonNumber.has(e.seasonId),
    )
    .map((e) => ({ ...e, seasonNumber: seasonNumber.get(e.seasonId)! }))
    .sort((a, b) => b.seasonNumber - a.seasonNumber || b.number - a.number);
}
