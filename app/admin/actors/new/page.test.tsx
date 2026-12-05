import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ru } from "@/lib/i18n/admin-dictionaries";

// /admin/actors/new (#512): the admin is checked by the page itself, the
// form is the create form with a way back, and the tab has its own title.
const h = vi.hoisted(() => ({
  calls: [] as string[],
  createActor: async () => ({ status: "idle" as const }),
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
vi.mock("@/app/admin/actions", () => ({ createActor: h.createActor }));

import { ActorForm, EMPTY_ACTOR_FORM } from "@/components/admin/actor-form";
import { AdminPageHeader } from "@/components/admin/ui";
import NewActorPage, { generateMetadata } from "./page";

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

beforeEach(() => {
  h.calls = [];
});

describe("/admin/actors/new", () => {
  it("checks the admin and renders the create form with a way back", async () => {
    const all = elements(await NewActorPage());

    expect(h.calls).toEqual(["requireAdmin"]);
    const header = all.find((el) => el.type === AdminPageHeader)!.props;
    expect(header.title).toBe(ru.actorsList.newActor);
    expect(header.crumbs).toEqual([{ label: ru.actorEdit.backToActors, href: "/admin/actors" }]);
    const form = all.find((el) => el.type === ActorForm)!.props;
    expect(form.action).toBe(h.createActor);
    expect(form.mode).toBe("create");
    expect(form.defaultValues).toBe(EMPTY_ACTOR_FORM);
    expect(form.cancelHref).toBe("/admin/actors");
  });

  it("names its browser tab", async () => {
    await expect(generateMetadata()).resolves.toEqual({ title: ru.pageTitle.actorNew });
  });
});
