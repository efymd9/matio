import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// The show-level admin actions changed in #512: what setFeaturedShow writes
// (and refuses to write), what a save does with artwork the form did not
// send, how the catalog cache is expired, and the typed cast-role save. The
// query builder is the queue-driven fake of branching-actions.test.ts:
// every db.select() resolves to the next queued result, every write is
// recorded with its table, values and WHERE.
const h = vi.hoisted(() => ({
  selects: [] as unknown[][],
  where: [] as unknown[],
  locks: [] as unknown[],
  writes: [] as Array<{
    op: string;
    table: unknown;
    values?: unknown;
    where?: unknown;
  }>,
  failWrites: false,
  revalidated: [] as string[],
  tags: [] as unknown[][],
  blobDeletes: [] as string[],
  redirects: [] as string[],
}));

vi.mock("@/lib/admin", () => ({ requireAdmin: async () => ({ id: "admin-1" }) }));
vi.mock("@/lib/mux", () => ({ getMux: () => ({}) }));
vi.mock("@vercel/blob", () => ({
  del: async (url: string) => {
    h.blobDeletes.push(url);
  },
}));
vi.mock("next/cache", () => ({
  revalidatePath: (p: string) => {
    h.revalidated.push(p);
  },
  revalidateTag: (...args: unknown[]) => {
    h.tags.push(args);
  },
  unstable_cache: (fn: unknown) => fn,
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    h.redirects.push(to);
  },
}));

function writer(op: string) {
  return (table: unknown) => {
    const record = async (values?: unknown, where?: unknown) => {
      if (h.failWrites) throw new Error("connection reset");
      h.writes.push({ op, table, values, where });
    };
    return {
      set: (values: unknown) => ({
        where: (where: unknown) => record(values, where),
      }),
      where: (where: unknown) => record(undefined, where),
      values: (values: unknown) => {
        const done = record(values);
        return Object.assign(done, {
          returning: async () => {
            await done;
            return [{ id: "new-show" }];
          },
        });
      },
    };
  };
}

function select() {
  const result = h.selects.shift() ?? [];
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    where: (clause: unknown) => {
      h.where.push(clause);
      return chain;
    },
    orderBy: () => chain,
    limit: () => chain,
    for: (mode: unknown) => {
      h.locks.push(mode);
      return Promise.resolve(result);
    },
    then: (
      resolve: (v: unknown) => unknown,
      reject: (e: unknown) => unknown,
    ) => Promise.resolve(result).then(resolve, reject),
  };
  return chain;
}

const fakeDb = {
  select,
  update: writer("update"),
  delete: writer("delete"),
  insert: writer("insert"),
};
vi.mock("@/db", () => ({
  db: {
    select,
    update: writer("update"),
    delete: writer("delete"),
    insert: writer("insert"),
    transaction: async (fn: (tx: unknown) => Promise<void>) => fn(fakeDb),
  },
}));
vi.mock("drizzle-orm", () => ({
  and: (...clauses: unknown[]) => clauses,
  asc: () => undefined,
  eq: (column: unknown, value: unknown) => ({ eq: [column, value] }),
  ne: (column: unknown, value: unknown) => ({ ne: [column, value] }),
  inArray: (column: unknown, values: unknown) => ({ inArray: [column, values] }),
  isNull: (column: unknown) => ({ isNull: column }),
  // The tagged-template form keeps what was interpolated, so a test can
  // tell `sql`${shows.updatedAt}`` from any other fragment.
  sql: Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) => ({
      sql: [...strings],
      values,
    }),
    { raw: () => undefined },
  ),
}));

import { showActors, shows } from "@/db/schema";
import {
  createShow,
  setFeaturedShow,
  softDeleteShow,
  unsetFeaturedShow,
  updateCastCharacter,
  updateShow,
} from "./actions";

const SHOW = "show-1";
const BLOB = "https://store.public.blob.vercel-storage.com/shows";

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return fd;
}

beforeEach(() => {
  h.selects = [];
  h.where = [];
  h.locks = [];
  h.writes = [];
  h.failWrites = false;
  h.revalidated = [];
  h.tags = [];
  h.blobDeletes = [];
  h.redirects = [];
});

describe("setFeaturedShow", () => {
  it("checks the target first, under a row lock: published and not deleted", async () => {
    h.selects = [[{ id: SHOW }]];
    await setFeaturedShow(SHOW);

    expect(h.where[0]).toEqual([
      { eq: [shows.id, SHOW] },
      { eq: [shows.status, "published"] },
      { isNull: shows.deletedAt },
    ]);
    expect(h.locks).toEqual(["update"]);
  });

  it("clears only the OTHER flagged shows, keeps their updated_at, then flags the target", async () => {
    h.selects = [[{ id: SHOW }]];
    await setFeaturedShow(SHOW);

    expect(h.writes.map((w) => [w.op, w.table])).toEqual([
      ["update", shows],
      ["update", shows],
    ]);
    const [clear, flag] = h.writes;
    // `id <> target`: the target itself is not un-flagged first.
    expect(clear.where).toEqual([
      { eq: [shows.featured, true] },
      { ne: [shows.id, SHOW] },
    ]);
    // updated_at is set to ITSELF — an explicit value wins over the
    // column's $onUpdate hook, so the show that loses the banner does not
    // jump to the top of the list or move its sitemap <lastmod>.
    const cleared = clear.values as { featured: boolean; updatedAt: { values: unknown[] } };
    expect(cleared.featured).toBe(false);
    expect(cleared.updatedAt.values).toEqual([shows.updatedAt]);
    // The target's own write carries no updated_at: it is bumped as usual.
    expect(flag.values).toEqual({ featured: true });
    expect(flag.where).toEqual([
      { eq: [shows.id, SHOW] },
      { eq: [shows.status, "published"] },
      { isNull: shows.deletedAt },
    ]);
  });

  it("changes nothing when the target is a draft or deleted — the current banner show keeps it", async () => {
    // A click from a stale tab: the show has since been unpublished, so the
    // lookup finds no eligible row. The old order cleared every flag first.
    h.selects = [[]];
    await setFeaturedShow(SHOW);

    expect(h.writes).toEqual([]);
    // The stale page still refreshes, so it shows the truth.
    expect(h.revalidated).toContain(`/admin/shows/${SHOW}`);
  });

  it("expires the cached catalog immediately and refreshes the home page and the admin", async () => {
    h.selects = [[{ id: SHOW }]];
    await setFeaturedShow(SHOW);

    expect(h.tags).toEqual([["catalog", { expire: 0 }]]);
    expect(h.revalidated).toEqual(["/", "/admin", `/admin/shows/${SHOW}`]);
  });
});

describe("the catalog cache", () => {
  it("is expired with { expire: 0 } — never a stale-while-revalidate profile — by every show mutation", async () => {
    await unsetFeaturedShow(SHOW);
    await softDeleteShow(SHOW);
    h.selects = [[{ posterImageUrl: null, heroImageUrl: null, status: "draft" }]];
    await updateShow(SHOW, { status: "idle" }, form({ title: "Test", slug: "test-show" }));
    await createShow({ status: "idle" }, form({ title: "Test", slug: "test-show" }));

    expect(h.tags).toHaveLength(4);
    for (const call of h.tags) expect(call).toEqual(["catalog", { expire: 0 }]);
  });
});

describe("updateShow — artwork the form did not send", () => {
  const prev = {
    posterImageUrl: `${BLOB}/poster-old.jpg`,
    heroImageUrl: `${BLOB}/hero-old.jpg`,
    status: "draft",
  };
  const showWrite = () =>
    h.writes.find((w) => w.op === "update" && w.table === shows)!.values as Record<
      string,
      unknown
    >;

  it("leaves both columns out of the write and deletes no file", async () => {
    // A save made while an upload ran used to send no artwork keys (the
    // URL input was disabled); the missing key was read as "cleared".
    h.selects = [[prev]];
    const result = await updateShow(
      SHOW,
      { status: "idle" },
      form({ title: "Test", slug: "test-show" }),
    );

    expect(result).toEqual({ status: "ok" });
    expect(showWrite()).not.toHaveProperty("posterImageUrl");
    expect(showWrite()).not.toHaveProperty("heroImageUrl");
    expect(showWrite()).toMatchObject({ title: "Test", slug: "test-show" });
    expect(h.blobDeletes).toEqual([]);
  });

  it("still clears a field that was sent EMPTY, and deletes its file", async () => {
    h.selects = [[prev]];
    await updateShow(
      SHOW,
      { status: "idle" },
      form({
        title: "Test",
        slug: "test-show",
        posterImageUrl: "",
        heroImageUrl: prev.heroImageUrl,
      }),
    );

    expect(showWrite().posterImageUrl).toBeNull();
    expect(showWrite().heroImageUrl).toBe(prev.heroImageUrl);
    // Only the cleared poster's file goes; the unchanged cover's stays.
    expect(h.blobDeletes).toEqual([prev.posterImageUrl]);
  });

  it("deletes the old file when a field is replaced", async () => {
    h.selects = [[prev]];
    await updateShow(
      SHOW,
      { status: "idle" },
      form({
        title: "Test",
        slug: "test-show",
        heroImageUrl: `${BLOB}/hero-new.jpg`,
      }),
    );

    expect(showWrite().heroImageUrl).toBe(`${BLOB}/hero-new.jpg`);
    expect(showWrite()).not.toHaveProperty("posterImageUrl");
    expect(h.blobDeletes).toEqual([prev.heroImageUrl]);
  });
});

describe("createShow", () => {
  it("writes artwork only for the fields the form sent, then opens the new show", async () => {
    await createShow(
      { status: "idle" },
      form({ title: " Test ", slug: "test-show", posterImageUrl: `${BLOB}/poster-a.jpg` }),
    );

    const [insert] = h.writes;
    expect(insert.op).toBe("insert");
    expect(insert.table).toBe(shows);
    expect(insert.values).toMatchObject({
      title: "Test",
      slug: "test-show",
      posterImageUrl: `${BLOB}/poster-a.jpg`,
      status: "draft",
    });
    expect(insert.values).not.toHaveProperty("heroImageUrl");
    expect(h.redirects).toEqual(["/admin/shows/new-show"]);
  });
});

describe("updateCastCharacter", () => {
  it("saves the trimmed role for that actor in that show and answers ok", async () => {
    const result = await updateCastCharacter(
      SHOW,
      "actor-1",
      { status: "idle" },
      form({ characterName: "  The Stranger  " }),
    );

    expect(result).toEqual({ status: "ok" });
    expect(h.writes).toEqual([
      {
        op: "update",
        table: showActors,
        values: { characterName: "The Stranger" },
        where: [
          { eq: [showActors.showId, SHOW] },
          { eq: [showActors.actorId, "actor-1"] },
        ],
      },
    ]);
    expect(h.revalidated).toEqual([`/admin/shows/${SHOW}`]);
  });

  it("stores an emptied role as NULL", async () => {
    await updateCastCharacter(SHOW, "actor-1", { status: "idle" }, form({ characterName: "   " }));
    expect(h.writes[0].values).toEqual({ characterName: null });
  });

  it("answers a typed error when the write fails, instead of throwing", async () => {
    h.failWrites = true;
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await updateCastCharacter(
      SHOW,
      "actor-1",
      { status: "idle" },
      form({ characterName: "Role" }),
    );

    expect(result).toEqual({ status: "error", code: "unknown" });
    expect(h.revalidated).toEqual([]);
    // Ids and the error's class — not the driver's message, which would
    // quote the bound values.
    expect(logged).toHaveBeenCalledWith("updateCastCharacter failed", {
      showId: SHOW,
      actorId: "actor-1",
      error: "Error",
    });
    expect(JSON.stringify(logged.mock.calls)).not.toContain("connection reset");
    logged.mockRestore();
  });
});
