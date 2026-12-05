import { isValidElement, type ReactElement, type ReactNode } from "react";
import Link from "next/link";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { en, ru, type AdminDict, type AdminLocale } from "@/lib/i18n/admin-dictionaries";

// The admin's own 404 (#512). Without it, notFound() on a deleted show, a
// purged idea or a stale link fell through to the PUBLIC 404 — English,
// with the viewer's header and footer — which read as "the admin is gone".
// Inspected as a JSX tree: it is an async server component.
const h = vi.hoisted(() => ({ locale: "ru" as AdminLocale }));
vi.mock("@/lib/i18n/admin-server", () => ({
  getAdminDict: async () => ({
    locale: h.locale,
    t: (h.locale === "en" ? en : ru) as AdminDict,
  }),
}));

import { EmptyState } from "@/components/admin/ui";
import AdminNotFound from "./not-found";

type AnyElement = ReactElement<Record<string, unknown>>;

function find(node: ReactNode, type: unknown): AnyElement | null {
  if (Array.isArray(node)) {
    for (const n of node) {
      const hit = find(n, type);
      if (hit) return hit;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  const el = node as AnyElement;
  if (el.type === type) return el;
  for (const v of Object.values(el.props)) {
    const hit = find(v as ReactNode, type);
    if (hit) return hit;
  }
  return null;
}

beforeEach(() => {
  h.locale = "ru";
});

describe("app/admin/not-found", () => {
  it.each([
    ["ru", ru],
    ["en", en],
  ] as const)("says, in %s, that the record is gone and how to get back", async (locale, t) => {
    h.locale = locale;
    const tree = await AdminNotFound();

    const empty = find(tree, EmptyState)!;
    expect(empty.props.title).toBe(t.notFound.title);
    expect(empty.props.hint).toBe(t.notFound.body);

    const back = find(empty.props.action as ReactNode, Link)!;
    expect(back.props.href).toBe("/admin");
    expect(back.props.children).toBe(t.notFound.back);
  });
});
