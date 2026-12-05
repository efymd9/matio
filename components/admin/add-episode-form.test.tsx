/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

// The season page's "new episode" form (#512): the number it starts with,
// which of its two buttons sends the admin where, and what comes back.
vi.mock("@/lib/i18n/admin-client", async () => {
  const { ru } = await import("@/lib/i18n/admin-dictionaries");
  return { useAdminT: () => ru };
});

import type { AdminFormState } from "@/app/admin/actions";
import { ru } from "@/lib/i18n/admin-dictionaries";
import { AddEpisodeForm } from "./add-episode-form";

const ts = ru.season;
const action = vi.fn<(prev: AdminFormState, formData: FormData) => Promise<AdminFormState>>();

function form(nextNumber = 4) {
  return <AddEpisodeForm action={action} nextNumber={nextNumber} branchFloor={900} />;
}

const number = () => screen.getByLabelText(new RegExp(`^${ts.fieldNumber}`)) as HTMLInputElement;
const title = () => screen.getByLabelText(new RegExp(`^${ts.fieldTitle}`)) as HTMLInputElement;
const description = () => screen.getByLabelText(ts.fieldDescription) as HTMLTextAreaElement;
const openButton = () => screen.getByRole("button", { name: ts.addAndUpload });
const stayButton = () => screen.getByRole("button", { name: ts.addAnother });

async function press(button: HTMLElement) {
  await act(async () => {
    fireEvent.click(button);
  });
  return action.mock.calls.at(-1)![1];
}

beforeEach(() => {
  action.mockReset().mockResolvedValue({ status: "ok" });
});
afterEach(cleanup);

describe("AddEpisodeForm", () => {
  it("starts the number at the next free one", () => {
    // It used to start empty: the admin read the last number off the list
    // and typed the next by hand.
    render(form(4));
    expect(number().value).toBe("4");
  });

  it("says where branch numbering starts, right where the number is typed", () => {
    render(form());
    expect(screen.getByText(ts.numberHint(900))).toBeTruthy();
  });

  it("the main button sends the fields and asks to OPEN the new episode", async () => {
    render(form(4));
    fireEvent.input(title(), { target: { value: "The Oath" } });
    fireEvent.input(description(), { target: { value: "Opening." } });

    const fd = await press(openButton());

    expect(action).toHaveBeenCalledTimes(1);
    expect(fd.get("number")).toBe("4");
    expect(fd.get("title")).toBe("The Oath");
    expect(fd.get("description")).toBe("Opening.");
    expect(fd.get("after")).toBe("open");
  });

  it("the second button asks to STAY — a run of episodes without a round-trip each", async () => {
    render(form());
    fireEvent.input(title(), { target: { value: "The Oath" } });

    const fd = await press(stayButton());

    expect(fd.get("after")).toBe("stay");
  });

  it("puts the main button first in the form, so Enter in a field does the main thing", () => {
    // A form's implicit submission goes through its FIRST submit button.
    render(form());
    const submits = [...document.querySelectorAll('button[type="submit"]')];
    expect(submits[0]).toBe(openButton());
    expect(submits[1]).toBe(stayButton());
  });

  it("after 'add and stay': says so, clears the text and offers the NEXT number", async () => {
    const view = render(form(4));
    fireEvent.input(title(), { target: { value: "The Oath" } });
    fireEvent.input(description(), { target: { value: "Opening." } });
    await press(stayButton());
    // The page revalidates and hands over the new next number.
    view.rerender(form(5));

    expect(screen.getByRole("status")).toHaveTextContent(ts.addedStay);
    expect(title().value).toBe("");
    expect(description().value).toBe("");
    expect(number().value).toBe("5");
  });

  it("takes «добавлен» back as soon as the admin types the next episode", async () => {
    render(form());
    fireEvent.input(title(), { target: { value: "The Oath" } });
    await press(stayButton());
    expect(screen.getByRole("status")).toBeTruthy();

    fireEvent.input(title(), { target: { value: "T" } });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows a taken number inline and keeps what was typed", async () => {
    action.mockResolvedValue({ status: "error", code: "episode_number_taken" });
    render(form(4));
    fireEvent.input(title(), { target: { value: "The Oath" } });
    fireEvent.input(number(), { target: { value: "2" } });

    await press(openButton());

    expect(screen.getByRole("alert")).toHaveTextContent(ru.formErrors.episodeNumberTaken);
    expect(title().value).toBe("The Oath");
    expect(number().value).toBe("2");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("locks the form and shows the spinner on the button that was pressed", async () => {
    let finish: (state: AdminFormState) => void = () => {};
    action.mockImplementation(
      () => new Promise<AdminFormState>((resolve) => (finish = resolve)),
    );
    render(form());
    fireEvent.input(title(), { target: { value: "The Oath" } });

    await press(stayButton());

    // A second submit would race the first and come back as "number taken"
    // for the row it just inserted.
    expect(title().closest("fieldset")).toBeDisabled();
    const [first, second] = [...document.querySelectorAll('button[type="submit"]')];
    expect(second).toHaveAttribute("aria-busy", "true");
    expect(second).toHaveTextContent(ts.addPending);
    expect(first).toHaveAttribute("aria-busy", "false");
    expect(first).toHaveTextContent(ts.addAndUpload);

    await act(async () => finish({ status: "ok" }));
    expect(title().closest("fieldset")).not.toBeDisabled();
  });

  it("puts the spinner on the main button when that one was pressed", async () => {
    let finish: (state: AdminFormState) => void = () => {};
    action.mockImplementation(
      () => new Promise<AdminFormState>((resolve) => (finish = resolve)),
    );
    render(form());
    fireEvent.input(title(), { target: { value: "The Oath" } });

    await press(openButton());

    const [first, second] = [...document.querySelectorAll('button[type="submit"]')];
    expect(first).toHaveAttribute("aria-busy", "true");
    expect(first).toHaveTextContent(ts.addPending);
    expect(second).toHaveTextContent(ts.addAnother);
    await act(async () => finish({ status: "idle" }));
  });

  it("bounds the number in the browser to what the server accepts", () => {
    render(form());
    expect(number()).toHaveAttribute("min", "1");
    expect(number()).toHaveAttribute("max", "9999");
    expect(number()).toBeRequired();
  });
});
