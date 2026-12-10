/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { en } from "@/lib/i18n/dictionaries";
import { isNextLink, prefetchOf } from "@/tools/test/next-link-probe";

// `prefetch={false}` leaves no trace in the HTML — the probe records it.
vi.mock("next/link", async () => await import("@/tools/test/next-link-probe"));

// Mutable so a test can put the header on another route (#297); reset to
// "/" after each test.
const nav = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));

import { SiteHeader } from "./site-header";

// The language switcher is gone with Spanish (#445): no trigger, no EN · ES
// group, no link under /es — on any route. Its labels are spelled out here:
// the dictionary section they came from went with the app's switcher (#447).
function expectNoLanguageSwitcher(container: HTMLElement) {
  expect(screen.queryByRole("button", { name: "Switch language" })).toBeNull();
  expect(screen.queryByRole("group", { name: "Language" })).toBeNull();
  expect(container.querySelector("[hreflang]")).toBeNull();
  for (const a of container.querySelectorAll("a")) {
    expect(a.getAttribute("href") ?? "").not.toMatch(/^\/es(?:\/|$)/);
  }
}

afterEach(() => {
  cleanup();
  nav.pathname = "/";
});

describe("SiteHeader — no Subscribe link (#549)", () => {
  // Owner, 10.12.2026: everything about the subscription sits behind the
  // profile icon (the account menu's "Manage subscription"); the header nav
  // carries no way to /subscribe — on a wide screen or in the phone menu.
  const SUBSCRIBE = /subscribe/i;

  it("desktop nav: Browse, About, Press — and nothing that leads to /subscribe", () => {
    const { container } = render(<SiteHeader authSlot={null} />);

    const inlineNav = screen.getByRole("navigation");
    expect([...inlineNav.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual([
      "/",
      "/about",
      "/press",
    ]);
    expect(screen.queryByRole("link", { name: SUBSCRIBE })).toBeNull();
    expect(container.querySelector('a[href^="/subscribe"]')).toBeNull();
  });

  it("phone menu: the same three items, no Subscribe", () => {
    // The popup is portaled and exists only while open.
    render(<SiteHeader authSlot={null} />);
    fireEvent.click(screen.getByRole("button", { name: en.header.menuAria }));

    expect(
      screen.getAllByRole("menuitem").map((item) => item.getAttribute("href")),
    ).toEqual(["/", "/about", "/press"]);
    expect(screen.queryByRole("menuitem", { name: SUBSCRIBE })).toBeNull();
    expect(document.querySelector('a[href^="/subscribe"]')).toBeNull();
  });

  it("keeps the account slot — the profile menu is where the subscription lives", () => {
    render(<SiteHeader authSlot={<button type="button">account-slot</button>} />);
    expect(screen.getByRole("button", { name: "account-slot" })).toBeTruthy();
  });

  it("the nav links stay next/link with its default prefetch", () => {
    render(<SiteHeader authSlot={null} />);
    fireEvent.click(screen.getByRole("button", { name: en.header.menuAria }));

    const about = [
      screen.getByRole("link", { name: en.footer.about }),
      screen.getByRole("menuitem", { name: en.footer.about }),
    ];
    for (const a of about) {
      expect(a.getAttribute("href")).toBe("/about");
      expect(isNextLink(a)).toBe(true);
      expect(prefetchOf(a)).toBe("default");
    }
  });
});

describe("SiteHeader — the trimmed header on the /ideas landing (#297)", () => {
  // Every exit from a half-written story loses the draft, so the landing's
  // header is the logo — nothing else (the EN · ES toggle it also carried
  // left with Spanish, #445).

  it("/ideas: the logo alone — no nav, no account slot, no menu, no language switcher", () => {
    nav.pathname = "/ideas";
    const { container } = render(
      <SiteHeader
        authSlot={<button type="button">account-slot</button>}
      />,
    );

    expect(screen.getByRole("link", { name: en.header.home })).toBeTruthy();
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.queryByRole("button", { name: "account-slot" })).toBeNull();
    expect(screen.queryByRole("button", { name: en.header.menuAria })).toBeNull();
    expectNoLanguageSwitcher(container);
  });

  it("/careers (#376): the same trimmed header — a half-written application loses its draft too", () => {
    nav.pathname = "/careers";
    render(
      <SiteHeader
        authSlot={<button type="button">account-slot</button>}
      />,
    );

    expect(screen.getByRole("link", { name: en.header.home })).toBeTruthy();
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.queryByRole("button", { name: "account-slot" })).toBeNull();
    const header = screen.getByRole("banner");
    expect(header.classList.contains("absolute")).toBe(true);
    expect(header.classList.contains("fixed")).toBe(false);
  });

  describe("scrolling (#362): the /ideas header scrolls away, the rest stay pinned", () => {
    // jsdom has no layout, so the positioning scheme IS the observable: an
    // absolute header travels up with the page, a fixed one stays put — and
    // only a fixed one ever turns into the frosted bar.
    const scrollTo = (y: number) => {
      Object.defineProperty(window, "scrollY", { value: y, configurable: true });
      fireEvent.scroll(window);
    };
    afterEach(() => scrollTo(0));

    it("/ideas: absolute, not fixed, and no frosted bar after a scroll", () => {
      nav.pathname = "/ideas";
      scrollTo(400);
      render(<SiteHeader authSlot={null} />);

      const header = screen.getByRole("banner");
      expect(header.classList.contains("absolute")).toBe(true);
      expect(header.classList.contains("fixed")).toBe(false);
      expect(header.classList.contains("bg-espresso/85")).toBe(false);
      expect(header.classList.contains("backdrop-blur-xl")).toBe(false);
      // Still the top-of-page scrim, so the logo reads over the hero.
      expect(header.classList.contains("bg-gradient-to-b")).toBe(true);
    });

    it("/about: fixed, and frosted once the page scrolls", () => {
      nav.pathname = "/about";
      render(<SiteHeader authSlot={null} />);
      const header = screen.getByRole("banner");
      expect(header.classList.contains("fixed")).toBe(true);
      expect(header.classList.contains("bg-espresso/85")).toBe(false);

      scrollTo(400);
      expect(header.classList.contains("fixed")).toBe(true);
      expect(header.classList.contains("bg-espresso/85")).toBe(true);
      expect(header.classList.contains("backdrop-blur-xl")).toBe(true);
    });
  });

  it("/about keeps the full header — without a language switcher (#445)", () => {
    nav.pathname = "/about";
    const { container } = render(
      <SiteHeader
        authSlot={<button type="button">account-slot</button>}
      />,
    );

    expect(screen.getByRole("navigation")).toBeTruthy();
    expect(screen.getByRole("button", { name: "account-slot" })).toBeTruthy();
    expect(screen.getByRole("button", { name: en.header.menuAria })).toBeTruthy();
    expectNoLanguageSwitcher(container);
  });
});
