import { describe, expect, it } from "vitest";

import {
  branchesLeftBehind,
  buildSeasonTree,
  countEpisodes,
  nextSeasonNumber,
  parseShowStatusFilter,
  reminderEpisodeChoices,
  showStatusCounts,
  showStatusHref,
  splitSeasonRows,
} from "./admin-shows";

// The rules behind the admin's shows screens (#512), without a database.

const ep = (
  id: string,
  seasonId: string,
  number: number,
  over: Partial<{
    status: "processing" | "ready" | "errored";
    branchOfEpisodeId: string | null;
  }> = {},
) => ({
  id,
  seasonId,
  number,
  status: "ready" as "processing" | "ready" | "errored",
  branchOfEpisodeId: null as string | null,
  ...over,
});

describe("parseShowStatusFilter", () => {
  it("takes exactly the two real statuses", () => {
    expect(parseShowStatusFilter("published")).toBe("published");
    expect(parseShowStatusFilter("draft")).toBe("draft");
  });

  it("reads anything else as 'all' — an unknown value never empties the list", () => {
    for (const raw of [undefined, "", "all", "Published", "deleted", ["draft"], ["draft", "published"]]) {
      expect(parseShowStatusFilter(raw)).toBe("all");
    }
  });
});

describe("showStatusHref", () => {
  it("keeps 'all' on the bare path and names the others", () => {
    expect(showStatusHref("all")).toBe("/admin");
    expect(showStatusHref("published")).toBe("/admin?status=published");
    expect(showStatusHref("draft")).toBe("/admin?status=draft");
  });
});

describe("showStatusCounts", () => {
  it("counts every tab over the whole list", () => {
    expect(
      showStatusCounts([
        { status: "published" },
        { status: "draft" },
        { status: "published" },
      ]),
    ).toEqual({ all: 3, published: 2, draft: 1 });
    expect(showStatusCounts([])).toEqual({ all: 0, published: 0, draft: 0 });
  });
});

describe("countEpisodes", () => {
  it("counts numbered episodes and the ready ones among them, branches apart", () => {
    expect(
      countEpisodes([
        ep("a", "s1", 1),
        ep("b", "s1", 2, { status: "processing" }),
        ep("c", "s1", 3, { status: "errored" }),
        // A ready branch is neither an episode nor a ready episode.
        ep("d", "s1", 901, { branchOfEpisodeId: "b" }),
        ep("e", "s1", 902, { branchOfEpisodeId: "b", status: "processing" }),
      ]),
    ).toEqual({ total: 3, ready: 1, branches: 2 });
  });

  it("is all zeros for an empty season", () => {
    expect(countEpisodes([])).toEqual({ total: 0, ready: 0, branches: 0 });
  });
});

describe("splitSeasonRows", () => {
  it("turns the LEFT JOIN's rows into one season each plus their episodes, in query order", () => {
    const s1 = { id: "s1", number: 1 };
    const s2 = { id: "s2", number: 2 };
    const s3 = { id: "s3", number: 3 };
    const { seasons, episodes } = splitSeasonRows([
      { season: s1, episode: ep("a", "s1", 1) },
      { season: s1, episode: ep("b", "s1", 2) },
      // A season with no episodes: one row, null episode.
      { season: s2, episode: null },
      { season: s3, episode: ep("c", "s3", 1) },
    ]);
    expect(seasons).toEqual([s1, s2, s3]);
    expect(episodes.map((e) => e.id)).toEqual(["a", "b", "c"]);
  });

  it("is empty for a show with no seasons", () => {
    expect(splitSeasonRows([])).toEqual({ seasons: [], episodes: [] });
  });
});

describe("buildSeasonTree", () => {
  it("keeps the seasons' order, sorts episodes by number and lists branches after the numbered ones", () => {
    const tree = buildSeasonTree(
      [{ id: "s1" }, { id: "s2" }],
      [
        ep("b-1", "s1", 901, { branchOfEpisodeId: "e2" }),
        ep("e2", "s1", 2, { status: "processing" }),
        ep("e1", "s1", 1),
        ep("x1", "s2", 1),
        // Belongs to a season that is not on the page: dropped.
        ep("orphan", "gone", 1),
      ],
    );

    expect(tree.map((n) => n.season.id)).toEqual(["s1", "s2"]);
    expect(tree[0].listed.map((e) => e.id)).toEqual(["e1", "e2"]);
    expect(tree[0].branches.map((e) => e.id)).toEqual(["b-1"]);
    expect(tree[0].counts).toEqual({ total: 2, ready: 1, branches: 1 });
    expect(tree[1].listed.map((e) => e.id)).toEqual(["x1"]);
    expect(tree[1].branches).toEqual([]);
  });

  it("keeps a season that has no episodes — it still needs its row", () => {
    const [node] = buildSeasonTree([{ id: "s1" }], []);
    expect(node).toEqual({
      season: { id: "s1" },
      listed: [],
      branches: [],
      counts: { total: 0, ready: 0, branches: 0 },
    });
  });
});

describe("branchesLeftBehind", () => {
  const all = [
    ep("e1", "s1", 1),
    ep("e2", "s1", 2),
    // Branches of e2: one in its own season, two in another.
    ep("b-1", "s1", 901, { branchOfEpisodeId: "e2" }),
    ep("b-2", "s2", 902, { branchOfEpisodeId: "e2" }),
    ep("b-3", "s2", 903, { branchOfEpisodeId: "e2" }),
    // A branch in s1 whose parent lives in s2.
    ep("b-4", "s1", 904, { branchOfEpisodeId: "x1" }),
    ep("x1", "s2", 1),
  ];

  it("counts the branches of one deleted episode, wherever they are stored", () => {
    expect(branchesLeftBehind([{ id: "e2" }], all)).toBe(3);
    expect(branchesLeftBehind([{ id: "e1" }], all)).toBe(0);
  });

  it("for a whole season, counts only the branches that stay in other seasons", () => {
    const s1 = all.filter((e) => e.seasonId === "s1");
    // b-1 is deleted with s1; b-4's parent is not in s1.
    expect(branchesLeftBehind(s1, all)).toBe(2);
    expect(branchesLeftBehind(all.filter((e) => e.seasonId === "s2"), all)).toBe(1);
  });
});

describe("nextSeasonNumber", () => {
  it("is 1 for a show with no seasons", () => {
    expect(nextSeasonNumber([])).toBe(1);
  });

  it("is one past the HIGHEST number, not the count", () => {
    // Season 2 of three was deleted: length + 1 would offer the taken 3.
    expect(nextSeasonNumber([{ number: 1 }, { number: 3 }])).toBe(4);
    expect(nextSeasonNumber([{ number: 3 }, { number: 1 }, { number: 2 }])).toBe(4);
  });
});

describe("reminderEpisodeChoices", () => {
  const seasons = [
    { id: "s1", number: 1 },
    { id: "s2", number: 2 },
  ];

  it("offers ready numbered episodes only, newest first", () => {
    const choices = reminderEpisodeChoices(seasons, [
      ep("s1e1", "s1", 1),
      ep("s1e2", "s1", 2),
      ep("s2e1", "s2", 1),
      ep("s2e2", "s2", 2, { status: "processing" }),
      ep("s2e3", "s2", 3, { status: "errored" }),
      // A branch's deep link opens nothing a reader can reach.
      ep("s2b", "s2", 901, { branchOfEpisodeId: "s2e1" }),
      ep("orphan", "gone", 9),
    ]);

    expect(choices.map((c) => [c.id, c.seasonNumber, c.number])).toEqual([
      ["s2e1", 2, 1],
      ["s1e2", 1, 2],
      ["s1e1", 1, 1],
    ]);
  });

  it("is empty when nothing is ready", () => {
    expect(
      reminderEpisodeChoices(seasons, [ep("a", "s1", 1, { status: "processing" })]),
    ).toEqual([]);
  });
});
