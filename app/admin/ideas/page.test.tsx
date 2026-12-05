import { isValidElement, type ReactElement, type ReactNode } from "react";
import Link from "next/link";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ru } from "@/lib/i18n/admin-dictionaries";
import { formatAdminAge, formatAdminDate, formatAdminDateTime } from "@/lib/admin-format";

// The /admin/ideas list (#297, reshaped in #512). The JSX tree is inspected,
// not rendered (the /about page test precedent): what matters is WHICH
// columns the query reads — never the 10,000-character story — the cap and
// the order the detail pages walk, that a row opens its idea and its delete
// names the row (never the address) and stays on the list, and that the
// search gets its rows without anything going into a URL. Fixtures are fake.
const h = vi.hoisted(() => ({
  calls: [] as string[],
  selects: [] as Array<{
    fields: Record<string, unknown>;
    from?: unknown;
    leftJoin?: unknown[];
    orderBy?: unknown[];
    limit?: number;
  }>,
  rows: [] as unknown[],
  total: 0,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/admin", () => ({
  requireAdmin: async () => {
    h.calls.push("requireAdmin");
    return { id: "admin-1" };
  },
}));
vi.mock("@/lib/i18n/admin-server", () => ({
  getAdminDict: async () => ({ locale: "ru", t: ru }),
}));
vi.mock("drizzle-orm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("drizzle-orm")>()),
  count: () => ({ count: "*" }),
  desc: (column: unknown) => ({ desc: column }),
  eq: (column: unknown, value: unknown) => ({ eq: [column, value] }),
}));
// The first select is the list, the second the total count.
vi.mock("@/db", () => ({
  db: {
    select: (fields: Record<string, unknown>) => {
      h.calls.push("select");
      const rec: (typeof h.selects)[number] = { fields };
      h.selects.push(rec);
      const isCount = h.selects.length === 2;
      const result = () => (isCount ? [{ total: h.total }] : h.rows);
      const chain = {
        from: (t: unknown) => ((rec.from = t), chain),
        leftJoin: (...args: unknown[]) => ((rec.leftJoin = args), chain),
        orderBy: (...o: unknown[]) => ((rec.orderBy = o), chain),
        limit: async (n: number) => ((rec.limit = n), result()),
        then: (resolve: (v: unknown) => unknown) =>
          Promise.resolve(result()).then(resolve),
      };
      return chain;
    },
  },
}));
// A bound server action is opaque; this stand-in keeps the bound arguments.
vi.mock("./actions", () => ({
  deleteIdeaSubmission: {
    bind: (...args: unknown[]) => ({ boundArgs: args }),
  },
}));

import { ideaSubmissions, shows } from "@/db/schema";
import { EmptyState } from "@/components/admin/ui";
import { FilterItem, RowFilter } from "@/components/admin/row-filter";
import { RecordDeleteForm } from "@/components/admin/record-delete-form";
import { functionProps } from "@/lib/test-support/server-tree";
import IdeasPage, { generateMetadata } from "./page";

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

function texts(node: ReactNode): string[] {
  if (typeof node === "string" || typeof node === "number") return [String(node)];
  if (Array.isArray(node)) return node.flatMap(texts);
  if (!isValidElement(node)) return [];
  return Object.values((node as AnyElement).props).flatMap((v) =>
    typeof v === "string" || Array.isArray(v) || isValidElement(v)
      ? texts(v as ReactNode)
      : [],
  );
}

const NOW = new Date("2026-09-30T12:00:00Z");
const ROW = {
  id: "3f0c2a4e-8b1d-4c6a-9e2f-5a7b8c9d0e1f",
  createdAt: new Date("2026-09-27T10:15:00Z"),
  kind: "continuation" as const,
  showTitle: "Test Show",
  workingTitle: "Test Working Title",
  logline: "A test logline about nothing in particular.",
  authorName: "Test Pen Name",
  email: "fan.test@example.invalid",
  firstSource: "ig",
  firstCampaign: "ideas-launch",
};

beforeEach(() => {
  h.calls = [];
  h.selects = [];
  h.rows = [];
  h.total = 0;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("/admin/ideas list", () => {
  it("never selects the story, joins the show, newest first with the id as tie-break, capped at 500", async () => {
    h.rows = [ROW];
    h.total = 1;

    await IdeasPage();

    const [list, total] = h.selects;
    expect(Object.keys(list.fields)).not.toContain("story");
    expect(Object.values(list.fields)).not.toContain(ideaSubmissions.story);
    expect(list.fields.logline).toBe(ideaSubmissions.logline);
    expect(list.fields.showTitle).toBe(shows.title);
    expect(list.from).toBe(ideaSubmissions);
    expect(list.leftJoin).toEqual([
      shows,
      { eq: [ideaSubmissions.showId, shows.id] },
    ]);
    // The order the detail page's previous / next walks.
    expect(list.orderBy).toEqual([
      { desc: ideaSubmissions.createdAt },
      { desc: ideaSubmissions.id },
    ]);
    expect(list.limit).toBe(500);
    expect(total.from).toBe(ideaSubmissions);
    expect(h.calls[0]).toBe("requireAdmin");
  });

  it("renders a row: pitch, author, address, a readable age and date, first touch", async () => {
    h.rows = [ROW];
    h.total = 1;

    const tree = await IdeasPage();
    const words = texts(tree);

    expect(words).toContain(ru.ideasList.countLine(1, 1));
    expect(words).toContain("Test Show");
    expect(words).toContain(ROW.workingTitle);
    expect(words).toContain(ROW.logline);
    expect(words).toContain(ROW.authorName);
    expect(words).toContain(ROW.email);
    expect(words).toContain("ig · ideas-launch");
    expect(words).toContain(formatAdminAge(ROW.createdAt, NOW, "ru"));
    // The exact UTC time is printed, not only a title tooltip: the row
    // link's ::after overlay covers the cell, so a hover never reaches it.
    expect(words).toContain(formatAdminDateTime(ROW.createdAt, "ru"));
    expect(words).not.toContain(formatAdminDate(ROW.createdAt, "ru"));
    // The machine value in dateTime.
    const time = elements(tree).find((el) => el.type === "time")!;
    expect(time.props.dateTime).toBe("2026-09-27T10:15:00.000Z");
    expect(time.props.title).toBe(formatAdminDateTime(ROW.createdAt, "ru"));
    // No raw ISO slice any more.
    expect(words).not.toContain("2026-09-27 10:15 UTC");
  });

  it("the whole row opens the idea by id; the delete names the row, never the address, and stays on the list", async () => {
    h.rows = [ROW];
    h.total = 1;

    const all = elements(await IdeasPage());

    const links = all.filter((el) => el.type === Link);
    expect(links.map((el) => el.props.href)).toEqual([`/admin/ideas/${ROW.id}`]);
    expect(String(links[0].props.className)).toContain("after:inset-0");
    const deletes = all.filter((el) => el.type === RecordDeleteForm);
    expect(deletes).toHaveLength(1);
    expect(deletes[0].props.action).toEqual({ boundArgs: [null, ROW.id, "list"] });
    expect(deletes[0].props.confirm).toBe(ru.ideasList.deleteConfirm(ROW.workingTitle));
    expect(deletes[0].props.context).toBe(ROW.workingTitle);
    expect(deletes[0].props.failed).toBe(ru.ideasList.deleteFailed);
    expect(String(deletes[0].props.className)).toContain("z-10");
  });

  it("an untitled idea is named by its id in the dialog", async () => {
    h.rows = [{ ...ROW, workingTitle: null }];
    h.total = 1;

    const all = elements(await IdeasPage());

    const del = all.find((el) => el.type === RecordDeleteForm)!;
    expect(del.props.context).toBe(`${ru.ideaDetail.untitled} · 3f0c2a4e`);
    expect(String(del.props.confirm)).not.toContain(ROW.email);
    expect(texts(all[0])).toContain(ru.ideaDetail.untitled);
  });

  it("the search gets every row's text, and no URL on the page carries a person's data", async () => {
    h.rows = [ROW, { ...ROW, id: "b0c2a4e3-8b1d-4c6a-9e2f-5a7b8c9d0e1f", kind: "new_series", showTitle: null }];
    h.total = 2;

    const all = elements(await IdeasPage());

    const filter = all.find((el) => el.type === RowFilter)!;
    const items = filter.props.items as Array<{ id: string; text: string }>;
    expect(items.map((i) => i.id)).toEqual(h.rows.map((r) => (r as typeof ROW).id));
    for (const part of [ROW.workingTitle, ROW.logline, ROW.authorName, ROW.email, "Test Show"]) {
      expect(items[0].text).toContain(part);
    }
    expect(items[1].text).toContain(ru.ideasList.newSeries);
    expect(filter.props.label).toBe(ru.ideasList.searchLabel);
    // Data only: Next refuses a function handed from a server page to a
    // client component, and this tree inspection would not show that.
    expect(functionProps(filter)).toEqual([]);
    expect(all.filter((el) => el.type === FilterItem).map((el) => el.props.id)).toEqual(
      items.map((i) => i.id),
    );
    const hrefs = all.map((el) => el.props.href).filter((v) => typeof v === "string");
    for (const href of hrefs as string[]) {
      expect(href).toMatch(/^\/admin\/ideas\/[0-9a-f-]{36}$/);
    }
  });

  it("says how many rows the cap hides", async () => {
    h.rows = [ROW];
    h.total = 1234;

    const words = texts(await IdeasPage());

    expect(words).toContain(ru.ideasList.countLine(1, 1234));
    expect(ru.ideasList.countLine(1, 1234)).toMatch(/1.*1234/);
  });

  it("a new series and a hard-deleted show read as such", async () => {
    h.rows = [
      { ...ROW, id: "a", kind: "new_series", showTitle: null },
      { ...ROW, id: "b", kind: "continuation", showTitle: null },
    ];
    h.total = 2;

    const words = texts(await IdeasPage());

    expect(words).toContain(ru.ideasList.newSeries);
    expect(words).toContain(ru.ideasList.showGone);
  });

  it("an empty table shows the empty state and no list", async () => {
    const all = elements(await IdeasPage());

    const empty = all.find((el) => el.type === EmptyState);
    expect(empty?.props.title).toBe(ru.ideasList.empty);
    expect(all.some((el) => el.type === RowFilter || el.type === "ul")).toBe(false);
  });

  it("names its browser tab", async () => {
    await expect(generateMetadata()).resolves.toEqual({ title: ru.pageTitle.ideas });
  });
});
