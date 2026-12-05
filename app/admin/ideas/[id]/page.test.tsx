import { isValidElement, type ReactElement, type ReactNode } from "react";
import Link from "next/link";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ru } from "@/lib/i18n/admin-dictionaries";
import { formatAdminDateTime } from "@/lib/admin-format";

// One story idea in the admin (#297, #512). A fan's text is untrusted input
// shown to the studio: it must reach the page as a plain React text child —
// never through dangerouslySetInnerHTML, never wrapped in a link. The only
// links are ours: the series' admin page and previous / next, both by id.
// The JSX tree is inspected, not rendered (DangerPanel is an async server
// component). Fixtures are fake.
const h = vi.hoisted(() => ({
  calls: [] as string[],
  selects: [] as Array<{
    fields: Record<string, unknown>;
    self?: unknown;
    leftJoin?: unknown[];
    where?: unknown;
    orderBy?: unknown[];
  }>,
  row: null as unknown,
  newer: null as null | { id: string },
  older: null as null | { id: string },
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
vi.mock("next/navigation", () => ({
  notFound: () => {
    h.calls.push("notFound");
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("drizzle-orm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("drizzle-orm")>()),
  eq: (column: unknown, value: unknown) => ({ eq: [column, value] }),
  gt: (column: unknown, value: unknown) => ({ gt: [column, value] }),
  lt: (column: unknown, value: unknown) => ({ lt: [column, value] }),
  and: (...parts: unknown[]) => ({ and: parts }),
  or: (...parts: unknown[]) => ({ or: parts }),
  asc: (column: unknown) => ({ asc: column }),
  desc: (column: unknown) => ({ desc: column }),
}));
// select #1 is the idea; #2 the subquery reading its created_at (never
// awaited); then one select per neighbour, told apart by their order.
vi.mock("@/db", () => ({
  db: {
    select: (fields: Record<string, unknown>) => {
      h.calls.push("select");
      const rec: (typeof h.selects)[number] = { fields };
      h.selects.push(rec);
      const chain = {
        from: () => chain,
        leftJoin: (...args: unknown[]) => ((rec.leftJoin = args), chain),
        where: (w: unknown) => ((rec.where = w), chain),
        orderBy: (...o: unknown[]) => ((rec.orderBy = o), chain),
        limit: async () => {
          if (!rec.orderBy) return h.row ? [h.row] : [];
          const side = "asc" in (rec.orderBy[0] as object) ? h.newer : h.older;
          return side ? [side] : [];
        },
      };
      rec.self = chain;
      return chain;
    },
  },
}));
vi.mock("../actions", () => ({
  deleteIdeaSubmission: {
    bind: (...args: unknown[]) => ({ boundArgs: args }),
  },
}));

import { ideaSubmissions, shows } from "@/db/schema";
import { RecordDeleteForm } from "@/components/admin/record-delete-form";
import { RecordPager } from "@/components/admin/record-pager";
import IdeaDetailPage, { generateMetadata } from "./page";

type AnyElement = ReactElement<Record<string, unknown>>;

// Every element with the chain of elements above it.
function walk(
  node: ReactNode,
  ancestors: AnyElement[] = [],
  out: Array<{ el: AnyElement; ancestors: AnyElement[] }> = [],
) {
  if (Array.isArray(node)) {
    for (const n of node) walk(n, ancestors, out);
    return out;
  }
  if (!isValidElement(node)) return out;
  const el = node as AnyElement;
  out.push({ el, ancestors });
  for (const v of Object.values(el.props)) {
    if (Array.isArray(v) || isValidElement(v)) {
      walk(v as ReactNode, [...ancestors, el], out);
    }
  }
  return out;
}

const ID = "3f0c2a4e-8b1d-4c6a-9e2f-5a7b8c9d0e1f";
const SHOW_ID = "9a8b7c6d-1111-4222-8333-444455556666";
const NEWER = "aaaaaaaa-1111-4222-8333-444455556666";
const OLDER = "bbbbbbbb-1111-4222-8333-444455556666";
const STORY =
  'Scene one.\n<script>alert("x")</script>\nRead more at https://x.example.invalid\n<b>bold</b>';
const ROW = {
  id: ID,
  createdAt: new Date("2026-09-27T10:15:00Z"),
  kind: "continuation" as const,
  showId: SHOW_ID,
  showTitle: "Test Show",
  showDeletedAt: null as Date | null,
  workingTitle: "Test Working Title",
  logline: "A test logline about nothing in particular.",
  story: STORY,
  authorName: "Test Pen Name",
  email: "fan.test@example.invalid",
  locale: "es",
  marketingOptIn: false,
  termsVersion: "ideas-2026-09-draft1",
  firstSource: "ig",
  firstMedium: "paid",
  firstCampaign: "ideas-launch",
  lastSource: null,
  lastMedium: null,
  lastCampaign: null,
};

function page(id: string) {
  return IdeaDetailPage({ params: Promise.resolve({ id }) });
}

beforeEach(() => {
  h.calls = [];
  h.selects = [];
  h.row = null;
  h.newer = null;
  h.older = null;
});

describe("/admin/ideas/[id]", () => {
  it("a malformed id is a 404 before any query (no 22P02 → 500)", async () => {
    await expect(page("not-a-uuid")).rejects.toThrow("NEXT_NOT_FOUND");
    await expect(page(`${ID}' or 1=1`)).rejects.toThrow("NEXT_NOT_FOUND");

    expect(h.calls).not.toContain("select");
  });

  it("an unknown id is a 404, before any neighbour is looked up", async () => {
    await expect(page(ID)).rejects.toThrow("NEXT_NOT_FOUND");

    expect(h.calls).toEqual(["requireAdmin", "select", "notFound"]);
    expect(h.selects[0].where).toEqual({ eq: [ideaSubmissions.id, ID] });
  });

  it("renders the story as a plain text child — no HTML injection, no auto-link", async () => {
    h.row = ROW;

    const nodes = walk(await page(ID));

    expect(nodes.filter(({ el }) => "dangerouslySetInnerHTML" in el.props)).toEqual(
      [],
    );
    expect(nodes.some(({ el }) => el.type === "a")).toBe(false);
    for (const text of [STORY, ROW.email, ROW.logline, ROW.authorName]) {
      const holder = nodes.find(({ el }) => el.props.children === text);
      expect(holder, text).toBeDefined();
      expect(typeof holder!.el.props.children).toBe("string");
      expect(
        [holder!.el, ...holder!.ancestors].some(
          (a) => a.type === "a" || a.type === Link,
        ),
      ).toBe(false);
    }
    const story = nodes.find(({ el }) => el.props.children === STORY)!;
    expect(story.el.type).toBe("p");
    expect(String(story.el.props.className)).toContain("whitespace-pre-wrap");
  });

  it("the only link in the body is the live series' admin page", async () => {
    h.row = ROW;

    const nodes = walk(await page(ID));

    const links = nodes.filter(({ el }) => el.type === Link).map(({ el }) => el.props);
    expect(links.map((l) => [l.href, l.children])).toEqual([
      [`/admin/shows/${SHOW_ID}`, "Test Show"],
    ]);
  });

  it("a deleted show is named, not linked; a hard-deleted one reads as such", async () => {
    h.row = { ...ROW, showDeletedAt: new Date("2026-10-01T00:00:00Z") };
    let nodes = walk(await page(ID));
    expect(nodes.some(({ el }) => el.type === Link)).toBe(false);
    expect(nodes.some(({ el }) => el.props.children === "Test Show")).toBe(true);

    h.row = { ...ROW, showId: null, showTitle: null };
    nodes = walk(await page(ID));
    expect(nodes.some(({ el }) => el.type === Link)).toBe(false);
    expect(nodes.some(({ el }) => el.props.children === ru.ideasList.showGone)).toBe(true);
  });

  it("previous / next: the neighbours in the list order, compared with the row's own created_at in the database", async () => {
    h.row = ROW;
    h.newer = { id: NEWER };
    h.older = { id: OLDER };

    const nodes = walk(await page(ID));

    // The subquery that reads the row's timestamp inside Postgres.
    const sub = h.selects[1];
    expect(sub.fields).toEqual({ createdAt: ideaSubmissions.createdAt });
    expect(sub.where).toEqual({ eq: [ideaSubmissions.id, ID] });
    const [newerQ, olderQ] = h.selects.slice(2);
    expect(newerQ.where).toEqual({
      or: [
        { gt: [ideaSubmissions.createdAt, sub.self] },
        {
          and: [
            { eq: [ideaSubmissions.createdAt, sub.self] },
            { gt: [ideaSubmissions.id, ID] },
          ],
        },
      ],
    });
    expect(newerQ.orderBy).toEqual([
      { asc: ideaSubmissions.createdAt },
      { asc: ideaSubmissions.id },
    ]);
    expect(olderQ.orderBy).toEqual([
      { desc: ideaSubmissions.createdAt },
      { desc: ideaSubmissions.id },
    ]);
    const pager = nodes.find(({ el }) => el.type === RecordPager)!.el.props;
    expect(pager.newerHref).toBe(`/admin/ideas/${NEWER}`);
    expect(pager.olderHref).toBe(`/admin/ideas/${OLDER}`);
    expect(pager.label).toBe(ru.ideaDetail.pagerLabel);
  });

  it("at the end of the list there is nothing older", async () => {
    h.row = ROW;
    h.newer = { id: NEWER };

    const nodes = walk(await page(ID));

    const pager = nodes.find(({ el }) => el.type === RecordPager)!.el.props;
    expect(pager.newerHref).toBe(`/admin/ideas/${NEWER}`);
    expect(pager.olderHref).toBeNull();
  });

  it("says when it arrived, in the admin's locale and in UTC", async () => {
    h.row = ROW;

    const nodes = walk(await page(ID));

    const time = nodes.find(({ el }) => el.type === "time")!.el;
    expect(time.props.dateTime).toBe("2026-09-27T10:15:00.000Z");
    expect(time.props.children).toBe(
      ru.ideaDetail.received(formatAdminDateTime(ROW.createdAt, "ru")),
    );
  });

  it("the delete names the idea, never the address, and leaves for the list (its own row is gone)", async () => {
    h.row = ROW;

    const nodes = walk(await page(ID));
    const forms = nodes.filter(({ el }) => el.type === RecordDeleteForm);

    expect(forms.map(({ el }) => el.props.action)).toEqual([
      { boundArgs: [null, ID, "detail"] },
    ]);
    expect(forms[0].el.props.confirm).toBe(
      ru.ideaDetail.deleteConfirm(ROW.workingTitle),
    );
    expect(String(forms[0].el.props.confirm)).not.toContain(ROW.email);
    expect(forms[0].el.props.failed).toBe(ru.ideaDetail.deleteFailed);
    expect(h.calls.indexOf("requireAdmin")).toBeLessThan(
      h.calls.indexOf("select"),
    );
  });

  it("names its browser tab without a query", async () => {
    await expect(generateMetadata()).resolves.toEqual({ title: ru.pageTitle.idea });
    expect(h.calls).toEqual([]);
  });

  it("every field is a labelled row: the label in a <dt>, the value in its <dd>", async () => {
    h.row = ROW;

    const rows = walk(await page(ID)).filter(
      ({ el }) => typeof el.type === "function" && el.type.name === "Row",
    );
    const rendered = rows.map(({ el }) =>
      (el.type as (p: Record<string, unknown>) => AnyElement)(el.props),
    );

    expect(rendered.map((r) => (walk(r)[1].el.props.children as string))).toEqual([
      ru.ideaDetail.seriesLabel,
      ru.ideaDetail.workingTitleLabel,
      ru.ideaDetail.loglineLabel,
      ru.ideaDetail.nameLabel,
      ru.ideaDetail.emailLabel,
      ru.ideaDetail.localeLabel,
      ru.ideaDetail.marketingLabel,
      ru.ideaDetail.termsLabel,
      ru.ideaDetail.idLabel,
      ru.ideaDetail.firstTouch,
      ru.ideaDetail.lastTouch,
    ]);
    for (const r of rendered) {
      const [dt, dd] = walk(r).slice(1).map(({ el }) => el);
      expect([dt.type, dd.type]).toEqual(["dt", "dd"]);
    }
    expect(rendered[4] && walk(rendered[4]).some(({ el }) => el.props.children === ROW.email)).toBe(true);
  });

  it("joins the show by the idea's show_id", async () => {
    h.row = ROW;
    await page(ID);
    expect(h.selects[0].leftJoin).toEqual([
      shows,
      { eq: [ideaSubmissions.showId, shows.id] },
    ]);
  });
});
