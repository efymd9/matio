import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ru } from "@/lib/i18n/admin-dictionaries";

// The shows list, /admin (#512). The JSX tree is inspected, not rendered
// (the /admin/careers precedent): what the two queries read, the status
// tabs and the `?status=` filter, what each row says about its show, and
// what the delete dialog tells the admin before a show disappears.
const h = vi.hoisted(() => ({
  selects: [] as Array<{
    fields?: Record<string, unknown>;
    from?: unknown;
    leftJoin?: unknown[];
    where?: unknown;
    orderBy?: unknown[];
    groupBy?: unknown[];
  }>,
  shows: [] as unknown[],
  counts: [] as unknown[],
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/i18n/admin-server", () => ({
  getAdminDict: async () => ({ locale: "ru", t: ru }),
}));
vi.mock("drizzle-orm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("drizzle-orm")>()),
  desc: (column: unknown) => ({ desc: column }),
  eq: (a: unknown, b: unknown) => ({ eq: [a, b] }),
  isNull: (column: unknown) => ({ isNull: column }),
}));
// Each render issues two selects: the shows, then the per-show counts.
vi.mock("@/db", () => ({
  db: {
    select: (fields?: Record<string, unknown>) => {
      const rec: (typeof h.selects)[number] = { fields };
      h.selects.push(rec);
      const result = () => (h.selects.indexOf(rec) % 2 === 0 ? h.shows : h.counts);
      const chain = {
        from: (t: unknown) => ((rec.from = t), chain),
        leftJoin: (...args: unknown[]) => ((rec.leftJoin = args), chain),
        where: (w: unknown) => ((rec.where = w), chain),
        orderBy: (...o: unknown[]) => ((rec.orderBy = o), chain),
        groupBy: (...g: unknown[]) => ((rec.groupBy = g), chain),
        then: (resolve: (v: unknown) => unknown) => Promise.resolve(result()).then(resolve),
      };
      return chain;
    },
  },
}));
// A bound server action is opaque; this stand-in keeps the bound arguments.
vi.mock("./actions", () => ({
  softDeleteShow: { bind: (...args: unknown[]) => ({ boundArgs: args }) },
}));

import { episodes, seasons, shows } from "@/db/schema";
import { ConfirmDeleteButton } from "@/components/admin/confirm-delete-button";
import { FilterItem, RowFilter } from "@/components/admin/row-filter";
import { AdminPageHeader, Badge, EmptyState } from "@/components/admin/ui";
import { formatAdminDate } from "@/lib/admin-format";
import { functionProps } from "@/lib/test-support/server-tree";
import AdminShowsPage, { generateMetadata } from "./page";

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

function texts(node: ReactNode): string[] {
  if (typeof node === "string" || typeof node === "number") return [String(node)];
  if (Array.isArray(node)) return node.flatMap(texts);
  if (!isValidElement(node)) return [];
  return Object.values((node as AnyElement).props).flatMap((v) =>
    typeof v === "string" || Array.isArray(v) || isValidElement(v) ? texts(v as ReactNode) : [],
  );
}

const UPDATED = new Date("2026-11-12T09:30:00Z");
const show = (over: Record<string, unknown>) => ({
  id: "show-a",
  slug: "test-show",
  title: "Test Show",
  posterImageUrl: null,
  status: "published",
  featured: false,
  justReleased: false,
  popularNow: false,
  updatedAt: UPDATED,
  ...over,
});
const LIVE = show({ id: "show-a", featured: true, popularNow: true });
const DRAFT = show({
  id: "show-b",
  slug: "second-fixture",
  title: "Second Fixture",
  status: "draft",
  // A draft that still carries the flag is NOT on the banner.
  featured: true,
  posterImageUrl: "/shows/second.png",
});

const page = (status?: string | string[]) =>
  AdminShowsPage({
    searchParams: Promise.resolve(status === undefined ? {} : { status }),
  });
const rowIds = (tree: ReactNode) =>
  elements(tree)
    .filter((el) => el.type === FilterItem)
    .map((el) => el.props.id);

beforeEach(() => {
  h.selects = [];
  h.shows = [LIVE, DRAFT];
  h.counts = [{ showId: "show-a", seasons: 2, episodes: 16, ready: 15 }];
});

describe("/admin — the shows list", () => {
  it("is titled «Сериалы» in the tab", async () => {
    expect(await generateMetadata()).toEqual({ title: ru.pageTitle.shows });
  });

  it("reads the shows that are not deleted, newest edit first, and the counts in ONE grouped query", async () => {
    await page();

    expect(h.selects).toHaveLength(2);
    const [list, counts] = h.selects;
    expect(list.from).toBe(shows);
    expect(list.where).toEqual({ isNull: shows.deletedAt });
    expect(list.orderBy).toEqual([{ desc: shows.updatedAt }]);
    // Seasons ⟕ episodes, grouped per show: seasons, episodes and ready.
    expect(counts.from).toBe(seasons);
    expect(counts.leftJoin).toEqual([episodes, { eq: [episodes.seasonId, seasons.id] }]);
    expect(counts.groupBy).toEqual([seasons.showId]);
    expect(Object.keys(counts.fields!).sort()).toEqual(["episodes", "ready", "seasons", "showId"]);
  });

  it("has a header with the totals and ONE primary action: a new show", async () => {
    const tree = await page();
    const header = elements(tree).find((el) => el.type === AdminPageHeader)!;

    expect(header.props.title).toBe(ru.showsList.title);
    expect(header.props.subtitle).toBe(ru.showsList.totalAndPublished(2, 1));
    const [action] = elements(header.props.actions as ReactNode);
    expect(action.props.href).toBe("/admin/shows/new");
    expect(texts(action)).toContain(ru.showsList.newShow);
    expect(action.props.className).toContain("bg-gold-cta");
  });

  it("says, per show: seasons, episodes and how many are ready, and when it was last updated", async () => {
    const tree = await page();
    const words = texts(tree);

    expect(words).toContain("Test Show");
    expect(words).toContain(ru.showsList.seasonCount(2));
    expect(words).toContain(ru.showsList.episodeSummary(16, 15));
    expect(ru.showsList.episodeSummary(16, 15)).toBe("16 эпизодов · 15 готово");
    // A show with no seasons at all is not in the counts query's result.
    expect(words).toContain(ru.showsList.seasonCount(0));
    expect(words).toContain(ru.showsList.episodeSummary(0, 0));
    // A date in the admin's language — not an ISO slice.
    const date = formatAdminDate(UPDATED, "ru");
    expect(words).toContain(ru.showsList.updatedDate(date));
    expect(words.join(" ")).not.toContain("2026-11-12");
    expect(words).toContain("test-show");
  });

  it("makes each row one link to its show, in list order", async () => {
    const tree = await page();
    expect(rowIds(tree)).toEqual(["show-a", "show-b"]);

    const links = elements(tree).filter(
      (el) => typeof el.props.href === "string" && el.props.href.startsWith("/admin/shows/show-"),
    );
    expect(links.map((el) => el.props.href)).toEqual([
      "/admin/shows/show-a",
      "/admin/shows/show-b",
    ]);
    // The link is stretched over the whole row.
    for (const link of links) expect(link.props.className).toContain("after:inset-0");
  });

  it("marks status, and «на главном баннере» only for a PUBLISHED flagged show", async () => {
    const tree = await page();
    const rows = elements(tree).filter((el) => el.type === FilterItem);
    const badges = (row: AnyElement) =>
      elements(row)
        .filter((el) => el.type === Badge)
        .map((el) => [el.props.tone, said(el)]);

    expect(badges(rows[0])).toEqual([
      ["green", ru.showsList.statusPublished],
      ["gold", ru.showsList.featured],
      ["neutral", ru.showsList.popular],
    ]);
    // The draft carries featured=true in the database, and no banner badge.
    expect(badges(rows[1])).toEqual([["neutral", ru.showsList.statusDraft]]);
  });

  it("hands the search box each visible row's title and page address", async () => {
    const tree = await page();
    const filter = elements(tree).find((el) => el.type === RowFilter)!;
    expect(filter.props.items).toEqual([
      { id: "show-a", text: "Test Show test-show" },
      { id: "show-b", text: "Second Fixture second-fixture" },
    ]);
    expect(filter.props.label).toBe(ru.showsList.searchLabel);
    expect(filter.props.placeholder).toBe(ru.showsList.searchPlaceholder);
    expect(filter.props.emptyLabel).toBe(ru.showsList.searchEmpty);
    // A server page hands the client search box data only (Next refuses a
    // function prop at render — the tree itself would not show it).
    expect(functionProps(filter)).toEqual([]);
  });
});

describe("/admin — the status tabs", () => {
  const tabs = (tree: ReactNode) =>
    elements(tree)
      .filter((el) => el.props["aria-current"] !== undefined || /^\/admin(\?status=|$)/.test(String(el.props.href)))
      .filter((el) => typeof el.props.href === "string")
      .map((el) => [
        el.props.href,
        el.props["aria-current"],
        // "Все" + the count chip.
        elements(el.props.children as ReactNode).length
          ? `${(el.props.children as ReactNode[])[0]} ${said((el.props.children as ReactNode[])[1])}`
          : said(el),
      ]);

  it("offers All / Published / Drafts with their counts; All is current by default", async () => {
    expect(tabs(await page())).toEqual([
      ["/admin", "page", `${ru.showsList.filterAll} 2`],
      ["/admin?status=published", undefined, `${ru.showsList.filterPublished} 1`],
      ["/admin?status=draft", undefined, `${ru.showsList.filterDraft} 1`],
    ]);
  });

  it("?status=draft shows the drafts only — the counts stay those of the whole list", async () => {
    const tree = await page("draft");
    expect(rowIds(tree)).toEqual(["show-b"]);
    expect(tabs(tree).map((t) => t[1])).toEqual([undefined, undefined, "page"]);
    expect(tabs(tree).map((t) => t[2])).toEqual([
      `${ru.showsList.filterAll} 2`,
      `${ru.showsList.filterPublished} 1`,
      `${ru.showsList.filterDraft} 1`,
    ]);
  });

  it("?status=published shows the published only", async () => {
    expect(rowIds(await page("published"))).toEqual(["show-a"]);
  });

  it("an unknown or repeated ?status= is 'all', never an empty list", async () => {
    expect(rowIds(await page("archived"))).toEqual(["show-a", "show-b"]);
    expect(rowIds(await page(["draft", "published"]))).toEqual(["show-a", "show-b"]);
  });

  it("says so when a tab is empty and offers the way back to all", async () => {
    h.shows = [LIVE];
    const tree = await page("draft");
    const empty = elements(tree).find((el) => el.type === EmptyState)!;

    expect(empty.props.title).toBe(ru.showsList.noDrafts);
    const [back] = elements(empty.props.action as ReactNode);
    expect(back.props.href).toBe("/admin");
    expect(texts(back)).toContain(ru.showsList.showAll);
    expect(rowIds(tree)).toEqual([]);

    h.shows = [DRAFT];
    const published = elements(await page("published")).find((el) => el.type === EmptyState)!;
    expect(published.props.title).toBe(ru.showsList.noPublished);
  });
});

describe("/admin — deleting a show", () => {
  const dialog = (tree: ReactNode, index: number) =>
    elements(tree).filter((el) => el.type === ConfirmDeleteButton)[index];

  it("is bound to that show and names it, with what stays behind", async () => {
    const tree = await page();
    const forms = elements(tree).filter((el) => el.type === "form");
    expect(forms.map((f) => f.props.action)).toEqual([
      { boundArgs: [null, "show-a"] },
      { boundArgs: [null, "show-b"] },
    ]);

    const live = dialog(tree, 0);
    expect(live.props.title).toBe(ru.showsList.deleteTitle);
    expect(live.props.confirmLabel).toBe(ru.showsList.deleteConfirmLabel);
    expect(live.props.message).toBe(
      ru.showsList.deleteConfirm({
        title: "Test Show",
        slug: "test-show",
        seasons: 2,
        episodes: 16,
        published: true,
        onBanner: true,
      }),
    );
  });

  it("tells the truth about a soft delete: hidden, kept in the database, address stays taken", async () => {
    const message = String(dialog(await page(), 0).props.message);

    expect(message).toContain("«Test Show»");
    expect(message).toContain("исчезнет из каталога и из админ-панели");
    expect(message).toContain("Он сейчас опубликован");
    expect(message).toContain(
      "Главный баннер автоматически займёт другой опубликованный сериал",
    );
    expect(message).not.toContain("освободится");
    expect(message).toContain("2 сезона и 16 эпизодов останутся в базе");
    expect(message).toContain("только через базу данных");
    expect(message).toContain("/shows/test-show останется занят");
    // It used to say the seasons and episodes are deleted, "irreversibly".
    expect(message).not.toContain("необратимо");
    expect(message).not.toContain("удаляются");
  });

  it("does not mention publication, the banner or contents for an empty draft", async () => {
    const message = String(dialog(await page(), 1).props.message);

    expect(message).toContain("«Second Fixture»");
    expect(message).not.toContain("опубликован");
    expect(message).not.toContain("баннер");
    expect(message).not.toContain("останутся в базе");
    expect(message.split("\n\n")).toHaveLength(2);
  });
});

describe("/admin — no shows at all", () => {
  it("says what is missing and offers to create the first one; no tabs, no search", async () => {
    h.shows = [];
    h.counts = [];
    const tree = await page();
    const all = elements(tree);
    const empty = all.find((el) => el.type === EmptyState)!;

    expect(empty.props.title).toBe(ru.showsList.noShowsYet);
    expect(empty.props.hint).toBe(ru.showsList.noShowsHint);
    const [create] = elements(empty.props.action as ReactNode);
    expect(create.props.href).toBe("/admin/shows/new");
    expect(texts(create)).toContain(ru.showsList.createFirstShow);
    expect(all.some((el) => el.type === RowFilter || el.type === "nav")).toBe(false);
  });
});

describe("the list's copy in English", () => {
  it("mirrors the delete message", async () => {
    const { en } = await import("@/lib/i18n/admin-dictionaries");
    const message = en.showsList.deleteConfirm({
      title: "Test Show",
      slug: "test-show",
      seasons: 1,
      episodes: 1,
      published: true,
      onBanner: false,
    });
    expect(message).toContain('"Test Show" will disappear from the catalog');
    expect(message).toContain("1 season and 1 episode stay in the database");
    expect(message).toContain("/shows/test-show stays taken");
    expect(message).not.toContain("banner");
    expect(en.showsList.episodeSummary(0, 0)).toBe("no episodes");
    expect(en.showsList.episodeSummary(2, 1)).toBe("2 episodes · 1 ready");
    expect(en.rowFilter.count(1, 3)).toBe("1 of 3 match");
  });
});
