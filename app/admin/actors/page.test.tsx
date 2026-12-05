import { isValidElement, type ReactElement, type ReactNode } from "react";
import Link from "next/link";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ru } from "@/lib/i18n/admin-dictionaries";

// /admin/actors (#512). The JSX tree is inspected, not rendered. Pinned: the
// page checks the admin itself; every row opens its actor (the whole row);
// the search gets each actor's name, address and archetype; the delete
// names the actor in its dialog and to a screen reader.
const h = vi.hoisted(() => ({
  calls: [] as string[],
  actors: [] as unknown[],
  counts: [] as Array<{ actorId: string; n: number }>,
  selects: 0,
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
vi.mock("@/db", () => ({
  db: {
    select: () => {
      h.calls.push("select");
      const isCounts = ++h.selects === 2;
      const result = () => (isCounts ? h.counts : h.actors);
      const chain = {
        from: () => chain,
        orderBy: () => chain,
        groupBy: () => chain,
        then: (resolve: (v: unknown) => unknown) => Promise.resolve(result()).then(resolve),
      };
      return chain;
    },
  },
}));
vi.mock("@/app/admin/actions", () => ({
  deleteActor: { bind: (...args: unknown[]) => ({ boundArgs: args }) },
}));

import { ConfirmDeleteButton } from "@/components/admin/confirm-delete-button";
import { FilterItem, RowFilter } from "@/components/admin/row-filter";
import { AdminPageHeader, EmptyState } from "@/components/admin/ui";
import { functionProps } from "@/lib/test-support/server-tree";
import AdminActorsPage, { generateMetadata } from "./page";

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

const ACTOR = {
  id: "11111111-2222-4333-8444-555566667777",
  name: "Test Actor",
  slug: "test-actor",
  tagline: "A test archetype",
  bio: null,
  avatarImageUrl: null,
};

beforeEach(() => {
  h.calls = [];
  h.actors = [];
  h.counts = [];
  h.selects = 0;
});

describe("/admin/actors", () => {
  it("checks the admin before reading", async () => {
    await AdminActorsPage();
    expect(h.calls[0]).toBe("requireAdmin");
  });

  it("a row opens its actor (the whole row) and shows the public address and the show count", async () => {
    h.actors = [ACTOR];
    h.counts = [{ actorId: ACTOR.id, n: 2 }];

    const tree = await AdminActorsPage();
    const all = elements(tree);

    const open = all.filter((el) => el.type === Link && el.props.href === `/admin/actors/${ACTOR.id}`);
    expect(open).toHaveLength(1);
    expect(String(open[0].props.className)).toContain("after:inset-0");
    expect(texts(tree)).toEqual(expect.arrayContaining(["Test Actor", "A test archetype", ru.actorsList.showCount(2)]));
    expect(texts(tree).join("")).toContain("/actors/test-actor");
  });

  it("an avatar is a decorative image; without one, the initial stands in", async () => {
    h.actors = [
      { ...ACTOR, avatarImageUrl: "https://example.invalid/avatar.png" },
      { ...ACTOR, id: "b", name: "other", avatarImageUrl: null },
    ];

    const all = elements(await AdminActorsPage());

    const img = all.find((el) => el.type === "img")!;
    expect(img.props.src).toBe("https://example.invalid/avatar.png");
    expect(img.props.alt).toBe("");
    expect(texts(all[0])).toContain("O");
  });

  it("the search gets name, address and archetype; one filtered row per actor", async () => {
    h.actors = [ACTOR, { ...ACTOR, id: "b", name: "Other", slug: "other", tagline: null }];

    const all = elements(await AdminActorsPage());

    const filter = all.find((el) => el.type === RowFilter)!;
    expect(filter.props.items).toEqual([
      { id: ACTOR.id, text: "Test Actor test-actor A test archetype" },
      { id: "b", text: "Other other" },
    ]);
    expect(filter.props.label).toBe(ru.actorsList.searchLabel);
    expect(functionProps(filter)).toEqual([]);
    expect(all.filter((el) => el.type === FilterItem).map((el) => el.props.id)).toEqual([ACTOR.id, "b"]);
  });

  it("the delete sits above the row link, names the actor in the dialog and to a screen reader", async () => {
    h.actors = [ACTOR];

    const all = elements(await AdminActorsPage());

    const form = all.find((el) => el.type === "form")!;
    expect(form.props.action).toEqual({ boundArgs: [null, ACTOR.id] });
    expect(String(form.props.className)).toContain("z-10");
    const del = all.find((el) => el.type === ConfirmDeleteButton)!;
    expect(del.props.message).toBe(ru.actorsList.deleteConfirm("Test Actor"));
    expect(texts(del)).toEqual(expect.arrayContaining([ru.actorsList.delete, "Test Actor"]));
  });

  it("with no actors: an empty state that offers to add one, and the add button in the header", async () => {
    const all = elements(await AdminActorsPage());

    const empty = all.find((el) => el.type === EmptyState)!;
    expect(empty.props.title).toBe(ru.actorsList.noActorsYet);
    expect(all.some((el) => el.type === RowFilter)).toBe(false);
    const header = all.find((el) => el.type === AdminPageHeader)!;
    expect(elements(header.props.actions as ReactNode)[0].props.href).toBe("/admin/actors/new");
    expect(elements(empty.props.action as ReactNode)[0].props.href).toBe("/admin/actors/new");
  });

  it("names its browser tab", async () => {
    await expect(generateMetadata()).resolves.toEqual({ title: ru.pageTitle.actors });
  });
});
