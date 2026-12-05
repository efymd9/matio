/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { ru } from "@/lib/i18n/admin-dictionaries";
import { SaveBar, saveBarLabel, type SaveBarStatus } from "./save-bar";

// The sticky save bar of the show and actor forms (#512). The old pasted
// copies said «Все изменения сохранены» on a blank create form and while a
// save was still in flight. The rule now: a save in flight is "saving";
// edits since the last result are "unsaved"; otherwise the last result
// speaks; with no result yet the bar claims nothing.

afterEach(cleanup);

describe("saveBarLabel — the full truth table", () => {
  const STATUSES: SaveBarStatus[] = ["idle", "ok", "error"];

  it.each(STATUSES.flatMap((status) => [true, false].map((dirty) => [status, dirty] as const)))(
    "pending wins over everything (status %s, dirty %s)",
    (status, dirty) => {
      expect(saveBarLabel({ pending: true, dirty, status })).toBe("saving");
    },
  );

  it.each(STATUSES)("an edit since the last result is unsaved, whatever it was (%s)", (status) => {
    // A stale "saved" — or a stale error — must not outlive the next keystroke.
    expect(saveBarLabel({ pending: false, dirty: true, status })).toBe("unsaved");
  });

  it("a clean form after a failed save says it was not saved", () => {
    expect(saveBarLabel({ pending: false, dirty: false, status: "error" })).toBe("notSaved");
  });

  it("a clean form after a successful save says saved", () => {
    expect(saveBarLabel({ pending: false, dirty: false, status: "ok" })).toBe("saved");
  });

  it("an untouched form that was never saved says nothing — not «saved»", () => {
    expect(saveBarLabel({ pending: false, dirty: false, status: "idle" })).toBeNull();
  });
});

function renderBar(props: Partial<React.ComponentProps<typeof SaveBar>> = {}) {
  return render(
    <form>
      <SaveBar
        dirty={false}
        status="idle"
        pending={false}
        submitLabel="Сохранить сериал"
        {...props}
      />
    </form>,
  );
}

describe("SaveBar", () => {
  it("keeps an empty polite status region mounted on a blank form, so the next label is announced", () => {
    renderBar();
    const region = screen.getByRole("status");
    expect(region).toHaveAttribute("aria-live", "polite");
    expect(region).toHaveTextContent("");
    expect(region).not.toHaveTextContent(ru.saveBar.saved);
  });

  it.each([
    [{ dirty: true }, ru.saveBar.unsaved],
    [{ status: "ok" as const }, ru.saveBar.saved],
    [{ status: "error" as const }, ru.saveBar.notSaved],
    [{ pending: true, status: "ok" as const }, ru.saveBar.saving],
  ])("says the right thing in the status region (%o)", (props, label) => {
    renderBar(props);
    expect(screen.getByRole("status")).toHaveTextContent(label);
  });

  it("the submit button carries the form's own label and submits", () => {
    renderBar();
    const button = screen.getByRole("button", { name: "Сохранить сериал" });
    expect(button).toHaveAttribute("type", "submit");
    expect(button).toBeEnabled();
    expect(button).not.toHaveAttribute("aria-busy", "true");
  });

  it("while saving, the button is disabled, busy and says so", () => {
    renderBar({ pending: true });
    const button = screen.getByRole("button");
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(button).toHaveTextContent(ru.saveBar.saving);
    expect(button).not.toHaveTextContent("Сохранить сериал");
  });

  it("offers a cancel link only when there is somewhere to go back to", () => {
    renderBar({ cancelHref: "/admin/shows/s-1" });
    expect(screen.getByRole("link", { name: ru.saveBar.cancel })).toHaveAttribute(
      "href",
      "/admin/shows/s-1",
    );
    cleanup();
    renderBar();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("stays clear of the iPhone home indicator", () => {
    const { container } = renderBar();
    expect(container.querySelector("form > div")!.className).toContain(
      "env(safe-area-inset-bottom)",
    );
  });
});
