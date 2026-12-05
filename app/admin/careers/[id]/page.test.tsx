import { isValidElement, type ReactElement, type ReactNode } from "react";
import Link from "next/link";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ru } from "@/lib/i18n/admin-dictionaries";
import { formatAdminDateTime } from "@/lib/admin-format";

// One job application in the admin (#376, #512). A candidate's text is
// untrusted input shown to the studio: it reaches the page as plain React
// text children — never through dangerouslySetInnerHTML, never auto-linked —
// and the only links of the candidate's are their own http(s) links, through
// CandidateLink (its own suite pins the http-only rule). Ours are previous /
// next, by id, keeping the list's role filter. The JSX tree is inspected,
// not rendered (DangerPanel is an async server component). Fixtures are fake.
const h = vi.hoisted(() => ({
  calls: [] as string[],
  selects: [] as Array<{
    fields: unknown;
    self?: unknown;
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
// select #1 is the application; #2 the subquery reading its created_at
// (never awaited); then one select per neighbour, told apart by their order.
vi.mock("@/db", () => ({
  db: {
    select: (fields?: unknown) => {
      h.calls.push("select");
      const rec: (typeof h.selects)[number] = { fields };
      h.selects.push(rec);
      const chain = {
        from: () => chain,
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
  deleteJobApplication: {
    bind: (...args: unknown[]) => ({ boundArgs: args }),
  },
}));

import { jobApplications } from "@/db/schema";
import { AdminPageHeader } from "@/components/admin/ui";
import { CandidateLink } from "@/components/admin/candidate-link";
import { RecordDeleteForm } from "@/components/admin/record-delete-form";
import { RecordPager } from "@/components/admin/record-pager";
import JobApplicationDetailPage, { generateMetadata } from "./page";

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
    if (Array.isArray(v) || isValidElement(v)) walk(v as ReactNode, [...ancestors, el], out);
  }
  return out;
}

const ID = "3f0c2a4e-8b1d-4c6a-9e2f-5a7b8c9d0e1f";
const NEWER = "aaaaaaaa-1111-4222-8333-444455556666";
const OLDER = "bbbbbbbb-1111-4222-8333-444455556666";
const MESSAGE =
  'I cut trailers.\n<script>alert("x")</script>\nSee https://x.example.invalid\n<b>bold</b>';
const ROW = {
  id: ID,
  createdAt: new Date("2026-10-15T10:15:00Z"),
  position: "ai-creator" as const,
  fullName: "Test Candidate",
  email: "candidate.test@example.invalid",
  location: "Test City",
  linkedinUrl: "https://www.linkedin.com/in/test-candidate",
  portfolioUrl: null,
  socialLinks: [
    { platform: "tiktok" as const, value: "@test.candidate" },
    { platform: "youtube" as const, value: "https://youtube.com/@test-candidate" },
  ],
  message: MESSAGE,
  contentHash: "a".repeat(64),
};

function page(id: string, position?: string | string[]) {
  return JobApplicationDetailPage({
    params: Promise.resolve({ id }),
    searchParams: Promise.resolve(position === undefined ? {} : { position }),
  });
}

beforeEach(() => {
  h.calls = [];
  h.selects = [];
  h.row = null;
  h.newer = null;
  h.older = null;
});

describe("/admin/careers/[id]", () => {
  it("a malformed id is a 404 before any query (no 22P02 → 500)", async () => {
    await expect(page("not-a-uuid")).rejects.toThrow("NEXT_NOT_FOUND");
    await expect(page(`${ID}' or 1=1`)).rejects.toThrow("NEXT_NOT_FOUND");
    expect(h.calls).not.toContain("select");
  });

  it("an unknown id is a 404, after the admin check and before any neighbour", async () => {
    await expect(page(ID)).rejects.toThrow("NEXT_NOT_FOUND");
    expect(h.calls).toEqual(["requireAdmin", "select", "notFound"]);
    expect(h.selects[0].where).toEqual({ eq: [jobApplications.id, ID] });
  });

  it("shows every field; the message is a plain text child — no HTML injection, no auto-link", async () => {
    h.row = ROW;

    const nodes = walk(await page(ID));

    expect(nodes.filter(({ el }) => "dangerouslySetInnerHTML" in el.props)).toEqual([]);
    // No raw anchor or next/link in the body: the candidate's links are
    // CandidateLinks, ours sit in the pager.
    expect(nodes.some(({ el }) => el.type === "a" || el.type === Link)).toBe(false);
    for (const text of [MESSAGE, ROW.email, ROW.fullName, ROW.location, ID]) {
      const holder = nodes.find(({ el }) => el.props.children === text);
      expect(holder, text).toBeDefined();
      expect(typeof holder!.el.props.children).toBe("string");
    }
    const message = nodes.find(({ el }) => el.props.children === MESSAGE)!;
    expect(message.el.type).toBe("p");
    expect(String(message.el.props.className)).toContain("whitespace-pre-wrap");
    // The role, by its title.
    expect(nodes.some(({ el }) => el.props.children === "AI Creator")).toBe(true);
  });

  it("every link and profile goes through CandidateLink; a missing portfolio reads as a dash", async () => {
    h.row = ROW;

    const nodes = walk(await page(ID));

    const links = nodes.filter(({ el }) => el.type === CandidateLink).map(({ el }) => el.props.value);
    expect(links).toEqual([
      ROW.linkedinUrl,
      "@test.candidate",
      "https://youtube.com/@test-candidate",
    ]);
    expect(nodes.some(({ el }) => el.props.children === "TikTok")).toBe(true);
    expect(nodes.some(({ el }) => el.props.children === ru.careerDetail.none)).toBe(true);
  });

  it("previous / next walk the list order, by id only", async () => {
    h.row = ROW;
    h.newer = { id: NEWER };
    h.older = { id: OLDER };

    const nodes = walk(await page(ID));

    const sub = h.selects[1];
    expect(sub.fields).toEqual({ createdAt: jobApplications.createdAt });
    const [newerQ, olderQ] = h.selects.slice(2);
    expect(newerQ.where).toEqual({
      or: [
        { gt: [jobApplications.createdAt, sub.self] },
        {
          and: [
            { eq: [jobApplications.createdAt, sub.self] },
            { gt: [jobApplications.id, ID] },
          ],
        },
      ],
    });
    expect(olderQ.orderBy).toEqual([
      { desc: jobApplications.createdAt },
      { desc: jobApplications.id },
    ]);
    const pager = nodes.find(({ el }) => el.type === RecordPager)!.el.props;
    expect(pager.newerHref).toBe(`/admin/careers/${NEWER}`);
    expect(pager.olderHref).toBe(`/admin/careers/${OLDER}`);
    const header = nodes.find(({ el }) => el.type === AdminPageHeader)!.el.props;
    expect(header.crumbs).toEqual([{ label: ru.careerDetail.back, href: "/admin/careers" }]);
  });

  it("with the list's ?position=, previous / next stay inside the role and the way back keeps the filter", async () => {
    h.row = ROW;
    h.newer = { id: NEWER };

    const nodes = walk(await page(ID, "ai-creator"));

    const [newerQ, olderQ] = h.selects.slice(2);
    for (const q of [newerQ, olderQ]) {
      expect((q.where as { and: unknown[] }).and[1]).toEqual({
        eq: [jobApplications.position, "ai-creator"],
      });
    }
    const pager = nodes.find(({ el }) => el.type === RecordPager)!.el.props;
    expect(pager.newerHref).toBe(`/admin/careers/${NEWER}?position=ai-creator`);
    expect(pager.olderHref).toBeNull();
    const header = nodes.find(({ el }) => el.type === AdminPageHeader)!.el.props;
    expect(header.crumbs).toEqual([
      { label: ru.careerDetail.back, href: "/admin/careers?position=ai-creator" },
    ]);
    // A delete from here goes back to the same filtered list.
    expect(nodes.find(({ el }) => el.type === RecordDeleteForm)!.el.props.action).toEqual({
      boundArgs: [null, ID, "detail", "ai-creator"],
    });
  });

  it("an unknown ?position= is ignored", async () => {
    h.row = ROW;
    h.older = { id: OLDER };

    const nodes = walk(await page(ID, "screenwriter"));

    const pager = nodes.find(({ el }) => el.type === RecordPager)!.el.props;
    expect(pager.olderHref).toBe(`/admin/careers/${OLDER}`);
    expect("or" in (h.selects[3].where as object)).toBe(true);
  });

  it("says when it arrived, in the admin's locale and in UTC", async () => {
    h.row = ROW;

    const nodes = walk(await page(ID));

    const time = nodes.find(({ el }) => el.type === "time")!.el;
    expect(time.props.dateTime).toBe("2026-10-15T10:15:00.000Z");
    expect(time.props.children).toBe(
      ru.careerDetail.received(formatAdminDateTime(ROW.createdAt, "ru")),
    );
  });

  it("the delete names the candidate, never the address, and leaves for the list (its own row is gone)", async () => {
    h.row = { ...ROW, socialLinks: [] };

    const nodes = walk(await page(ID));
    const forms = nodes.filter(({ el }) => el.type === RecordDeleteForm);

    expect(forms.map(({ el }) => el.props.action)).toEqual([
      { boundArgs: [null, ID, "detail", null] },
    ]);
    expect(forms[0].el.props.label).toBe(ru.careerDetail.deleteThis);
    expect(forms[0].el.props.confirm).toBe(
      ru.careerDetail.deleteConfirm("Test Candidate", "AI Creator"),
    );
    expect(String(forms[0].el.props.confirm)).not.toContain(ROW.email);
  });

  it("every field is a labelled row: the label in a <dt>, the value in its <dd>", async () => {
    h.row = ROW;

    const rows = walk(await page(ID)).filter(
      ({ el }) => typeof el.type === "function" && el.type.name === "Row",
    );
    const rendered = rows.map(({ el }) =>
      (el.type as (p: Record<string, unknown>) => AnyElement)(el.props),
    );

    expect(rendered.map((r) => walk(r)[1].el.props.children)).toEqual([
      ru.careerDetail.positionLabel,
      ru.careerDetail.nameLabel,
      ru.careerDetail.emailLabel,
      ru.careerDetail.locationLabel,
      ru.careerDetail.idLabel,
      ru.careerDetail.linkedinLabel,
      ru.careerDetail.portfolioLabel,
      ru.careerDetail.socialsLabel,
    ]);
    for (const r of rendered) {
      const [dt, dd] = walk(r).slice(1).map(({ el }) => el);
      expect([dt.type, dd.type]).toEqual(["dt", "dd"]);
    }
  });

  it("names its browser tab", async () => {
    await expect(generateMetadata()).resolves.toEqual({ title: ru.pageTitle.application });
  });
});
