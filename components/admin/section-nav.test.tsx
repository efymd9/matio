/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { SectionNav } from "./section-nav";

afterEach(cleanup);

describe("SectionNav", () => {
  it("is a named landmark of in-page links, in the order given", () => {
    render(
      <SectionNav
        label="Разделы страницы сериала"
        sections={[
          { id: "episodes", label: "Эпизоды" },
          { id: "details", label: "Основное" },
          { id: "cast", label: "Актёры" },
        ]}
      />,
    );

    const nav = screen.getByRole("navigation", { name: "Разделы страницы сериала" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Эпизоды", "#episodes"],
      ["Основное", "#details"],
      ["Актёры", "#cast"],
    ]);
  });

  it("gives every link a visible focus ring and a 32px hit area", () => {
    render(<SectionNav label="x" sections={[{ id: "a", label: "A" }]} />);
    const link = screen.getByRole("link", { name: "A" });
    expect(link.className).toContain("focus-visible:ring-2");
    expect(link.className).toContain("h-8");
  });
});
