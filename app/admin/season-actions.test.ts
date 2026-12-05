import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// The two actions the show and season pages post to that used to throw on
// input a real admin can produce (#195): createSeason on a taken season
// number (23505 straight into the masked generic error page — the #193
// class), and deleteEpisode from the season page for an episode some choice
// leads to (the RESTRICT FK, 23503). The contract under test: typed codes,
// nothing written on a refusal, and the redirect after a real delete.
const h = vi.hoisted(() => ({
  selects: [] as unknown[][],
  writes: [] as Array<{ op: string; values?: unknown; where?: unknown }>,
  insertFails: null as unknown,
  updateFails: null as unknown,
  revalidated: [] as string[],
  redirected: [] as string[],
}));

vi.mock("@/lib/admin", () => ({ requireAdmin: async () => ({ id: "admin-1" }) }));
vi.mock("@/lib/mux", () => ({ getMux: () => ({}) }));
vi.mock("@vercel/blob", () => ({ del: async () => undefined }));
vi.mock("next/cache", () => ({
  revalidatePath: (p: string) => {
    h.revalidated.push(p);
  },
  revalidateTag: () => undefined,
  unstable_cache: (fn: unknown) => fn,
}));
// What next/navigation really does: redirect() THROWS a NEXT_REDIRECT error
// that the server-action transport turns into the navigation. The action has
// to let it out — a caught one is no redirect at all — and must never reach
// it on the typed path, or the admin would be sent away from the message.
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    h.redirected.push(to);
    throw Object.assign(new Error("NEXT_REDIRECT"), {
      digest: `NEXT_REDIRECT;push;${to};307;`,
    });
  },
}));

function select() {
  const result = h.selects.shift() ?? [];
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    where: () => chain,
    orderBy: () => chain,
    limit: async () => result,
    then: (
      resolve: (v: unknown) => unknown,
      reject: (e: unknown) => unknown,
    ) => Promise.resolve(result).then(resolve, reject),
  };
  return chain;
}

vi.mock("@/db", () => ({
  db: {
    select,
    insert: () => ({
      values: async (values: unknown) => {
        if (h.insertFails) throw h.insertFails;
        h.writes.push({ op: "insert", values });
      },
    }),
    update: () => ({
      set: (values: unknown) => ({
        where: async (where: unknown) => {
          if (h.updateFails) throw h.updateFails;
          h.writes.push({ op: "update", values, where });
        },
      }),
    }),
    delete: () => ({
      where: async (where: unknown) => {
        h.writes.push({ op: "delete", where });
      },
    }),
    transaction: async (fn: (tx: unknown) => Promise<void>) => fn({}),
  },
}));
vi.mock("drizzle-orm", () => ({
  and: (...clauses: unknown[]) => clauses,
  asc: () => undefined,
  eq: (column: unknown, value: unknown) => ({ eq: [column, value] }),
  inArray: () => undefined,
  isNull: () => undefined,
  sql: Object.assign(() => undefined, { raw: () => undefined }),
}));

import { episodes, seasons } from "@/db/schema";
import { createSeason, deleteEpisode, updateSeason } from "./actions";

const SHOW = "show-1";
const SEASON = "season-1";
const EPISODE = "ep-1";
const SEASON_PATH = `/admin/shows/${SHOW}/seasons/${SEASON}`;
const IDLE = { status: "idle" } as const;

// Drizzle 0.44+ hands the driver error over on `.cause`; the code is never
// on the thrown error itself (lib/db-errors.ts).
function uniqueViolation() {
  return Object.assign(new Error("insert failed"), {
    cause: Object.assign(new Error("duplicate key"), { code: "23505" }),
  });
}

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return fd;
}

beforeEach(() => {
  h.selects = [];
  h.writes = [];
  h.insertFails = null;
  h.updateFails = null;
  h.revalidated = [];
  h.redirected = [];
});

describe("createSeason — typed errors, never a masked throw", () => {
  it("inserts and reports ok when the number is free, and refreshes the show page", async () => {
    const state = await createSeason(
      SHOW,
      IDLE,
      form({ number: "2", title: "Second" }),
    );

    expect(state).toEqual({ status: "ok" });
    expect(h.writes).toEqual([
      {
        op: "insert",
        values: { showId: SHOW, number: 2, title: "Second", description: null },
      },
    ]);
    expect(h.revalidated).toEqual([`/admin/shows/${SHOW}`]);
  });

  it("answers season_number_taken when the show already has that season", async () => {
    h.insertFails = uniqueViolation();

    const state = await createSeason(SHOW, IDLE, form({ number: "1" }));

    expect(state).toEqual({ status: "error", code: "season_number_taken" });
    // Nothing written, and no revalidation claiming a change happened.
    expect(h.writes).toEqual([]);
    expect(h.revalidated).toEqual([]);
  });

  it("re-throws a database failure that is not a duplicate number", async () => {
    h.insertFails = Object.assign(new Error("connection reset"), {
      cause: Object.assign(new Error("57P01"), { code: "57P01" }),
    });

    await expect(
      createSeason(SHOW, IDLE, form({ number: "3" })),
    ).rejects.toThrow("connection reset");
  });

  it.each([
    ["blank", ""],
    ["zero", "0"],
    ["negative", "-1"],
    ["fractional", "2.5"],
    // Past int4: Postgres used to answer 22003 — the masked error page.
    ["too large for the column", "10000000000"],
  ])("answers season_number_invalid for a %s number", async (_label, value) => {
    const state = await createSeason(SHOW, IDLE, form({ number: value }));

    expect(state).toEqual({ status: "error", code: "season_number_invalid" });
    expect(h.writes).toEqual([]);
  });
});

describe("updateSeason — a season's number and title can be corrected without deleting it", () => {
  it("writes the number and the title, scoped to THIS season of THIS show", async () => {
    const state = await updateSeason(
      SEASON,
      SHOW,
      IDLE,
      form({ number: "2", title: "  Second  " }),
    );

    expect(state).toEqual({ status: "ok" });
    expect(h.writes).toEqual([
      {
        op: "update",
        // No `description`: no form sends one, and writing it here would
        // null whatever the column holds on every save.
        values: { number: 2, title: "Second" },
        // (id, show_id) — a forged pair updates nothing.
        where: [{ eq: [seasons.id, SEASON] }, { eq: [seasons.showId, SHOW] }],
      },
    ]);
    // The show page lists the season, the season page prints its heading.
    expect(h.revalidated).toEqual([`/admin/shows/${SHOW}`, SEASON_PATH]);
  });

  it("stores an emptied title as null — the season is then named by its number", async () => {
    await updateSeason(SEASON, SHOW, IDLE, form({ number: "1", title: "   " }));

    expect(h.writes[0]?.values).toEqual({ number: 1, title: null });
  });

  it("answers season_number_taken when another season holds the number", async () => {
    h.updateFails = uniqueViolation();

    const state = await updateSeason(SEASON, SHOW, IDLE, form({ number: "1" }));

    expect(state).toEqual({ status: "error", code: "season_number_taken" });
    expect(h.writes).toEqual([]);
    expect(h.revalidated).toEqual([]);
  });

  it.each([
    ["blank", ""],
    ["zero", "0"],
    ["negative", "-1"],
    ["fractional", "2.5"],
    ["too large for the column", "10000000000"],
  ])("answers season_number_invalid for a %s number", async (_label, value) => {
    const state = await updateSeason(SEASON, SHOW, IDLE, form({ number: value }));

    expect(state).toEqual({ status: "error", code: "season_number_invalid" });
    expect(h.writes).toEqual([]);
  });

  it("re-throws a database failure that is not a duplicate number", async () => {
    h.updateFails = Object.assign(new Error("connection reset"), {
      cause: Object.assign(new Error("57P01"), { code: "57P01" }),
    });

    await expect(
      updateSeason(SEASON, SHOW, IDLE, form({ number: "3" })),
    ).rejects.toThrow("connection reset");
    expect(h.revalidated).toEqual([]);
  });
});

describe("deleteEpisode — the choice-target refusal is a code; where a real delete ends is the page's call", () => {
  it("refuses an episode some choice leads to: no DELETE, no redirect, the code for the row", async () => {
    h.selects.push([{ id: EPISODE }]); // the (episode, season, show) chain
    h.selects.push([{ id: "choice-1" }]); // …and an edge pointing at it

    const state = await deleteEpisode(EPISODE, SEASON, SHOW, "stay");

    expect(state).toEqual({
      status: "error",
      code: "episode_is_choice_target",
    });
    expect(h.writes).toEqual([]);
    expect(h.redirected).toEqual([]);
    expect(h.revalidated).toEqual([]);
  });

  it("from the season page: deletes, refreshes the list in place and does NOT redirect", async () => {
    h.selects.push([{ id: EPISODE }]);
    h.selects.push([]); // nobody's choice leads here

    // A redirect here would remount the page and wipe the add-episode form
    // next to the row (review of #221) — revalidatePath is the whole refresh.
    const state = await deleteEpisode(EPISODE, SEASON, SHOW, "stay");

    expect(state).toEqual({ status: "ok" });
    expect(h.writes).toEqual([
      { op: "delete", where: { eq: [episodes.id, EPISODE] } },
    ]);
    expect(h.revalidated).toEqual([SEASON_PATH]);
    expect(h.redirected).toEqual([]);
  });

  it("from the episode page: deletes and redirects to the season list", async () => {
    h.selects.push([{ id: EPISODE }]);
    h.selects.push([]);

    // The redirect surfaces as the NEXT_REDIRECT throw next/navigation
    // makes — that is the success path, not a failure.
    await expect(
      deleteEpisode(EPISODE, SEASON, SHOW, "season"),
    ).rejects.toMatchObject({
      digest: expect.stringContaining("NEXT_REDIRECT"),
    });

    expect(h.writes).toEqual([
      { op: "delete", where: { eq: [episodes.id, EPISODE] } },
    ]);
    expect(h.revalidated).toEqual([SEASON_PATH]);
    expect(h.redirected).toEqual([SEASON_PATH]);
  });

  it("still throws when the (episode, season, show) chain does not hold — a forged post", async () => {
    h.selects.push([]);

    await expect(
      deleteEpisode(EPISODE, SEASON, "other-show", "season"),
    ).rejects.toThrow("Episode not in this season/show");
    expect(h.writes).toEqual([]);
    expect(h.redirected).toEqual([]);
  });
});
