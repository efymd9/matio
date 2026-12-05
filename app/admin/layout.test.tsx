import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { en, ru, type AdminDict, type AdminLocale } from "@/lib/i18n/admin-dictionaries";

// The admin shell (#512). Three classes on its root are contracts, not
// styling — `scheme-dark` (native widgets drawn for a dark page),
// `ph-no-capture` (session replay records attributes, and the applications
// pages put candidates' profile URLs in hrefs), `lang` (the panel is Russian
// by default under an <html lang="en">) — and the admin gate runs before
// anything is rendered. Inspected as a JSX tree: it is an async server
// component.
const h = vi.hoisted(() => ({
  locale: "ru" as AdminLocale,
  calls: [] as string[],
  gate: "allow" as "allow" | "deny",
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/admin", () => ({
  requireAdmin: async () => {
    // Resolve on a later tick: a layout that forgot to await would already
    // have read the dictionary by the time the gate answers.
    await new Promise((resolve) => setTimeout(resolve, 0));
    h.calls.push("requireAdmin");
    if (h.gate === "deny") throw new Error("NEXT_REDIRECT");
    return { id: "admin-1" };
  },
}));
vi.mock("@/lib/i18n/admin-server", () => ({
  getAdminDict: async () => {
    h.calls.push("getAdminDict");
    return { locale: h.locale, t: (h.locale === "en" ? en : ru) as AdminDict };
  },
}));
vi.mock("@/lib/i18n/admin-actions", () => ({ setAdminLocale: async () => {} }));

import { AdminLocaleProvider } from "@/lib/i18n/admin-client";
import { AdminNav } from "@/components/admin/admin-nav";
import { AdminLocaleSwitcher } from "@/components/admin/locale-switcher";
import AdminLayout, { generateMetadata } from "./layout";

type AnyElement = ReactElement<Record<string, unknown>>;

function all(node: ReactNode, out: AnyElement[] = []): AnyElement[] {
  if (Array.isArray(node)) {
    for (const n of node) all(n, out);
    return out;
  }
  if (!isValidElement(node)) return out;
  const el = node as AnyElement;
  out.push(el);
  for (const v of Object.values(el.props)) all(v as ReactNode, out);
  return out;
}

beforeEach(() => {
  h.locale = "ru";
  h.calls = [];
  h.gate = "allow";
});

const PAGE = <p data-testid="page">страница</p>;

describe("app/admin/layout — the shell", () => {
  it("checks the admin before it reads anything or renders anything", async () => {
    await AdminLayout({ children: PAGE });
    expect(h.calls).toEqual(["requireAdmin", "getAdminDict"]);
  });

  it("renders nothing for a non-admin — the gate's redirect propagates", async () => {
    h.gate = "deny";
    await expect(AdminLayout({ children: PAGE })).rejects.toThrow("NEXT_REDIRECT");
    expect(h.calls).toEqual(["requireAdmin"]);
  });

  it.each(["ru", "en"] as const)(
    "hands the %s locale to the client provider and to the root's lang",
    async (locale) => {
      h.locale = locale;
      const tree = (await AdminLayout({ children: PAGE })) as AnyElement;
      expect(tree.type).toBe(AdminLocaleProvider);
      expect(tree.props.locale).toBe(locale);

      const root = tree.props.children as AnyElement;
      expect(root.type).toBe("div");
      expect(root.props.lang).toBe(locale);
    },
  );

  it("the root carries scheme-dark and ph-no-capture", async () => {
    const tree = (await AdminLayout({ children: PAGE })) as AnyElement;
    const root = tree.props.children as AnyElement;
    const classes = String(root.props.className).split(/\s+/);
    expect(classes).toContain("scheme-dark");
    expect(classes).toContain("ph-no-capture");
  });

  it("mounts the section nav and the language switch, and the page inside <main>", async () => {
    const tree = (await AdminLayout({ children: PAGE })) as AnyElement;
    const els = all(tree);
    expect(els.filter((el) => el.type === AdminNav)).toHaveLength(1);
    expect(els.filter((el) => el.type === AdminLocaleSwitcher)).toHaveLength(1);
    const main = els.find((el) => el.type === "main")!;
    expect(main.props.children).toBe(PAGE);
  });

  it("the way back to the site is a document load (a plain <a>), not a client navigation", async () => {
    const tree = (await AdminLayout({ children: PAGE })) as AnyElement;
    const back = all(tree).find((el) => el.type === "a" && el.props.href === "/")!;
    expect(back).toBeDefined();
    expect([back.props.children].flat()).toContain(ru.nav.backToApp);
  });
});

describe("app/admin/layout — tab titles", () => {
  it.each([
    ["ru", "Админ Matio"],
    ["en", "Matio Admin"],
  ] as const)("in %s: an absolute default and a «page · suffix» template", async (locale, suffix) => {
    h.locale = locale;
    const meta = await generateMetadata();
    expect(meta.title).toEqual({ absolute: suffix, template: `%s · ${suffix}` });
  });

  it("the suffix is the dictionary's, so a renamed panel renames every tab", async () => {
    h.locale = "en";
    const meta = await generateMetadata();
    expect(meta.title).toMatchObject({ absolute: en.pageTitle.suffix });
  });
});
