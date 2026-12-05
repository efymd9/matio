/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { en, ru } from "@/lib/i18n/admin-dictionaries";

// The admin's section strip (#512). Before it, six identical links gave no
// sign of where the admin was. The rules pinned here: `/admin` and every
// `/admin/shows/…` page are «Сериалы»; each other section lights its own
// link; an unknown segment (the admin 404) lights nothing; exactly one link
// ever carries aria-current.
const nav = vi.hoisted(() => ({ segment: null as string | null }));
vi.mock("next/navigation", () => ({
  useSelectedLayoutSegment: () => nav.segment,
  useRouter: () => ({ refresh: () => {} }),
}));
// The provider imports the locale server action; nothing here calls it.
vi.mock("@/lib/i18n/admin-actions", () => ({ setAdminLocale: async () => {} }));

import {
  AdminNav,
  AdminNavView,
  revealActiveLink,
  sectionForSegment,
  type AdminSection,
} from "./admin-nav";
import { AdminLocaleProvider } from "@/lib/i18n/admin-client";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  nav.segment = null;
});

const SECTIONS: Array<[AdminSection, string, string]> = [
  ["shows", ru.nav.shows, "/admin"],
  ["actors", ru.nav.actors, "/admin/actors"],
  ["analytics", ru.nav.analytics, "/admin/analytics"],
  ["links", ru.nav.trackedLinks, "/admin/links"],
  ["ideas", ru.nav.ideas, "/admin/ideas"],
  ["careers", ru.nav.careers, "/admin/careers"],
];

function currentLinks() {
  return screen
    .getAllByRole("link")
    .filter((a) => a.getAttribute("aria-current") === "page");
}

describe("sectionForSegment", () => {
  it("the admin home (no segment) is the shows section", () => {
    expect(sectionForSegment(null)).toBe("shows");
  });

  it("a show, season or episode page (segment `shows`) is the shows section", () => {
    expect(sectionForSegment("shows")).toBe("shows");
  });

  it.each(SECTIONS.map(([id]) => id))("`%s` is its own section", (id) => {
    expect(sectionForSegment(id)).toBe(id);
  });

  it("an unknown segment lights nothing", () => {
    expect(sectionForSegment("_not-found")).toBeNull();
    expect(sectionForSegment("whatever")).toBeNull();
    expect(sectionForSegment("")).toBeNull();
  });
});

describe("AdminNavView", () => {
  it("is a named navigation landmark with the six sections, in order", () => {
    render(<AdminNavView active="shows" />);
    const strip = screen.getByRole("navigation", { name: ru.nav.sectionsAria });
    const links = within(strip).getAllByRole("link");
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual(
      SECTIONS.map(([, label, href]) => [label, href]),
    );
  });

  it.each(SECTIONS)("marks exactly «%s» as the current page", (id, label) => {
    render(<AdminNavView active={id} />);
    const current = currentLinks();
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveTextContent(label);
    // The current link also LOOKS current — not only to a screen reader.
    expect(current[0]).toHaveClass("text-gold");
  });

  it("with no section, no link claims to be the current page", () => {
    render(<AdminNavView active={null} />);
    expect(currentLinks()).toHaveLength(0);
  });

  it("the group separators are decoration only", () => {
    const { container } = render(<AdminNavView active="shows" />);
    const separators = container.querySelectorAll("nav > span");
    expect(separators).toHaveLength(2);
    for (const sep of separators) expect(sep).toHaveAttribute("aria-hidden");
  });

  it("follows the admin locale", () => {
    render(
      <AdminLocaleProvider locale="en">
        <AdminNavView active="careers" />
      </AdminLocaleProvider>,
    );
    expect(screen.getByRole("navigation", { name: en.nav.sectionsAria })).toBeInTheDocument();
    expect(currentLinks()[0]).toHaveTextContent(en.nav.careers);
  });
});

describe("AdminNav (router-driven)", () => {
  it.each([
    [null, ru.nav.shows],
    ["shows", ru.nav.shows],
    ["analytics", ru.nav.analytics],
    ["careers", ru.nav.careers],
  ] as const)("segment %s lights «%s»", (segment, label) => {
    nav.segment = segment;
    render(<AdminNav />);
    const current = currentLinks();
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveTextContent(label);
  });

  it("the admin 404 (an unknown segment) lights nothing", () => {
    nav.segment = "_not-found";
    render(<AdminNav />);
    expect(currentLinks()).toHaveLength(0);
  });
});

describe("revealActiveLink — keeping the current section on screen on a phone", () => {
  // jsdom has no layout, so the geometry is handed in.
  function geometry(
    navBox: { scrollLeft: number; clientWidth: number },
    link: { offsetLeft: number; offsetWidth: number },
  ) {
    const navEl = document.createElement("nav");
    Object.defineProperty(navEl, "clientWidth", { value: navBox.clientWidth });
    navEl.scrollLeft = navBox.scrollLeft;
    let scrollLeft = navBox.scrollLeft;
    Object.defineProperty(navEl, "scrollLeft", {
      get: () => scrollLeft,
      set: (v: number) => {
        scrollLeft = v;
      },
    });
    const linkEl = document.createElement("a");
    Object.defineProperty(linkEl, "offsetLeft", { value: link.offsetLeft });
    Object.defineProperty(linkEl, "offsetWidth", { value: link.offsetWidth });
    return { navEl, linkEl };
  }

  it("scrolls right just far enough when the link starts past the right edge", () => {
    const { navEl, linkEl } = geometry(
      { scrollLeft: 0, clientWidth: 300 },
      { offsetLeft: 420, offsetWidth: 80 },
    );
    revealActiveLink(navEl, linkEl);
    // Right edge of the link (500) plus the 8px margin, minus the box width.
    expect(navEl.scrollLeft).toBe(208);
  });

  it("scrolls back left when the link is hidden past the left edge", () => {
    const { navEl, linkEl } = geometry(
      { scrollLeft: 200, clientWidth: 300 },
      { offsetLeft: 8, offsetWidth: 80 },
    );
    revealActiveLink(navEl, linkEl);
    expect(navEl.scrollLeft).toBe(0);
  });

  it("leaves the strip alone when the link already fits", () => {
    const { navEl, linkEl } = geometry(
      { scrollLeft: 0, clientWidth: 300 },
      { offsetLeft: 100, offsetWidth: 80 },
    );
    revealActiveLink(navEl, linkEl);
    expect(navEl.scrollLeft).toBe(0);
  });

  it("runs on render: the strip is scrolled to the current section", () => {
    vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.getAttribute("aria-current") === "page" ? 900 : 0;
      },
    );
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(80);
    const scrollTo = vi.spyOn(Element.prototype, "scrollLeft", "set");

    render(<AdminNavView active="careers" />);

    // jsdom's strip is 0px wide: the link's right edge (980) + 8px margin.
    expect(scrollTo).toHaveBeenCalledWith(988);
  });

  it("does not touch the strip when no section is current", () => {
    const scrollTo = vi.spyOn(Element.prototype, "scrollLeft", "set");
    render(<AdminNavView active={null} />);
    expect(scrollTo).not.toHaveBeenCalled();
  });
});
