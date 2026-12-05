import { isValidElement, type ReactElement, type ReactNode } from "react";
import Link from "next/link";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ru } from "@/lib/i18n/admin-dictionaries";

// /admin/actors/[id] (#512). Pinned: the admin is checked first; a
// malformed id is the admin 404 BEFORE Postgres sees it (it used to be a
// 22P02 → the error page); the form learns whether the actor is on a
// published show (that decides the address-change warning); appearances
// mark drafts and deleted shows; the delete names the actor.
const h = vi.hoisted(() => ({
  calls: [] as string[],
  actor: null as unknown,
  appearances: [] as unknown[],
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
vi.mock("next/navigation", () => ({
  notFound: () => {
    h.calls.push("notFound");
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/db", () => ({
  db: {
    select: () => {
      h.calls.push("select");
      const isActor = ++h.selects === 1;
      const chain = {
        from: () => chain,
        innerJoin: () => chain,
        where: () => chain,
        orderBy: () => chain,
        limit: async () => (h.actor ? [h.actor] : []),
        then: (resolve: (v: unknown) => unknown) =>
          Promise.resolve(isActor ? [] : h.appearances).then(resolve),
      };
      return chain;
    },
  },
}));
vi.mock("@/app/admin/actions", () => ({
  deleteActor: { bind: (...args: unknown[]) => ({ deleteArgs: args }) },
  updateActor: { bind: (...args: unknown[]) => ({ updateArgs: args }) },
}));

import { ActorForm } from "@/components/admin/actor-form";
import { ConfirmDeleteButton } from "@/components/admin/confirm-delete-button";
import { AdminPageHeader, Badge, EmptyState } from "@/components/admin/ui";
import EditActorPage, { generateMetadata } from "./page";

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

const ID = "11111111-2222-4333-8444-555566667777";
const SHOW_ID = "99999999-2222-4333-8444-555566667777";
const ACTOR = {
  id: ID,
  name: "Test Actor",
  slug: "test-actor",
  tagline: null,
  bio: "A test bio.",
  avatarImageUrl: null,
};
const APPEARANCE = {
  showId: SHOW_ID,
  title: "Test Show",
  status: "published" as const,
  deletedAt: null as Date | null,
  characterName: "Test Character",
};

const page = (id: string) => EditActorPage({ params: Promise.resolve({ id }) });

beforeEach(() => {
  h.calls = [];
  h.actor = null;
  h.appearances = [];
  h.selects = 0;
});

describe("/admin/actors/[id]", () => {
  it("a malformed id is the admin 404, before any query", async () => {
    for (const bad of ["not-a-uuid", `${ID.slice(0, -1)}`, `${ID}' or 1=1`]) {
      await expect(page(bad)).rejects.toThrow("NEXT_NOT_FOUND");
    }
    expect(h.calls).not.toContain("select");
    expect(h.calls.filter((c) => c === "requireAdmin")).toHaveLength(3);
  });

  it("an unknown actor is a 404 after the admin check", async () => {
    await expect(page(ID)).rejects.toThrow("NEXT_NOT_FOUND");
    expect(h.calls).toEqual(["requireAdmin", "select", "notFound"]);
  });

  it("the form edits this actor, and knows it is on a published show", async () => {
    h.actor = ACTOR;
    h.appearances = [APPEARANCE];

    const all = elements(await page(ID));

    const form = all.find((el) => el.type === ActorForm)!;
    expect(form.props.action).toEqual({ updateArgs: [null, ID] });
    expect(form.props.mode).toBe("edit");
    expect(form.props.linkedFromPublishedShow).toBe(true);
    expect(form.props.defaultValues).toEqual({
      name: "Test Actor",
      slug: "test-actor",
      tagline: "",
      bio: "A test bio.",
      avatarImageUrl: "",
    });
  });

  it("only a live, published show counts as one that links to the actor's page", async () => {
    h.actor = ACTOR;
    h.appearances = [
      { ...APPEARANCE, status: "draft" },
      { ...APPEARANCE, showId: "d", deletedAt: new Date("2026-10-01T00:00:00Z") },
    ];

    const all = elements(await page(ID));

    expect(all.find((el) => el.type === ActorForm)!.props.linkedFromPublishedShow).toBe(false);
    // A draft is marked; a deleted show is marked and has no admin link.
    expect(all.filter((el) => el.type === Badge).map((b) => [b.props.tone, b.props.children])).toEqual([
      ["neutral", ru.statusSelect.draft],
      ["red", ru.actorEdit.showDeleted],
    ]);
    const showLinks = all.filter(
      (el) => el.type === Link && String(el.props.href).startsWith("/admin/shows/"),
    );
    expect(showLinks.map((el) => el.props.href)).toEqual([`/admin/shows/${SHOW_ID}`]);
  });

  it("header: breadcrumb to the actors, the public address, and a link to the page on the site", async () => {
    h.actor = ACTOR;

    const all = elements(await page(ID));

    const header = all.find((el) => el.type === AdminPageHeader)!.props;
    expect(header.crumbs).toEqual([{ label: ru.actorEdit.backToActors, href: "/admin/actors" }]);
    expect(header.title).toBe("Test Actor");
    const site = elements(header.actions as ReactNode)[0];
    expect(site.props.href).toBe("/actors/test-actor");
    expect(site.props.target).toBe("_blank");
    expect(all.find((el) => el.type === EmptyState)!.props.title).toBe(ru.actorEdit.noAppearances);
  });

  it("the delete names the actor", async () => {
    h.actor = ACTOR;

    const all = elements(await page(ID));

    expect(all.find((el) => el.type === "form")!.props.action).toEqual({ deleteArgs: [null, ID] });
    expect(all.find((el) => el.type === ConfirmDeleteButton)!.props.message).toBe(
      ru.actorEdit.deleteConfirm("Test Actor"),
    );
  });

  it("names its browser tab", async () => {
    await expect(generateMetadata()).resolves.toEqual({ title: ru.pageTitle.actor });
  });
});
