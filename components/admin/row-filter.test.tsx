/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { ru } from "@/lib/i18n/admin-dictionaries";
import { FilterItem, RowFilter, matchesQuery } from "./row-filter";

// The admin lists' in-page search (#512). The contract that matters most is
// the one nothing on screen shows: the query never leaves the component —
// no URL, no form field name, no browser autocomplete history. Fixtures are
// obviously fake.

afterEach(cleanup);

describe("matchesQuery", () => {
  it("every word must appear, in any order, ignoring case, accents and extra spaces", () => {
    const text = "José Example · Test Show · test.person@example.invalid";
    expect(matchesQuery(text, "jose")).toBe(true);
    expect(matchesQuery(text, "  SHOW   josé ")).toBe(true);
    expect(matchesQuery(text, "example.invalid")).toBe(true);
    expect(matchesQuery(text, "jose missing")).toBe(false);
  });

  it("folds ё to е, so a Russian name is found either way", () => {
    expect(matchesQuery("Пётр Тестов", "петр")).toBe(true);
    expect(matchesQuery("Петр Тестов", "пётр")).toBe(true);
  });

  it("an empty or blank query matches everything", () => {
    expect(matchesQuery("anything", "")).toBe(true);
    expect(matchesQuery("anything", "   ")).toBe(true);
  });
});

const ITEMS = [
  { id: "a", text: "Alpha Tester alpha@example.invalid" },
  { id: "b", text: "Beta Tester beta@example.invalid" },
  { id: "c", text: "Gamma Person gamma@example.invalid" },
];

function setup() {
  render(
    <RowFilter
      items={ITEMS}
      label="Search rows"
      placeholder="Name or email"
      emptyLabel="Nothing matches"
    >
      <ul>
        {ITEMS.map((i) => (
          <FilterItem key={i.id} id={i.id}>
            {i.text}
          </FilterItem>
        ))}
      </ul>
    </RowFilter>,
  );
  const input = screen.getByLabelText("Search rows") as HTMLInputElement;
  const row = (id: string) =>
    screen.getByText(ITEMS.find((i) => i.id === id)!.text).closest("li")!;
  return { input, row };
}

describe("RowFilter", () => {
  it("shows every row and no count until something is typed", () => {
    const { row } = setup();
    expect(["a", "b", "c"].map((id) => row(id).hidden)).toEqual([false, false, false]);
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("hides the rows that do not match and says how many do", () => {
    const { input, row } = setup();

    fireEvent.change(input, { target: { value: "tester" } });

    expect(["a", "b", "c"].map((id) => row(id).hidden)).toEqual([false, false, true]);
    expect(screen.getByRole("status").textContent).toBe(ru.rowFilter.count(2, 3));
    expect(screen.queryByText("Nothing matches")).toBeNull();
  });

  it("with no match, says so and hides the list's frame", () => {
    const { input } = setup();

    fireEvent.change(input, { target: { value: "zzz" } });

    expect(screen.getByText("Nothing matches")).toBeTruthy();
    expect(screen.getByRole("list", { hidden: true }).parentElement!.hidden).toBe(true);
    expect(screen.getByRole("status").textContent).toBe(ru.rowFilter.count(0, 3));
  });

  it("clearing the query brings every row back", () => {
    const { input, row } = setup();

    fireEvent.change(input, { target: { value: "gamma" } });
    fireEvent.change(input, { target: { value: "" } });

    expect(["a", "b", "c"].map((id) => row(id).hidden)).toEqual([false, false, false]);
  });

  it("the query stays in the browser: no field name, no autocomplete, no URL change", () => {
    const { input } = setup();
    const before = window.location.href;

    fireEvent.change(input, { target: { value: "alpha@example.invalid" } });

    expect(input.getAttribute("name")).toBeNull();
    expect(input.getAttribute("autocomplete")).toBe("off");
    expect(input.type).toBe("search");
    expect(window.location.href).toBe(before);
  });
});
