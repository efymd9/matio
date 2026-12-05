import { isValidElement, type ReactElement, type ReactNode } from "react";
import Link from "next/link";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ru } from "@/lib/i18n/admin-dictionaries";
import { formatAdminAge, formatAdminDate, formatAdminDateTime } from "@/lib/admin-format";

// The /admin/careers list (#376, reshaped in #512). The JSX tree is
// inspected, not rendered (the /admin/ideas precedent): which columns the
// query reads — never the message or the links — the cap and the order the
// detail pages walk, the `?position=` filter (and only a real role filters)
// with a count on every tab, that a row opens its application by id (keeping
// the role filter, never an address), and that the row delete names the
// candidate and stays on the list. Fixtures are fake.
const h = vi.hoisted(() => ({
  calls: [] as string[],
  selects: [] as Array<{
    fields: Record<string, unknown>;
    from?: unknown;
    where?: unknown;
    orderBy?: unknown[];
    groupBy?: unknown;
    limit?: number;
  }>,
  rows: [] as unknown[],
  perRole: [] as Array<{ position: string; n: number }>,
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
// The first select is the list, the second the per-role counts.
vi.mock("@/db", () => ({
  db: {
    select: (fields: Record<string, unknown>) => {
      h.calls.push("select");
      const rec: (typeof h.selects)[number] = { fields };
      h.selects.push(rec);
      const isCounts = h.selects.length === 2;
      const result = () => (isCounts ? h.perRole : h.rows);
      const chain = {
        from: (t: unknown) => ((rec.from = t), chain),
        where: (w: unknown) => ((rec.where = w), chain),
        orderBy: (...o: unknown[]) => ((rec.orderBy = o), chain),
        groupBy: (g: unknown) => ((rec.groupBy = g), chain),
        limit: async (n: number) => ((rec.limit = n), result()),
        then: (resolve: (v: unknown) => unknown) => Promise.resolve(result()).then(resolve),
      };
      return chain;
    },
  },
}));
// A bound server action is opaque; this stand-in keeps the bound arguments.
vi.mock("./actions", () => ({
  deleteJobApplication: {
    bind: (...args: unknown[]) => ({ boundArgs: args }),
  },
}));

import { jobApplications } from "@/db/schema";
import { EmptyState } from "@/components/admin/ui";
import { RecordDeleteForm } from "@/components/admin/record-delete-form";
import { RowFilter } from "@/components/admin/row-filter";
import { functionProps } from "@/lib/test-support/server-tree";
import CareersApplicationsPage, { generateMetadata } from "./page";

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
    typeof v === "string" || Array.isArray(v) || isValidElement(v) ? texts(v as ReactNode) : [],
  );
}

const NOW = new Date("2026-10-20T12:00:00Z");
const ROW = {
  id: "3f0c2a4e-8b1d-4c6a-9e2f-5a7b8c9d0e1f",
  createdAt: new Date("2026-10-15T10:15:00Z"),
  fullName: "Test Candidate",
  position: "sales-distribution" as const,
  location: "Test City",
  email: "candidate.test@example.invalid",
};

const page = (position?: string | string[]) =>
  CareersApplicationsPage({
    searchParams: Promise.resolve(position === undefined ? {} : { position }),
  });

const tabs = (tree: ReactNode) =>
  elements(tree).filter(
    (el) =>
      el.type === Link &&
      typeof el.props.href === "string" &&
      /^\/admin\/careers(\?|$)/.test(String(el.props.href)),
  );

beforeEach(() => {
  h.calls = [];
  h.selects = [];
  h.rows = [];
  h.perRole = [];
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("/admin/careers list", () => {
  it("checks the admin first; never selects the message or the links; newest first with the id as tie-break, capped at 500", async () => {
    h.rows = [ROW];
    h.perRole = [{ position: "sales-distribution", n: 1 }];

    await page();

    expect(h.calls[0]).toBe("requireAdmin");
    const [list, counts] = h.selects;
    expect(Object.keys(list.fields).sort()).toEqual(
      ["createdAt", "email", "fullName", "id", "location", "position"].sort(),
    );
    for (const hidden of [
      jobApplications.message,
      jobApplications.linkedinUrl,
      jobApplications.portfolioUrl,
      jobApplications.socialLinks,
    ]) {
      expect(Object.values(list.fields)).not.toContain(hidden);
    }
    expect(list.from).toBe(jobApplications);
    expect(list.where).toBeUndefined();
    expect(list.orderBy).toEqual([
      { desc: jobApplications.createdAt },
      { desc: jobApplications.id },
    ]);
    expect(list.limit).toBe(500);
    // The counts: one query, grouped by role, never filtered.
    expect(counts.from).toBe(jobApplications);
    expect(counts.groupBy).toBe(jobApplications.position);
    expect(counts.where).toBeUndefined();
  });

  it("renders the row's name, city, role, address and a readable age; the whole row opens it; the delete names the candidate and stays", async () => {
    h.rows = [ROW];
    h.perRole = [{ position: "sales-distribution", n: 1 }];

    const tree = await page();
    const all = elements(tree);
    const words = texts(tree);

    expect(words).toContain(ru.careersList.countLine(1, 1));
    expect(words).toContain(formatAdminAge(ROW.createdAt, NOW, "ru"));
    // The exact UTC time is printed, not only a title tooltip: the row
    // link's ::after overlay covers the cell, so a hover never reaches it.
    expect(words).toContain(formatAdminDateTime(ROW.createdAt, "ru"));
    expect(words).not.toContain(formatAdminDate(ROW.createdAt, "ru"));
    expect(words).not.toContain("2026-10-15 10:15 UTC");
    const time = all.find((el) => el.type === "time")!;
    expect(time.props.dateTime).toBe("2026-10-15T10:15:00.000Z");
    expect(time.props.title).toBe(formatAdminDateTime(ROW.createdAt, "ru"));
    for (const w of ["Test Candidate", "Sales & Distribution", "Test City", ROW.email]) {
      expect(words).toContain(w);
    }
    const open = all.find((el) => el.props.href === `/admin/careers/${ROW.id}`)!;
    expect(open.type).toBe(Link);
    expect(String(open.props.className)).toContain("after:inset-0");
    const deletes = all.filter((el) => el.type === RecordDeleteForm);
    expect(deletes.map((d) => d.props.action)).toEqual([
      { boundArgs: [null, ROW.id, "list", null] },
    ]);
    expect(deletes[0].props.confirm).toBe(
      ru.careerDetail.deleteConfirm("Test Candidate", "Sales & Distribution"),
    );
    expect(String(deletes[0].props.confirm)).not.toContain(ROW.email);
    expect(deletes[0].props.context).toBe("Test Candidate");
    expect(String(deletes[0].props.className)).toContain("z-10");
  });

  it("?position=<role> filters the list, keeps the counts whole, marks that tab current and carries the role to the detail page", async () => {
    h.rows = [{ ...ROW, position: "ai-creator" }];
    h.perRole = [
      { position: "ai-creator", n: 3 },
      { position: "sales-distribution", n: 2 },
    ];

    const tree = await page("ai-creator");

    const [list, counts] = h.selects;
    expect(list.where).toEqual({ eq: [jobApplications.position, "ai-creator"] });
    expect(counts.where).toBeUndefined();
    const current = elements(tree).filter((el) => el.props["aria-current"] === "page");
    expect(current.map((el) => el.props.href)).toEqual(["/admin/careers?position=ai-creator"]);
    expect(texts(tree)).toContain(ru.careersList.countLine(1, 3));
    expect(
      elements(tree).some(
        (el) => el.props.href === `/admin/careers/${ROW.id}?position=ai-creator`,
      ),
    ).toBe(true);
    expect(elements(tree).find((el) => el.type === RecordDeleteForm)!.props.action).toEqual({
      boundArgs: [null, ROW.id, "list", "ai-creator"],
    });
  });

  it("offers All · AI Creator · Sales & Distribution with a count each; an unknown or repeated ?position= is All", async () => {
    h.perRole = [{ position: "ai-creator", n: 3 }];
    for (const junk of ["screenwriter", ["ai-creator", "sales-distribution"]]) {
      h.selects = [];
      const tree = await page(junk);
      expect(h.selects[0].where).toBeUndefined();
      const links = tabs(tree);
      expect(links.map((el) => el.props.href)).toEqual([
        "/admin/careers",
        "/admin/careers?position=ai-creator",
        "/admin/careers?position=sales-distribution",
      ]);
      // The visible words only (className and href are props too).
      const words = (el: AnyElement) =>
        elements(el.props.children as ReactNode).flatMap((c) =>
          typeof c.props.children === "string" ? [c.props.children] : [],
        );
      expect(links.map(words)).toEqual([
        [ru.careersList.filterAll, "3"],
        ["AI Creator", "3"],
        ["Sales & Distribution", "0"],
      ]);
      expect(links[0].props["aria-current"]).toBe("page");
    }
  });

  it("the search gets every row's text; no URL on the page carries a person's data", async () => {
    h.rows = [ROW];
    h.perRole = [{ position: "sales-distribution", n: 1 }];

    const all = elements(await page());

    const filter = all.find((el) => el.type === RowFilter)!;
    expect(filter.props.label).toBe(ru.careersList.searchLabel);
    expect(functionProps(filter)).toEqual([]);
    const items = filter.props.items as Array<{ id: string; text: string }>;
    expect(items).toHaveLength(1);
    for (const part of ["Test Candidate", "Test City", ROW.email, "Sales & Distribution"]) {
      expect(items[0].text).toContain(part);
    }
    const hrefs = all.map((el) => el.props.href).filter((v): v is string => typeof v === "string");
    for (const href of hrefs) {
      expect(href).not.toMatch(/@|example|Test/);
    }
  });

  it("an empty table shows the empty state and no list; a filtered one says so", async () => {
    let all = elements(await page());
    expect(all.find((el) => el.type === EmptyState)?.props.title).toBe(ru.careersList.empty);
    expect(all.some((el) => el.type === RowFilter || el.type === "ul")).toBe(false);

    all = elements(await page("ai-creator"));
    expect(all.find((el) => el.type === EmptyState)?.props.title).toBe(
      ru.careersList.emptyFiltered,
    );
  });

  it("names its browser tab", async () => {
    await expect(generateMetadata()).resolves.toEqual({ title: ru.pageTitle.careers });
  });
});
