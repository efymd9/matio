/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/i18n/admin-client", async () => {
  const { ru } = await import("@/lib/i18n/admin-dictionaries");
  return { useAdminT: () => ru };
});

import { ru } from "@/lib/i18n/admin-dictionaries";
import { RecordDeleteForm, type DeleteRecordState } from "./record-delete-form";

// The delete of an inbox record (#297, #376, #512): it goes through the
// confirmation dialog, which names the record; the bound action runs only
// after the confirm; a typed failure is said inline instead of the masked
// error page; and while it runs the button is locked.

afterEach(cleanup);

function setup(action: (prev: DeleteRecordState, fd: FormData) => Promise<DeleteRecordState>) {
  render(
    <RecordDeleteForm
      action={action}
      label="Удалить"
      confirm="Удалить идею «Test Title»?"
      failed="Не удалось удалить."
      context="Test Title"
    />,
  );
  return screen.getByRole("button", { name: "Удалить: Test Title" });
}

async function confirmInDialog() {
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog).toHaveTextContent("Удалить идею «Test Title»?");
  await act(async () => {
    fireEvent.click(within(dialog).getByRole("button", { name: ru.confirm.confirmDelete }));
  });
}

describe("RecordDeleteForm", () => {
  it("names the record to a screen reader and runs nothing until confirmed", async () => {
    const action = vi.fn(async (): Promise<DeleteRecordState> => ({ ok: true }));
    const trigger = setup(action);

    fireEvent.click(trigger);
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: ru.confirm.cancel }));

    expect(action).not.toHaveBeenCalled();
  });

  it("runs the action once confirmed, and says nothing on success", async () => {
    const action = vi.fn(async (): Promise<DeleteRecordState> => ({ ok: true }));
    fireEvent.click(setup(action));

    await confirmInDialog();

    expect(action).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a typed failure is said inline", async () => {
    fireEvent.click(setup(async () => ({ ok: false, error: "failed" })));

    await confirmInDialog();

    expect(await screen.findByRole("alert")).toHaveTextContent("Не удалось удалить.");
  });

  it("locks the button with a spinner label while the delete runs", async () => {
    let finish: (s: DeleteRecordState) => void = () => {};
    const action = vi.fn(
      () => new Promise<DeleteRecordState>((resolve) => (finish = resolve)),
    );
    fireEvent.click(setup(action));

    await confirmInDialog();

    const busy = screen.getByRole("button", { name: ru.formSubmit.deletingDefault });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute("aria-busy", "true");
    await act(async () => finish({ ok: true }));
    expect(screen.getByRole("button", { name: "Удалить: Test Title" })).not.toBeDisabled();
  });
});
