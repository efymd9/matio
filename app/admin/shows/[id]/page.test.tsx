import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ru } from "@/lib/i18n/admin-dictionaries";

// The show page, /admin/shows/[id] (#512). The JSX tree is inspected, not
// rendered. What the page is opened for — seasons and episodes — comes
// first and leads straight to each episode; the reads are five, one of
// them carrying every season and episode; every destructive dialog says
// what it really takes with it.
const h = vi.hoisted(() => ({
  selects: [] as Array<{
    fields?: Record<string, unknown>;
    from?: unknown;
    joins: Array<{ kind: string; args: unknown[] }>;
    where?: unknown;
    orderBy?: unknown[];
  }>,
  results: [] as unknown[][],
  configured: true,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/lib/i18n/admin-server", () => ({
  getAdminDict: async () => ({ locale: "ru", t: ru }),
}));
vi.mock("@/lib/resend", () => ({ resendConfigured: () => h.configured }));
vi.mock("drizzle-orm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("drizzle-orm")>()),
  and: (...clauses: unknown[]) => clauses,
  asc: (column: unknown) => ({ asc: column }),
  eq: (a: unknown, b: unknown) => ({ eq: [a, b] }),
  isNull: (column: unknown) => ({ isNull: column }),
  notInArray: (column: unknown, values: unknown) => ({ notInArray: [column, values] }),
}));
// Queue-driven: the n-th select resolves to the n-th queued result.
vi.mock("@/db", () => ({
  db: {
    select: (fields?: Record<string, unknown>) => {
      const rec: (typeof h.selects)[number] = { fields, joins: [] };
      const index = h.selects.push(rec) - 1;
      const result = () => h.results[index] ?? [];
      const chain = {
        from: (t: unknown) => ((rec.from = t), chain),
        leftJoin: (...args: unknown[]) => (rec.joins.push({ kind: "left", args }), chain),
        innerJoin: (...args: unknown[]) => (rec.joins.push({ kind: "inner", args }), chain),
        where: (w: unknown) => ((rec.where = w), chain),
        orderBy: (...o: unknown[]) => ((rec.orderBy = o), chain),
        limit: () => chain,
        then: (resolve: (v: unknown) => unknown) => Promise.resolve(result()).then(resolve),
      };
      return chain;
    },
  },
}));
// Bound server actions are opaque; these stand-ins keep name and arguments.
vi.mock("@/app/admin/actions", () => {
  const action = (name: string) => ({
    bind: (...args: unknown[]) => ({ action: name, boundArgs: args.slice(1) }),
  });
  return Object.fromEntries(
    [
      "addActorToShow",
      "createSeason",
      "deleteSeason",
      "moveCastMember",
      "removeActorFromShow",
      "setFeaturedShow",
      "softDeleteShow",
      "unsetFeaturedShow",
      "updateCastCharacter",
      "updateShow",
    ].map((name) => [name, action(name)]),
  );
});
vi.mock("@/app/admin/reminder-actions", () => ({
  sendShowReminders: async () => ({ status: "idle" }),
}));
// The show form is a "use client" module. In a real server render every
// export of it is a client reference — a FUNCTION standing in for the value
// (Next's flight loader: `registerClientReference(function(){throw…}, …)`),
// so a constant read off it on the server is `undefined`. Vitest imports the
// real module, so the page's view of it is emulated here: components stay
// what they are (the tree is matched by identity), every other export
// becomes such an opaque function. A page that dots into one of them builds
// `undefined` ids, and the nav test below says so.
vi.mock("@/components/admin/show-form", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(
    Object.entries(real).map(([name, value]) => [
      name,
      typeof value === "function"
        ? value
        : () => {
            throw new Error(`client reference ${name} read on the server`);
          },
    ]),
  );
});

import { actors, episodes, seasons, showActors, showReminders, shows } from "@/db/schema";
import { sendShowReminders } from "@/app/admin/reminder-actions";
import { ConfirmDeleteButton } from "@/components/admin/confirm-delete-button";
import { RemindersPanel } from "@/components/admin/reminders-panel";
import { SectionNav } from "@/components/admin/section-nav";
import { ShowForm } from "@/components/admin/show-form";
import { TypedActionForm } from "@/components/admin/typed-action-form";
import {
  AdminPageHeader,
  Badge,
  EmptyState,
  EpisodeStatusBadgeView,
  Panel,
} from "@/components/admin/ui";
import { DangerPanel } from "@/components/admin/ui-server";
import { Input } from "@/components/ui/input";
import EditShowPage, { generateMetadata } from "./page";

type AnyElement = ReactElement<Record<string, unknown>>;

function elements(node: ReactNode): AnyElement[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement(node)) return [];
  const el = node as AnyElement;
  const nested = Object.values(el.props).flatMap((v) =>
    Array.isArray(v) || isValidElement(v) ? elements(v as ReactNode) : [],
  );
  return [el, ...nested];
}

/** What an element SAYS: its children's text only, no attributes. */
function said(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(said).join("");
  if (!isValidElement(node)) return "";
  return said((node as AnyElement).props.children as ReactNode);
}

const SHOW_ID = "5b0f6a1e-3c2d-4e7f-9a8b-0c1d2e3f4a5b";
const SHOW = {
  id: SHOW_ID,
  slug: "test-show",
  title: "Test Show",
  description: "A test description.",
  posterImageUrl: "/shows/test-poster.png",
  heroImageUrl: null,
  genre: ["drama", "thriller"],
  status: "published",
  orientation: "vertical",
  featured: false,
  justReleased: true,
  popularNow: false,
};

const S1 = { id: "s1", number: 1, title: "Beginnings" };
const S2 = { id: "s2", number: 2, title: null };
const S3 = { id: "s3", number: 4, title: "Empty one" };
const ep = (
  id: string,
  seasonId: string,
  number: number,
  over: Record<string, unknown> = {},
) => ({
  id,
  seasonId,
  number,
  title: `Episode ${id}`,
  status: "ready",
  access: "subscriber",
  muxAssetId: "asset",
  branchOfEpisodeId: null,
  ...over,
});
// The LEFT JOIN's rows, in the query's order (season number, episode number).
const SEASON_ROWS = [
  { season: S1, episode: ep("s1e1", "s1", 1, { access: "free" }) },
  { season: S1, episode: ep("s1e2", "s1", 2, { status: "processing" }) },
  { season: S1, episode: ep("s1e3", "s1", 3, { status: "processing", muxAssetId: null }) },
  { season: S1, episode: ep("s1b", "s1", 901, { branchOfEpisodeId: "s1e2", access: "member" }) },
  { season: S2, episode: ep("s2e1", "s2", 1) },
  // A branch whose parent is not among this show's episodes.
  { season: S2, episode: ep("s2b", "s2", 902, { branchOfEpisodeId: "gone" }) },
  { season: S3, episode: null },
];
const CAST = [
  { actorId: "a1", name: "Test Actor One", tagline: "A fixture", avatarImageUrl: null, characterName: "Lead" },
  { actorId: "a2", name: "Test Actor Two", tagline: null, avatarImageUrl: "/actors/two.png", characterName: null },
];
const AVAILABLE = [{ id: "a3", name: "Test Actor Three" }];

function queue(over: {
  show?: unknown;
  seasonRows?: unknown[];
  cast?: unknown[];
  available?: unknown[];
  reminders?: unknown[];
} = {}) {
  h.results = [
    over.show === null ? [] : [over.show ?? SHOW],
    over.seasonRows ?? SEASON_ROWS,
    over.cast ?? CAST,
    over.available ?? AVAILABLE,
    over.reminders ?? [{ pending: 12, sent: 30 }],
  ];
}
// Each render starts the select log afresh — the queue is read by index.
const page = () => {
  h.selects = [];
  return EditShowPage({ params: Promise.resolve({ id: SHOW_ID }) });
};
const panels = (tree: ReactNode) => elements(tree).filter((el) => el.type === Panel);
const panel = (tree: ReactNode, title: string) => panels(tree).find((p) => p.props.title === title)!;
const hrefs = (node: ReactNode) =>
  elements(node)
    .map((el) => el.props.href)
    .filter((href): href is string => typeof href === "string");

beforeEach(() => {
  h.selects = [];
  h.configured = true;
  queue();
});

describe("/admin/shows/[id] — the reads", () => {
  it("is titled «Сериал» in the tab", async () => {
    expect(await generateMetadata()).toEqual({ title: ru.pageTitle.show });
  });

  it("answers 404 for a malformed id before any read — not Postgres's 22P02 error page", async () => {
    h.selects = [];
    await expect(
      EditShowPage({ params: Promise.resolve({ id: "5b0f6a1e-3c2d" }) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(h.selects).toHaveLength(0);
  });

  it("answers 404 for a show that does not exist or was deleted", async () => {
    queue({ show: null });
    await expect(page()).rejects.toThrow("NEXT_NOT_FOUND");
    // Nothing else is read for a missing show.
    expect(h.selects).toHaveLength(1);
    expect(h.selects[0].where).toEqual([{ eq: [shows.id, SHOW_ID] }, { isNull: shows.deletedAt }]);
  });

  it("reads seasons AND every episode in one LEFT JOIN — five selects in all", async () => {
    await page();

    expect(h.selects.map((s) => s.from)).toEqual([shows, seasons, showActors, actors, showReminders]);
    const tree = h.selects[1];
    expect(tree.joins).toEqual([
      { kind: "left", args: [episodes, { eq: [episodes.seasonId, seasons.id] }] },
    ]);
    expect(tree.where).toEqual({ eq: [seasons.showId, SHOW_ID] });
    expect(tree.orderBy).toEqual([{ asc: seasons.number }, { asc: episodes.number }]);
    const fields = tree.fields as { season: object; episode: object };
    expect(Object.keys(fields.season).sort()).toEqual(["id", "number", "title"]);
    expect(Object.keys(fields.episode).sort()).toEqual([
      "access",
      "branchOfEpisodeId",
      "id",
      "muxAssetId",
      "number",
      "seasonId",
      "status",
      "title",
    ]);
  });

  it("offers for the cast only actors who are not in it yet", async () => {
    await page();
    expect(h.selects[3].where).toEqual({ notInArray: [actors.id, ["a1", "a2"]] });

    queue({ cast: [] });
    await page();
    expect(h.selects[3].where).toBeUndefined();
  });
});

describe("/admin/shows/[id] — header and section nav", () => {
  it("names the show under Shows, with its status and its public address", async () => {
    const header = elements(await page()).find((el) => el.type === AdminPageHeader)!;

    expect(header.props.crumbs).toEqual([{ label: ru.nav.shows, href: "/admin" }]);
    expect(header.props.title).toBe("Test Show");
    expect(said(header.props.subtitle as ReactNode)).toBe("/shows/test-show");
    const pills = elements(header.props.pills as ReactNode).filter((el) => el.type === Badge);
    expect(pills.map((p) => [p.props.tone, said(p)])).toEqual([
      ["green", ru.showEdit.statusPublished],
    ]);
  });

  it("links to the public page — in a new tab — only when the show is published", async () => {
    const header = elements(await page()).find((el) => el.type === AdminPageHeader)!;
    const [open] = elements(header.props.actions as ReactNode);
    expect(open.props.href).toBe("/shows/test-show");
    expect(open.props.target).toBe("_blank");
    expect(open.props.rel).toBe("noopener noreferrer");
    expect(said(open)).toContain(ru.showEdit.viewOnSite);
    expect(said(open)).toContain(ru.showEdit.newTabHint);

    queue({ show: { ...SHOW, status: "draft" } });
    const draft = elements(await page()).find((el) => el.type === AdminPageHeader)!;
    expect(draft.props.actions).toBeNull();
    const pills = elements(draft.props.pills as ReactNode).filter((el) => el.type === Badge);
    expect(pills.map((p) => [p.props.tone, said(p)])).toEqual([
      ["neutral", ru.showEdit.statusDraft],
    ]);
  });

  it("shows the banner pill only for a PUBLISHED flagged show", async () => {
    const pillsOf = async (show: object) => {
      queue({ show });
      const header = elements(await page()).find((el) => el.type === AdminPageHeader)!;
      return elements(header.props.pills as ReactNode)
        .filter((el) => el.type === Badge)
        .map((p) => said(p));
    };
    expect(await pillsOf({ ...SHOW, featured: true })).toEqual([
      ru.showEdit.statusPublished,
      ru.showEdit.featured,
    ]);
    // A draft still carrying the flag is not on the banner.
    expect(await pillsOf({ ...SHOW, featured: true, status: "draft" })).toEqual([
      ru.showEdit.statusDraft,
    ]);
  });

  it("has an in-page nav: Episodes first, then the form's panels, the cast, the emails", async () => {
    const tree = await page();
    const nav = elements(tree).find((el) => el.type === SectionNav)!;

    expect(nav.props.label).toBe(ru.showEdit.sectionNavAria);
    expect(nav.props.sections).toEqual([
      { id: "episodes", label: ru.showEdit.navEpisodes },
      { id: "details", label: ru.showEdit.navDetails },
      { id: "artwork", label: ru.showEdit.navArtwork },
      { id: "cast", label: ru.showEdit.navCast },
      { id: "reminders", label: ru.showEdit.navReminders },
    ]);
    // Every link of the page's own lands on a panel that exists.
    const ids = panels(tree).map((p) => p.props.id);
    for (const id of ["episodes", "cast", "reminders"]) expect(ids).toContain(id);
  });
});

describe("/admin/shows/[id] — seasons and episodes", () => {
  it("is the FIRST panel — above the show form", async () => {
    const all = elements(await page());
    const seasonsPanel = all.findIndex(
      (el) => el.type === Panel && el.props.title === ru.showEdit.seasonsTitle,
    );
    const form = all.findIndex((el) => el.type === ShowForm);

    expect(panels(all[0])[0].props.title).toBe(ru.showEdit.seasonsTitle);
    expect(seasonsPanel).toBeGreaterThan(-1);
    expect(seasonsPanel).toBeLessThan(form);
  });

  it("lists every season with a link to it, its episode count and how many are ready", async () => {
    const tree = panel(await page(), ru.showEdit.seasonsTitle);
    const headings = elements(tree).filter((el) => el.type === "h3");

    expect(headings.map((hd) => said(hd))).toEqual([
      `${ru.showEdit.seasonLabel(1)} · Beginnings`,
      ru.showEdit.seasonLabel(2),
      `${ru.showEdit.seasonLabel(4)} · Empty one`,
    ]);
    expect(headings.map((hd) => hrefs(hd)[0])).toEqual([
      `/admin/shows/${SHOW_ID}/seasons/s1`,
      `/admin/shows/${SHOW_ID}/seasons/s2`,
      `/admin/shows/${SHOW_ID}/seasons/s3`,
    ]);
    const summaries = elements(tree)
      .filter((el) => el.type === "p")
      .map((el) => said(el));
    // Branches are counted apart: three episodes, one ready, one branch.
    expect(summaries).toContain(ru.showEdit.seasonSummary({ total: 3, ready: 1, branches: 1 }));
    expect(summaries).toContain("3 эпизода · 1 готово · 1 ветка");
    expect(summaries).toContain("1 эпизод · 1 готово · 1 ветка");
    expect(summaries).toContain("эпизодов нет");
    expect(summaries).toContain(ru.showEdit.noEpisodesInSeason);
    expect(said(panel(await page(), ru.showEdit.seasonsTitle).props.right as ReactNode)).toBe(
      ru.showEdit.seasonCount(3),
    );
  });

  it("links straight to every episode — numbered ones in order, branches after them", async () => {
    const tree = panel(await page(), ru.showEdit.seasonsTitle);
    const episodeLinks = hrefs(tree).filter((href) => href.includes("/episodes/"));

    expect(episodeLinks).toEqual([
      `/admin/shows/${SHOW_ID}/seasons/s1/episodes/s1e1`,
      `/admin/shows/${SHOW_ID}/seasons/s1/episodes/s1e2`,
      `/admin/shows/${SHOW_ID}/seasons/s1/episodes/s1e3`,
      `/admin/shows/${SHOW_ID}/seasons/s1/episodes/s1b`,
      `/admin/shows/${SHOW_ID}/seasons/s2/episodes/s2e1`,
      `/admin/shows/${SHOW_ID}/seasons/s2/episodes/s2b`,
    ]);
  });

  it("shows each episode's number, title, video status and who can watch; marks branches", async () => {
    const tree = panel(await page(), ru.showEdit.seasonsTitle);
    const rows = elements(tree).filter((el) => el.type === "li");
    const row = (i: number) => {
      const el = rows[i];
      const status = elements(el).find((x) => x.type === EpisodeStatusBadgeView)!;
      return {
        text: said(el),
        state: status.props.state,
        badges: elements(el)
          .filter((x) => x.type === Badge)
          .map((b) => said(b)),
      };
    };

    expect(row(0).text).toContain("E1");
    expect(row(0).text).toContain("Episode s1e1");
    expect(row(0).text).toContain(ru.accessSelect.free);
    expect(row(0).state).toBe("ready");
    expect(row(1).state).toBe("processing");
    // No Mux asset: nothing was ever uploaded, whatever the status column says.
    expect(row(2).state).toBe("none");
    // A branch of episode 2 of this show…
    expect(row(3).badges).toEqual([ru.fork.branchOfBadge(2)]);
    expect(row(3).text).toContain(ru.accessSelect.member);
    // …and one whose parent is not on the page.
    expect(row(5).badges).toEqual([ru.fork.branchBadge]);
    // The status labels are the dictionary's, not the raw enum.
    const labels = elements(rows[0]).find((x) => x.type === EpisodeStatusBadgeView)!.props.labels;
    expect(labels).toEqual({
      none: ru.adminUi.noVideo,
      processing: ru.adminUi.processing,
      ready: ru.adminUi.ready,
      errored: ru.adminUi.error,
    });
  });

  it("offers «Добавить эпизод» into each season", async () => {
    const tree = panel(await page(), ru.showEdit.seasonsTitle);
    const add = elements(tree).filter((el) => said(el) === ru.showEdit.addEpisode && el.props.href);
    expect(add.map((el) => el.props.href)).toEqual([
      `/admin/shows/${SHOW_ID}/seasons/s1`,
      `/admin/shows/${SHOW_ID}/seasons/s2`,
      `/admin/shows/${SHOW_ID}/seasons/s3`,
    ]);
  });

  it("starts the add-season form at the next free number", async () => {
    const tree = panel(await page(), ru.showEdit.seasonsTitle);
    const form = elements(tree).find((el) => el.type === TypedActionForm)!;

    expect(form.props.action).toEqual({ action: "createSeason", boundArgs: [SHOW_ID] });
    expect(form.props.resetOnSuccess).toBe(true);
    const number = elements(form).find((el) => el.type === Input && el.props.name === "number")!;
    // Seasons 1, 2 and 4 exist: one past the highest, not the count + 1.
    expect(number.props.defaultValue).toBe(5);
    expect(number.props.required).toBe(true);
    expect(number.props["aria-label"]).toBe(ru.showEdit.seasonNumberAria);
  });

  it("says what is missing, and starts at 1, when the show has no seasons", async () => {
    queue({ seasonRows: [] });
    const tree = panel(await page(), ru.showEdit.seasonsTitle);

    const empty = elements(tree).find((el) => el.type === EmptyState)!;
    expect(empty.props.title).toBe(ru.showEdit.noSeasonsTitle);
    expect(empty.props.hint).toBe(ru.showEdit.noSeasonsHint);
    const number = elements(tree).find((el) => el.type === Input && el.props.name === "number")!;
    expect(number.props.defaultValue).toBe(1);
  });
});

describe("/admin/shows/[id] — deleting a season", () => {
  it("is a hard delete, and says so: episodes, branches, viewers' progress, statistics", async () => {
    const tree = panel(await page(), ru.showEdit.seasonsTitle);
    const forms = elements(tree).filter((el) => el.type === "form");
    expect(forms.map((f) => f.props.action)).toEqual([
      { action: "deleteSeason", boundArgs: ["s1", SHOW_ID] },
      { action: "deleteSeason", boundArgs: ["s2", SHOW_ID] },
      { action: "deleteSeason", boundArgs: ["s3", SHOW_ID] },
    ]);

    const [first, , empty] = elements(tree).filter((el) => el.type === ConfirmDeleteButton);
    expect(first.props.title).toBe(ru.showEdit.deleteSeasonTitle(1));
    expect(first.props.message).toBe(
      ru.showEdit.deleteSeasonConfirm(1, { episodes: 3, branches: 1 }),
    );
    const message = String(first.props.message);
    expect(message).toContain("Сезон 1 будет удалён безвозвратно вместе с 3 эпизодами и 1 веткой.");
    expect(message).toContain("прогресс просмотра зрителей");
    expect(message).toContain("статистика просмотров");
    expect(message).toContain("Отменить удаление нельзя.");
    // An empty season is not dressed up as a catastrophe.
    expect(empty.props.message).toBe(
      "Сезон 4 пуст — в нём нет эпизодов. Он будет удалён безвозвратно.",
    );
  });

  it("declines the counts", () => {
    const say = (episodes: number, branches: number) =>
      ru.showEdit.deleteSeasonConfirm(2, { episodes, branches });
    expect(say(1, 0)).toContain("вместе с 1 эпизодом.");
    expect(say(2, 0)).toContain("вместе с 2 эпизодами.");
    expect(say(5, 2)).toContain("вместе с 5 эпизодами и 2 ветками.");
    // A season holding only branches does not count "0 episodes".
    expect(say(0, 1)).toContain("вместе с 1 веткой.");
    expect(say(0, 1)).not.toContain("0 эпизод");
  });

  it("warns that branches in OTHER seasons whose parent is here become listed episodes", async () => {
    queue({
      seasonRows: [
        { season: S1, episode: ep("s1e1", "s1", 1) },
        { season: S1, episode: ep("s1e2", "s1", 2) },
        // Same-season branch: deleted together with its parent.
        { season: S1, episode: ep("s1b", "s1", 901, { branchOfEpisodeId: "s1e2" }) },
        { season: S2, episode: ep("s2e1", "s2", 1) },
        // Cross-season branches of s1e2: they outlive a delete of season 1.
        { season: S2, episode: ep("s2b1", "s2", 902, { branchOfEpisodeId: "s1e2" }) },
        { season: S2, episode: ep("s2b2", "s2", 903, { branchOfEpisodeId: "s1e2" }) },
      ],
    });
    const tree = panel(await page(), ru.showEdit.seasonsTitle);
    const [first, second] = elements(tree).filter((el) => el.type === ConfirmDeleteButton);

    expect(first.props.message).toBe(
      ru.showEdit.deleteSeasonConfirm(1, { episodes: 2, branches: 1, orphanedBranches: 2 }),
    );
    expect(String(first.props.message)).toContain(
      "От эпизодов этого сезона отходят 2 ветки из других сезонов: они станут обычными эпизодами и появятся в списке эпизодов на сайте.",
    );
    // Season 2's own branches go with it; nothing elsewhere hangs off it.
    expect(String(second.props.message)).not.toContain("из других сезонов");
  });
});

describe("/admin/shows/[id] — the show form", () => {
  it("edits this show: bound to its id, filled with what is saved", async () => {
    const form = elements(await page()).find((el) => el.type === ShowForm)!;

    expect(form.props.mode).toBe("edit");
    expect(form.props.action).toEqual({ action: "updateShow", boundArgs: [SHOW_ID] });
    expect(form.props.defaultValues).toEqual({
      title: "Test Show",
      slug: "test-show",
      description: "A test description.",
      posterImageUrl: "/shows/test-poster.png",
      heroImageUrl: "",
      genre: "drama, thriller",
      status: "published",
      orientation: "vertical",
      justReleased: true,
      popularNow: false,
    });
    // The edit page offers no "cancel": there is nowhere to cancel to.
    expect(form.props.cancelHref).toBeUndefined();
  });
});

describe("/admin/shows/[id] — the home banner", () => {
  async function banner(show: object) {
    queue({ show });
    const tree = panel(await page(), ru.showEdit.featuredShowTitle);
    const form = elements(tree).find((el) => el.type === "form");
    return {
      text: said(elements(tree).find((el) => el.type === "p")!),
      action: form?.props.action,
      button: form ? said(form) : null,
    };
  }

  it("offers a published show the banner", async () => {
    expect(await banner(SHOW)).toEqual({
      text: ru.showEdit.heroPromoteDescription,
      action: { action: "setFeaturedShow", boundArgs: [SHOW_ID] },
      button: ru.showEdit.featureOnHome,
    });
  });

  it("lets the show on the banner be taken off", async () => {
    expect(await banner({ ...SHOW, featured: true })).toEqual({
      text: ru.showEdit.heroCurrentDescription,
      action: { action: "unsetFeaturedShow", boundArgs: [SHOW_ID] },
      button: ru.showEdit.removeFromHero,
    });
  });

  it("tells a draft to publish first, and offers no button", async () => {
    expect(await banner({ ...SHOW, status: "draft" })).toEqual({
      text: ru.showEdit.heroPublishFirstDescription,
      action: undefined,
      button: null,
    });
  });

  it("is honest about a flagged DRAFT: not shown now, back on the banner once published", async () => {
    expect(await banner({ ...SHOW, status: "draft", featured: true })).toEqual({
      text: ru.showEdit.heroDraftDescription,
      action: { action: "unsetFeaturedShow", boundArgs: [SHOW_ID] },
      button: ru.showEdit.removeFromHero,
    });
  });
});

describe("/admin/shows/[id] — the cast", () => {
  it("saves a role through a typed form that says «Сохранено»", async () => {
    const tree = panel(await page(), ru.showEdit.castTitle);
    const roleForms = elements(tree).filter((el) => el.type === TypedActionForm);

    expect(roleForms.map((f) => f.props.action)).toEqual([
      { action: "updateCastCharacter", boundArgs: [SHOW_ID, "a1"] },
      { action: "updateCastCharacter", boundArgs: [SHOW_ID, "a2"] },
    ]);
    for (const f of roleForms) expect(f.props.savedLabel).toBe(ru.formSubmit.saved);
    const inputs = roleForms.map((f) => elements(f).find((el) => el.type === Input)!);
    expect(inputs.map((i) => i.props.defaultValue)).toEqual(["Lead", ""]);
    expect(inputs[0].props["aria-label"]).toBe(ru.showEdit.characterAria("Test Actor One"));
  });

  it("moves members up and down — not past the ends — and names each button", async () => {
    const tree = panel(await page(), ru.showEdit.castTitle);
    const moves = elements(tree).filter(
      (el) => el.type === "form" && (el.props.action as { action?: string }).action === "moveCastMember",
    );
    const state = moves.map((f) => {
      const button = elements(f).find((el) => el.type === "button")!;
      return [
        (f.props.action as { boundArgs: unknown[] }).boundArgs,
        button.props["aria-label"],
        button.props.disabled,
      ];
    });

    expect(state).toEqual([
      [[SHOW_ID, "a1", "up"], ru.showEdit.moveUpAria("Test Actor One"), true],
      [[SHOW_ID, "a1", "down"], ru.showEdit.moveDownAria("Test Actor One"), false],
      [[SHOW_ID, "a2", "up"], ru.showEdit.moveUpAria("Test Actor Two"), false],
      [[SHOW_ID, "a2", "down"], ru.showEdit.moveDownAria("Test Actor Two"), true],
    ]);
  });

  it("removes a member behind a dialog that names them, and adds from the actors not yet in", async () => {
    const tree = panel(await page(), ru.showEdit.castTitle);

    const removals = elements(tree).filter((el) => el.type === ConfirmDeleteButton);
    expect(removals.map((r) => r.props.message)).toEqual([
      ru.showEdit.removeCastConfirm("Test Actor One"),
      ru.showEdit.removeCastConfirm("Test Actor Two"),
    ]);
    const add = elements(tree).find(
      (el) => el.type === "form" && (el.props.action as { action?: string }).action === "addActorToShow",
    )!;
    const options = elements(add).filter((el) => el.type === "option");
    expect(options.map((o) => [o.props.value, said(o)])).toEqual([
      ["", ru.showEdit.selectActorPlaceholder],
      ["a3", "Test Actor Three"],
    ]);
    expect(hrefs(tree)).toContain("/admin/actors/a1");
    expect(said(panel(await page(), ru.showEdit.castTitle).props.right as ReactNode)).toBe(
      ru.showEdit.castCount(2),
    );
  });

  it("says what is missing when the cast is empty and no actors exist", async () => {
    queue({ cast: [], available: [] });
    const tree = panel(await page(), ru.showEdit.castTitle);

    expect(elements(tree).find((el) => el.type === EmptyState)!.props.title).toBe(
      ru.showEdit.noCastYet,
    );
    expect(elements(tree).some((el) => el.type === "select")).toBe(false);
    const hint = elements(tree).find((el) => el.type === "p")!;
    expect(said(hint)).toContain(ru.showEdit.noActorsExistHint);
    expect(hrefs(hint)).toEqual(["/admin/actors"]);
  });

  it("says every actor is already in when none is left to add", async () => {
    queue({ available: [] });
    const tree = panel(await page(), ru.showEdit.castTitle);
    const hint = elements(tree)
      .filter((el) => el.type === "p")
      .map((el) => said(el))
      .find((text) => text.includes(ru.showEdit.allActorsAdded));
    expect(hint).toBeDefined();
  });
});

describe("/admin/shows/[id] — reminders", () => {
  it("gives the panel the show's title, the counts, and the ready numbered episodes, newest first", async () => {
    const tree = await page();
    const reminders = elements(tree).find((el) => el.type === RemindersPanel)!;

    expect(reminders.props).toMatchObject({
      action: sendShowReminders,
      showId: SHOW_ID,
      showTitle: "Test Show",
      isPublished: true,
      configured: true,
      pendingCount: 12,
      sentCount: 30,
    });
    // Derived from the one seasons+episodes read: no branch, nothing still
    // processing; season 2 before season 1.
    expect(reminders.props.episodes).toEqual([
      { id: "s2e1", label: ru.reminders.episodeOption(2, 1, "Episode s2e1") },
      { id: "s1e1", label: ru.reminders.episodeOption(1, 1, "Episode s1e1") },
    ]);
    expect(said(panel(tree, ru.reminders.title).props.right as ReactNode)).toBe(
      ru.reminders.pendingBadge(12),
    );
  });

  it("passes zeros when nobody ever left an address, and whether the mail service is connected", async () => {
    h.configured = false;
    queue({ reminders: [] });
    const reminders = elements(await page()).find((el) => el.type === RemindersPanel)!;

    expect(reminders.props).toMatchObject({ configured: false, pendingCount: 0, sentCount: 0 });
  });
});

describe("/admin/shows/[id] — deleting the show", () => {
  it("is the last block, and tells the truth about a soft delete", async () => {
    const all = elements(await page());
    const danger = all.find((el) => el.type === DangerPanel)!;

    expect(danger.props.description).toBe(ru.showEdit.deleteShowDescription);
    expect(ru.showEdit.deleteShowDescription).toContain("останутся в базе");
    const form = elements(danger).find((el) => el.type === "form")!;
    expect(form.props.action).toEqual({ action: "softDeleteShow", boundArgs: [SHOW_ID] });
    const confirm = elements(danger).find((el) => el.type === ConfirmDeleteButton)!;
    // Two numbered-episode seasons' worth: 3 + 1 episodes over 3 seasons.
    expect(confirm.props.message).toBe(
      ru.showsList.deleteConfirm({
        title: "Test Show",
        slug: "test-show",
        seasons: 3,
        episodes: 4,
        published: true,
        onBanner: false,
      }),
    );
    expect(confirm.props.title).toBe(ru.showsList.deleteTitle);
    expect(said(confirm)).toBe(ru.showEdit.deleteThisShow);
  });
});
