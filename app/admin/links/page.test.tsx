import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { en, ru } from "@/lib/i18n/admin-dictionaries";
import { formatAdminDate, formatAdminNumber } from "@/lib/admin-format";

// /admin/links (#512). The JSX tree is inspected, not rendered. Pinned: the
// page checks the admin itself; the form gets the real action and every
// live show WITH its status (drafts are offered, flagged); a link whose
// show is a draft or gone is marked in the table; numbers and dates follow
// the admin's locale; archiving goes through the confirm dialog and says
// "archive", not "delete".
const h = vi.hoisted(() => ({
  calls: [] as string[],
  select: null as null | { fields: unknown; where?: unknown; orderBy?: unknown },
  shows: [] as Array<{ slug: string; title: string; status: "draft" | "published" }>,
  links: [] as unknown[],
  window: null as null | { from: Date; to: Date },
  createMarketingLink: async () => ({ status: "ok" as const }),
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
  isNull: (column: unknown) => ({ isNull: column }),
}));
vi.mock("@/lib/admin-analytics", () => ({
  loadTrackedLinks: async (window: { from: Date; to: Date }) => {
    h.calls.push("loadTrackedLinks");
    h.window = window;
    return h.links;
  },
}));
vi.mock("@/db", () => ({
  db: {
    select: (fields: unknown) => {
      h.calls.push("select");
      const rec: NonNullable<typeof h.select> = { fields };
      h.select = rec;
      const chain = {
        from: () => chain,
        where: (w: unknown) => ((rec.where = w), chain),
        orderBy: (o: unknown) => ((rec.orderBy = o), chain),
        then: (resolve: (v: unknown) => unknown) => Promise.resolve(h.shows).then(resolve),
      };
      return chain;
    },
  },
}));
vi.mock("./actions", () => ({
  createMarketingLink: h.createMarketingLink,
  archiveMarketingLink: {
    bind: (...args: unknown[]) => ({ boundArgs: args }),
  },
}));

import { shows } from "@/db/schema";
import { SITE_URL } from "@/lib/seo";
import { Badge, EmptyState } from "@/components/admin/ui";
import { LinkForm } from "@/components/admin/link-form";
import { CopyButton } from "@/components/admin/copy-button";
import { ConfirmDeleteButton } from "@/components/admin/confirm-delete-button";
import LinksPage, { generateMetadata } from "./page";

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

const LINK = {
  id: "11111111-2222-4333-8444-555566667777",
  name: "Test reel",
  targetPath: "/watch/test-show",
  source: "ig",
  medium: "social",
  campaign: "test-campaign",
  createdAt: new Date("2026-11-02T08:00:00Z"),
  url: "https://matio.test/watch/test-show?utm_source=ig&utm_medium=social&utm_campaign=test-campaign",
  sessions: 1234,
  viewers: 10,
  played: 56,
  signups: 7,
  allTimeSessions: 4321,
};

beforeEach(() => {
  h.calls = [];
  h.select = null;
  h.window = null;
  h.shows = [
    { slug: "test-show", title: "Test Show", status: "published" },
    { slug: "draft-show", title: "Draft Show", status: "draft" },
  ];
  h.links = [];
});

describe("/admin/links", () => {
  it("checks the admin, loads 30 days of stats and every live show with its status for the form", async () => {
    const all = elements(await LinksPage());

    expect(h.calls[0]).toBe("requireAdmin");
    expect(h.window!.to.getTime() - h.window!.from.getTime()).toBe(30 * 24 * 60 * 60 * 1000);
    expect(h.select!.fields).toEqual({
      slug: shows.slug,
      title: shows.title,
      status: shows.status,
    });
    expect(h.select!.where).toEqual({ isNull: shows.deletedAt });
    const form = all.find((el) => el.type === LinkForm)!;
    expect(form.props.action).toBe(h.createMarketingLink);
    expect(form.props.shows).toEqual(h.shows);
    expect(form.props.origin).toBe(SITE_URL);
  });

  it("a row: name and tags, target, created date and the numbers in the admin's locale", async () => {
    h.links = [LINK];

    const tree = await LinksPage();
    const words = texts(tree);

    expect(words).toContain("Test reel");
    expect(words).toContain(LINK.targetPath);
    expect(words).toContain(formatAdminDate(LINK.createdAt, "ru"));
    for (const n of [1234, 56, 7, 4321]) expect(words).toContain(formatAdminNumber(n, "ru"));
    // A healthy link carries no mark.
    expect(elements(tree).some((el) => el.type === Badge)).toBe(false);
  });

  it("marks a link whose show is a draft, and one whose show is gone", async () => {
    h.links = [
      { ...LINK, id: "a", targetPath: "/shows/draft-show" },
      { ...LINK, id: "b", targetPath: "/watch/deleted-show" },
      { ...LINK, id: "c", targetPath: "/ideas" },
    ];

    const badges = elements(await LinksPage()).filter((el) => el.type === Badge);

    // Each mark is drawn twice: under the name (phones) and in its column.
    expect(badges.map((b) => [b.props.tone, b.props.children])).toEqual([
      ["amber", ru.links.healthUnpublished],
      ["amber", ru.links.healthUnpublished],
      ["red", ru.links.healthMissing],
      ["red", ru.links.healthMissing],
    ]);
    // "missing" only knows the address is gone: a renamed show lands here
    // too, so the copy must not claim the show itself is gone.
    expect(ru.links.healthMissing).toBe("адрес не найден");
    expect(en.links.healthMissing).toBe("address not found");
    expect(ru.links.healthHint).toContain("адрес сериала изменили");
    expect(en.links.healthHint).toContain("address was changed");
  });

  it("copies the stored link and archives through the confirm dialog, worded as an archive", async () => {
    h.links = [LINK];

    const all = elements(await LinksPage());

    expect(all.find((el) => el.type === CopyButton)!.props).toEqual({
      value: LINK.url,
      name: LINK.name,
    });
    const form = all.find((el) => el.type === "form")!;
    expect(form.props.action).toEqual({ boundArgs: [null, LINK.id] });
    const confirm = all.find((el) => el.type === ConfirmDeleteButton)!;
    expect(confirm.props.message).toBe(ru.links.archiveConfirm(LINK.name));
    expect(confirm.props.confirmLabel).toBe(ru.links.archive);
    expect(confirm.props.pendingLabel).toBe(ru.links.archivePending);
  });

  it("with no links, says so and still offers the form", async () => {
    const all = elements(await LinksPage());

    expect(all.find((el) => el.type === EmptyState)?.props.title).toBe(ru.links.empty);
    expect(all.some((el) => el.type === "table")).toBe(false);
    expect(all.some((el) => el.type === LinkForm)).toBe(true);
  });

  it("names its browser tab", async () => {
    await expect(generateMetadata()).resolves.toEqual({ title: ru.pageTitle.links });
  });
});
