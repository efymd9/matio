/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { DateRangeInputs, rangeDraftReady } from "./date-range-inputs";

afterEach(cleanup);

// The custom range used to navigate on every input event — a half-typed
// year went to the server and every block re-queried per keystroke. Now the
// dates are a draft applied once, by the button or Enter.

const LABELS = { from: "Дата начала", to: "Дата окончания", apply: "Применить" };

function setup(onApply = vi.fn()) {
  render(
    <DateRangeInputs
      from="2026-11-01"
      to="2026-11-30"
      labels={LABELS}
      onApply={onApply}
      inputClassName="x"
    />,
  );
  return {
    onApply,
    from: screen.getByLabelText(LABELS.from) as HTMLInputElement,
    to: screen.getByLabelText(LABELS.to) as HTMLInputElement,
    apply: screen.getByRole("button", { name: LABELS.apply }),
  };
}

describe("rangeDraftReady", () => {
  it("needs two complete dates and a change", () => {
    const applied = { from: "2026-11-01", to: "2026-11-30" };
    expect(rangeDraftReady(applied, applied)).toBe(false);
    expect(rangeDraftReady({ from: "2026-10-01", to: "2026-11-30" }, applied)).toBe(true);
    expect(rangeDraftReady({ from: "", to: "2026-11-30" }, applied)).toBe(false);
    expect(rangeDraftReady({ from: "2026-10-0", to: "2026-11-30" }, applied)).toBe(false);
  });
});

describe("DateRangeInputs", () => {
  it("does not apply anything while dates are being typed", () => {
    const { from, onApply, apply } = setup();
    expect(apply).toBeDisabled();
    fireEvent.change(from, { target: { value: "0002-11-01" } });
    fireEvent.change(from, { target: { value: "0020-11-01" } });
    fireEvent.change(from, { target: { value: "2025-11-01" } });
    expect(onApply).not.toHaveBeenCalled();
    expect(apply).toBeEnabled();
  });

  it("applies the draft once, with the Apply button", () => {
    const { from, to, onApply, apply } = setup();
    fireEvent.change(from, { target: { value: "2025-11-01" } });
    fireEvent.change(to, { target: { value: "2025-12-01" } });
    fireEvent.click(apply);
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply).toHaveBeenCalledWith("2025-11-01", "2025-12-01");
  });

  it("applies on Enter (form submit) too, and never an unchanged range", () => {
    const { from, onApply } = setup();
    fireEvent.submit(from.form!);
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.change(from, { target: { value: "2026-10-15" } });
    fireEvent.submit(from.form!);
    expect(onApply).toHaveBeenCalledWith("2026-10-15", "2026-11-30");
  });

  it("refuses to apply while a navigation is pending", () => {
    const onApply = vi.fn();
    render(
      <DateRangeInputs
        from="2026-11-01"
        to="2026-11-30"
        labels={LABELS}
        onApply={onApply}
        pending
        inputClassName="x"
      />,
    );
    const from = screen.getByLabelText(LABELS.from) as HTMLInputElement;
    fireEvent.change(from, { target: { value: "2026-10-01" } });
    expect(screen.getByRole("button", { name: LABELS.apply })).toBeDisabled();
    fireEvent.submit(from.form!);
    expect(onApply).not.toHaveBeenCalled();
  });
});
