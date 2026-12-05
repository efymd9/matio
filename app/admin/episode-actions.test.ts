import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// The episode form actions (#193). What matters here is the CONTRACT, not
// the SQL: everything an admin can type wrong must come back as a code the
// form renders inline. A throw would reach them as the generic error page
// with only a digest — which is exactly how a duplicate episode number
// showed up in production on 2026-09-08.
const h = vi.hoisted(() => ({
  selects: [] as unknown[][],
  writes: [] as Array<{ op: string; values?: unknown }>,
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
// that the server-action transport turns into the navigation.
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
      values: (values: unknown) => ({
        returning: async () => {
          if (h.insertFails) throw h.insertFails;
          h.writes.push({ op: "insert", values });
          return [{ id: NEW_EPISODE }];
        },
      }),
    }),
    update: () => ({
      set: (values: unknown) => ({
        where: async () => {
          if (h.updateFails) throw h.updateFails;
          h.writes.push({ op: "update", values });
        },
      }),
    }),
    delete: () => ({ where: async () => undefined }),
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

import { createEpisode, updateEpisode, updateEpisodeAccess } from "./actions";

const NEW_EPISODE = "ep-new";
const SEASON = "season-1";
const SHOW = "show-1";
const EPISODE = "ep-1";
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

const VALID_NEW = { number: "2", title: "Ep 2", description: "" };
const VALID_EDIT = {
  number: "2",
  title: "Ep 2",
  description: "",
  access: "free",
};

beforeEach(() => {
  h.selects = [];
  h.writes = [];
  h.insertFails = null;
  h.updateFails = null;
  h.revalidated = [];
  h.redirected = [];
});

describe("createEpisode — typed errors, never a masked throw", () => {
  it("inserts, then opens the NEW episode's page — where its video is uploaded", async () => {
    h.selects.push([{ id: SEASON }]);

    // The redirect surfaces as the NEXT_REDIRECT throw next/navigation
    // makes — that is the success path, not a failure.
    await expect(
      createEpisode(SEASON, SHOW, IDLE, form(VALID_NEW)),
    ).rejects.toMatchObject({ digest: expect.stringContaining("NEXT_REDIRECT") });

    expect(h.writes).toEqual([
      {
        op: "insert",
        values: {
          seasonId: SEASON,
          number: 2,
          title: "Ep 2",
          description: null,
        },
      },
    ]);
    expect(h.revalidated).toContain(`/admin/shows/${SHOW}/seasons/${SEASON}`);
    expect(h.redirected).toEqual([
      `/admin/shows/${SHOW}/seasons/${SEASON}/episodes/${NEW_EPISODE}`,
    ]);
  });

  it("stays on the season page for 'add another': ok, the list refreshed, no redirect", async () => {
    h.selects.push([{ id: SEASON }]);

    // Creating a run of episodes first and uploading afterwards must not
    // cost a round-trip per episode.
    const state = await createEpisode(
      SEASON,
      SHOW,
      IDLE,
      form({ ...VALID_NEW, after: "stay" }),
    );

    expect(state).toEqual({ status: "ok" });
    expect(h.writes).toHaveLength(1);
    expect(h.revalidated).toEqual([`/admin/shows/${SHOW}/seasons/${SEASON}`]);
    expect(h.redirected).toEqual([]);
  });

  it("answers episode_number_taken when the season already holds that number", async () => {
    h.selects.push([{ id: SEASON }]);
    h.insertFails = uniqueViolation();

    const state = await createEpisode(SEASON, SHOW, IDLE, form(VALID_NEW));

    expect(state).toEqual({ status: "error", code: "episode_number_taken" });
    // Nothing written, no revalidation claiming a change happened — and the
    // admin stays on the form that holds the message.
    expect(h.writes).toEqual([]);
    expect(h.revalidated).toEqual([]);
    expect(h.redirected).toEqual([]);
  });

  it("re-throws a database failure that is not a duplicate number", async () => {
    h.selects.push([{ id: SEASON }]);
    h.insertFails = Object.assign(new Error("connection reset"), {
      cause: Object.assign(new Error("57P01"), { code: "57P01" }),
    });

    await expect(
      createEpisode(SEASON, SHOW, IDLE, form(VALID_NEW)),
    ).rejects.toThrow("connection reset");
  });

  it("answers title_required for a whitespace-only title, without touching the database", async () => {
    const state = await createEpisode(
      SEASON,
      SHOW,
      IDLE,
      form({ ...VALID_NEW, title: "   " }),
    );

    expect(state).toEqual({ status: "error", code: "title_required" });
    expect(h.writes).toEqual([]);
  });

  it.each([
    ["blank", ""],
    ["zero", "0"],
    ["negative", "-3"],
    ["fractional", "2.5"],
    // Past the form's ceiling, and past int4: Postgres used to answer the
    // second with 22003, which reached the admin as the masked error page.
    ["five-digit", "10000"],
    ["too large for the column", "10000000000"],
  ])("answers episode_number_invalid for a %s number", async (_label, value) => {
    const state = await createEpisode(
      SEASON,
      SHOW,
      IDLE,
      form({ ...VALID_NEW, number: value }),
    );

    expect(state).toEqual({ status: "error", code: "episode_number_invalid" });
    expect(h.writes).toEqual([]);
  });

  it("still throws when the (season, show) pair does not exist — a forged post, not a typo", async () => {
    h.selects.push([]);

    await expect(
      createEpisode(SEASON, "other-show", IDLE, form(VALID_NEW)),
    ).rejects.toThrow("Season not found");
  });
});

describe("updateEpisode — same contract on the edit form", () => {
  it("saves and reports ok", async () => {
    h.selects.push([{ id: EPISODE }]);

    const state = await updateEpisode(
      EPISODE,
      SEASON,
      SHOW,
      IDLE,
      form(VALID_EDIT),
    );

    expect(state).toEqual({ status: "ok" });
    expect(h.writes[0]?.op).toBe("update");
    // Both surfaces the edit can change: the episode page and the season
    // list that prints its number and title.
    expect(h.revalidated).toEqual([
      `/admin/shows/${SHOW}/seasons/${SEASON}/episodes/${EPISODE}`,
      `/admin/shows/${SHOW}/seasons/${SEASON}`,
    ]);
  });

  it.each([
    ["a lone start", { introStartSeconds: "5" }],
    ["a lone end", { introEndSeconds: "1:00" }],
  ])(
    "refuses %s instead of saving it as 'no markers'",
    async (_label, markers: Record<string, string>) => {
      // It used to answer ok and null both columns: the typed value was
      // thrown away without a word (#512).
      const state = await updateEpisode(
        EPISODE,
        SEASON,
        SHOW,
        IDLE,
        form({ ...VALID_EDIT, ...markers }),
      );

      expect(state).toEqual({ status: "error", code: "intro_markers_invalid" });
      expect(h.writes).toEqual([]);
    },
  );

  it("saves both columns as null when both fields are left empty", async () => {
    h.selects.push([{ id: EPISODE }]);

    const state = await updateEpisode(
      EPISODE,
      SEASON,
      SHOW,
      IDLE,
      form({ ...VALID_EDIT, introStartSeconds: "", introEndSeconds: " " }),
    );

    expect(state).toEqual({ status: "ok" });
    expect(h.writes[0]?.values).toMatchObject({
      introStartSeconds: null,
      introEndSeconds: null,
    });
  });

  it("takes the markers as a clock and stores seconds", async () => {
    h.selects.push([{ id: EPISODE }]);

    const state = await updateEpisode(
      EPISODE,
      SEASON,
      SHOW,
      IDLE,
      form({ ...VALID_EDIT, introStartSeconds: "0:05", introEndSeconds: "1:30" }),
    );

    expect(state).toEqual({ status: "ok" });
    expect(h.writes[0]?.values).toMatchObject({
      introStartSeconds: 5,
      introEndSeconds: 90,
    });
  });

  describe("against the video's length", () => {
    it.each([
      ["past the end", "900"],
      // The stored length is rounded, so the last second counts as past.
      ["exactly at the end", "2:00"],
    ])("refuses an end marker %s", async (_label, end) => {
      h.selects.push([{ id: EPISODE, durationSeconds: 120 }]);

      // "Skip intro" seeks to the end marker: 900 typed for 90 would skip
      // the whole two-minute episode.
      const state = await updateEpisode(
        EPISODE,
        SEASON,
        SHOW,
        IDLE,
        form({ ...VALID_EDIT, introStartSeconds: "5", introEndSeconds: end }),
      );

      expect(state).toEqual({ status: "error", code: "intro_markers_invalid" });
      expect(h.writes).toEqual([]);
    });

    it("keeps an end marker before the last second", async () => {
      h.selects.push([{ id: EPISODE, durationSeconds: 120 }]);

      const state = await updateEpisode(
        EPISODE,
        SEASON,
        SHOW,
        IDLE,
        form({ ...VALID_EDIT, introStartSeconds: "5", introEndSeconds: "119" }),
      );

      expect(state).toEqual({ status: "ok" });
      expect(h.writes[0]?.values).toMatchObject({ introEndSeconds: 119 });
    });

    it("does not check while the length is unknown — no video yet, or still processing", async () => {
      h.selects.push([{ id: EPISODE, durationSeconds: null }]);

      const state = await updateEpisode(
        EPISODE,
        SEASON,
        SHOW,
        IDLE,
        form({ ...VALID_EDIT, introStartSeconds: "5", introEndSeconds: "900" }),
      );

      expect(state).toEqual({ status: "ok" });
    });
  });

  it.each(["0", "10000000000"])(
    "answers episode_number_invalid on the edit form too (%s)",
    async (number) => {
      const state = await updateEpisode(
        EPISODE,
        SEASON,
        SHOW,
        IDLE,
        form({ ...VALID_EDIT, number }),
      );

      expect(state).toEqual({ status: "error", code: "episode_number_invalid" });
      expect(h.writes).toEqual([]);
    },
  );

  it("re-throws a database failure that is not a duplicate number", async () => {
    h.selects.push([{ id: EPISODE }]);
    h.updateFails = Object.assign(new Error("connection reset"), {
      cause: Object.assign(new Error("57P01"), { code: "57P01" }),
    });

    await expect(
      updateEpisode(EPISODE, SEASON, SHOW, IDLE, form(VALID_EDIT)),
    ).rejects.toThrow("connection reset");
  });

  it("answers episode_number_taken when renumbering onto a taken slot", async () => {
    h.selects.push([{ id: EPISODE }]);
    h.updateFails = uniqueViolation();

    const state = await updateEpisode(
      EPISODE,
      SEASON,
      SHOW,
      IDLE,
      form(VALID_EDIT),
    );

    expect(state).toEqual({ status: "error", code: "episode_number_taken" });
    expect(h.revalidated).toEqual([]);
  });

  it.each([
    ["end before start", { introStartSeconds: "30", introEndSeconds: "10" }],
    ["equal markers", { introStartSeconds: "30", introEndSeconds: "30" }],
    ["negative start", { introStartSeconds: "-1", introEndSeconds: "10" }],
    ["fractional end", { introStartSeconds: "1", introEndSeconds: "10.5" }],
    ["not a time", { introStartSeconds: "soon", introEndSeconds: "10" }],
    ["a clock with 75 seconds", { introStartSeconds: "0:05", introEndSeconds: "1:75" }],
  ])(
    "answers intro_markers_invalid for %s",
    async (_label, markers: Record<string, string>) => {
      const state = await updateEpisode(
        EPISODE,
        SEASON,
        SHOW,
        IDLE,
        form({ ...VALID_EDIT, ...markers }),
      );

      expect(state).toEqual({ status: "error", code: "intro_markers_invalid" });
      expect(h.writes).toEqual([]);
    },
  );

  it("keeps a valid intro pair and stores both markers", async () => {
    h.selects.push([{ id: EPISODE }]);

    const state = await updateEpisode(
      EPISODE,
      SEASON,
      SHOW,
      IDLE,
      form({ ...VALID_EDIT, introStartSeconds: "5", introEndSeconds: "20" }),
    );

    expect(state).toEqual({ status: "ok" });
    expect(h.writes[0]?.values).toMatchObject({
      introStartSeconds: 5,
      introEndSeconds: 20,
    });
  });

  it("answers title_required for a whitespace-only title on the edit form", async () => {
    const state = await updateEpisode(
      EPISODE,
      SEASON,
      SHOW,
      IDLE,
      form({ ...VALID_EDIT, title: "  " }),
    );

    expect(state).toEqual({ status: "error", code: "title_required" });
    expect(h.writes).toEqual([]);
  });

  it("still throws when the (episode, season, show) chain does not hold — a forged post", async () => {
    h.selects.push([]);

    await expect(
      updateEpisode(EPISODE, SEASON, "other-show", IDLE, form(VALID_EDIT)),
    ).rejects.toThrow("Episode not in this season/show");
    expect(h.writes).toEqual([]);
  });

  it("still throws for a forged access tier", async () => {
    await expect(
      updateEpisode(
        EPISODE,
        SEASON,
        SHOW,
        IDLE,
        form({ ...VALID_EDIT, access: "vip" }),
      ),
    ).rejects.toThrow("Invalid access tier");
  });
});

describe("updateEpisodeAccess — the paywall setting from the season page's row", () => {
  it("writes the tier and refreshes both pages that print it", async () => {
    h.selects.push([{ id: EPISODE }]);

    const result = await updateEpisodeAccess(EPISODE, SEASON, SHOW, "free");

    expect(result).toEqual({ ok: true });
    expect(h.writes).toEqual([{ op: "update", values: { access: "free" } }]);
    expect(h.revalidated).toEqual([
      `/admin/shows/${SHOW}/seasons/${SEASON}`,
      `/admin/shows/${SHOW}/seasons/${SEASON}/episodes/${EPISODE}`,
    ]);
  });

  it("answers ok:false when the write fails — never a throw, and never the driver's text", async () => {
    h.selects.push([{ id: EPISODE }]);
    // A throw here used to replace the whole season page with the masked
    // error screen (#512). The driver's message quotes the statement — the
    // log line carries the id and the error's class only.
    h.updateFails = Object.assign(new Error('update "episodes" set "access" failed'), {
      name: "PostgresError",
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await updateEpisodeAccess(EPISODE, SEASON, SHOW, "member");

    expect(result).toEqual({ ok: false });
    expect(h.revalidated).toEqual([]);
    expect(logged).toHaveBeenCalledWith("updateEpisodeAccess failed", {
      episodeId: EPISODE,
      error: "PostgresError",
    });
    expect(JSON.stringify(logged.mock.calls)).not.toContain("set \"access\"");
    logged.mockRestore();
  });

  it("still throws for a tier outside the enum — a forged call", async () => {
    await expect(
      updateEpisodeAccess(EPISODE, SEASON, SHOW, "vip" as never),
    ).rejects.toThrow("Invalid access tier");
    expect(h.writes).toEqual([]);
  });

  it("still throws when the (episode, season, show) chain does not hold", async () => {
    h.selects.push([]);

    await expect(
      updateEpisodeAccess(EPISODE, SEASON, "other-show", "free"),
    ).rejects.toThrow("Episode not in this season/show");
    expect(h.writes).toEqual([]);
  });
});
