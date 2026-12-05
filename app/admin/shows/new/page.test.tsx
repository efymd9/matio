import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { ru } from "@/lib/i18n/admin-dictionaries";

// /admin/shows/new (#512): a blank show form in create mode, under the
// shared header. (That the blank form's save bar claims nothing is pinned
// where it is decided — components/admin/show-form.test.tsx.)
vi.mock("server-only", () => ({}));
vi.mock("@/lib/i18n/admin-server", () => ({
  getAdminDict: async () => ({ locale: "ru", t: ru }),
}));
vi.mock("@/app/admin/actions", () => ({
  createShow: async () => ({ status: "idle" }),
}));

import { createShow } from "@/app/admin/actions";
import { EMPTY_SHOW_FORM, ShowForm } from "@/components/admin/show-form";
import { AdminPageHeader } from "@/components/admin/ui";
import NewShowPage, { generateMetadata } from "./page";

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

describe("/admin/shows/new", () => {
  it("is titled «Новый сериал» in the tab", async () => {
    expect(await generateMetadata()).toEqual({ title: ru.pageTitle.showNew });
  });

  it("sits under Shows in the breadcrumb trail and says what comes after creating", async () => {
    const header = elements(await NewShowPage()).find((el) => el.type === AdminPageHeader)!;

    expect(header.props.crumbs).toEqual([{ label: ru.nav.shows, href: "/admin" }]);
    expect(header.props.crumbsLabel).toBe(ru.adminUi.breadcrumbs);
    expect(header.props.title).toBe(ru.showNew.heading);
    expect(header.props.subtitle).toBe(ru.showNew.subheading);
  });

  it("renders the show form empty, in create mode, with a way back", async () => {
    const form = elements(await NewShowPage()).find((el) => el.type === ShowForm)!;

    expect(form.props.mode).toBe("create");
    expect(form.props.action).toBe(createShow);
    expect(form.props.defaultValues).toBe(EMPTY_SHOW_FORM);
    expect(form.props.cancelHref).toBe("/admin");
    // A new show starts as a draft.
    expect(EMPTY_SHOW_FORM.status).toBe("draft");
  });
});
