/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { en, ru } from "@/lib/i18n/admin-dictionaries";
import type { AdminFormState } from "@/app/admin/actions";

// The gate in front of every destructive admin action (#512): a real dialog
// instead of window.confirm. It is driven here exactly as an admin drives it
// — the real Base UI AlertDialog, no mock — because the contract is about
// the interaction: nothing is submitted until the admin confirms, Escape and
// Cancel submit nothing, confirm submits the host form once, and while the
// action runs the trigger is visibly busy and cannot be pressed again.
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/lib/i18n/admin-actions", () => ({ setAdminLocale: async () => {} }));

import { ConfirmDeleteButton } from "./confirm-delete-button";
import { TypedActionForm } from "./typed-action-form";
import { AdminLocaleProvider } from "@/lib/i18n/admin-client";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const MESSAGE = "Удалить сезон 2?\nВместе с ним удалятся 8 эпизодов.";

function deferred() {
  let release!: () => void;
  const done = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { done, release };
}

function trigger() {
  return screen.getByRole("button", { name: "Удалить сезон" });
}

async function openDialog() {
  await act(async () => {
    fireEvent.click(trigger());
  });
  return screen.findByRole("alertdialog");
}

describe("ConfirmDeleteButton — the dialog", () => {
  it("is closed until pressed, then asks with the message, keeping its line breaks", async () => {
    const action = vi.fn();
    render(
      <form action={action}>
        <ConfirmDeleteButton message={MESSAGE}>Удалить сезон</ConfirmDeleteButton>
      </form>,
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
    // The trigger must never submit the form by itself.
    expect(trigger()).toHaveAttribute("type", "button");

    const dialog = await openDialog();
    expect(dialog).toHaveAccessibleName(ru.confirm.title);
    expect(dialog).toHaveAccessibleDescription(MESSAGE);
    expect(screen.getByText(/Вместе с ним удалятся 8 эпизодов/)).toHaveClass(
      "whitespace-pre-line",
    );
    expect(screen.getByRole("button", { name: ru.confirm.cancel })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: ru.confirm.confirmDelete })).toBeInTheDocument();
    expect(action).not.toHaveBeenCalled();
  });

  it("takes a custom title and confirm label", async () => {
    render(
      <form>
        <ConfirmDeleteButton
          message="Ссылка перестанет считать переходы."
          title="Архивировать ссылку?"
          confirmLabel="В архив"
        >
          Удалить сезон
        </ConfirmDeleteButton>
      </form>,
    );
    const dialog = await openDialog();
    expect(dialog).toHaveAccessibleName("Архивировать ссылку?");
    expect(screen.getByRole("button", { name: "В архив" })).toBeInTheDocument();
  });

  it("speaks the admin's language, not the browser's", async () => {
    render(
      <AdminLocaleProvider locale="en">
        <form>
          <ConfirmDeleteButton message="Delete season 2?">Удалить сезон</ConfirmDeleteButton>
        </form>
      </AdminLocaleProvider>,
    );
    const dialog = await openDialog();
    expect(dialog).toHaveAccessibleName(en.confirm.title);
    expect(screen.getByRole("button", { name: en.confirm.cancel })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: en.confirm.confirmDelete })).toBeInTheDocument();
  });

  // The popup is portaled into <body>, outside the shell's lang; <html> says
  // "en", so without its own lang a screen reader voices «Удалить» in English.
  it.each([
    ["ru", undefined],
    ["en", "en"],
  ] as const)("carries the panel's lang (%s) on the portaled dialog", async (lang, provided) => {
    const form = (
      <form>
        <ConfirmDeleteButton message="x">Удалить сезон</ConfirmDeleteButton>
      </form>
    );
    render(provided ? <AdminLocaleProvider locale={provided}>{form}</AdminLocaleProvider> : form);
    const dialog = await openDialog();
    expect(dialog.closest("[lang]")).toHaveAttribute("lang", lang);
  });

  it("opens with focus on Cancel — Enter on a freshly opened dialog deletes nothing", async () => {
    render(
      <form>
        <ConfirmDeleteButton message={MESSAGE}>Удалить сезон</ConfirmDeleteButton>
      </form>,
    );
    await openDialog();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: ru.confirm.cancel })).toHaveFocus(),
    );
  });

  it("Cancel closes it and submits nothing", async () => {
    const submit = vi.spyOn(HTMLFormElement.prototype, "requestSubmit");
    const action = vi.fn();
    render(
      <form action={action}>
        <ConfirmDeleteButton message={MESSAGE}>Удалить сезон</ConfirmDeleteButton>
      </form>,
    );
    await openDialog();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: ru.confirm.cancel }));
    });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(submit).not.toHaveBeenCalled();
    expect(action).not.toHaveBeenCalled();
  });

  it("Escape cancels too, and focus goes back to the trigger", async () => {
    const submit = vi.spyOn(HTMLFormElement.prototype, "requestSubmit");
    render(
      <form>
        <ConfirmDeleteButton message={MESSAGE}>Удалить сезон</ConfirmDeleteButton>
      </form>,
    );
    trigger().focus();
    const dialog = await openDialog();
    await act(async () => {
      fireEvent.keyDown(dialog, { key: "Escape" });
    });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(submit).not.toHaveBeenCalled();
    await waitFor(() => expect(trigger()).toHaveFocus());
  });
});

describe("ConfirmDeleteButton — confirming", () => {
  it("submits the host form exactly once, and closes", async () => {
    const submit = vi.spyOn(HTMLFormElement.prototype, "requestSubmit");
    const action = vi.fn(async () => {});
    render(
      <form action={action} data-testid="host">
        <input type="hidden" name="id" value="season-2" />
        <ConfirmDeleteButton message={MESSAGE}>Удалить сезон</ConfirmDeleteButton>
      </form>,
    );
    await openDialog();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: ru.confirm.confirmDelete }));
    });

    expect(submit).toHaveBeenCalledTimes(1);
    // On the form the trigger sits in — the dialog itself is portaled out.
    expect(submit.mock.contexts[0]).toBe(screen.getByTestId("host"));
    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect((action.mock.calls[0] as unknown as [FormData])[0].get("id")).toBe("season-2");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("in a plain <form action>: busy, disabled and labelled while the action runs", async () => {
    const gate = deferred();
    const action = vi.fn(() => gate.done);
    render(
      <form action={action}>
        <ConfirmDeleteButton message={MESSAGE} pendingLabel="Удаляем сезон…">
          Удалить сезон
        </ConfirmDeleteButton>
      </form>,
    );
    await openDialog();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: ru.confirm.confirmDelete }));
    });

    const busy = await screen.findByRole("button", { name: "Удаляем сезон…" });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute("aria-busy", "true");
    // A second press cannot reach the action.
    fireEvent.click(busy);
    expect(action).toHaveBeenCalledTimes(1);

    await act(async () => {
      gate.release();
    });
    await waitFor(() => expect(trigger()).toBeEnabled());
    expect(trigger()).not.toHaveAttribute("aria-busy", "true");
  });

  it("in a TypedActionForm: the same busy state, with the default label", async () => {
    let release: (state: AdminFormState) => void = () => {};
    const action = vi.fn(
      () =>
        new Promise<AdminFormState>((resolve) => {
          release = resolve;
        }),
    );
    render(
      <TypedActionForm action={action}>
        <ConfirmDeleteButton message={MESSAGE}>Удалить сезон</ConfirmDeleteButton>
      </TypedActionForm>,
    );
    await openDialog();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: ru.confirm.confirmDelete }));
    });

    const busy = await screen.findByRole("button", { name: ru.formSubmit.deletingDefault });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute("aria-busy", "true");
    expect(action).toHaveBeenCalledTimes(1);

    await act(async () => {
      release({ status: "error", code: "episode_is_choice_target" });
    });
    await waitFor(() => expect(trigger()).toBeEnabled());
    // The typed failure is said inline by the host form.
    expect(screen.getByRole("alert")).toHaveTextContent(
      ru.formErrors.episodeIsChoiceTarget,
    );
  });

  it("when the action fails and the trigger comes back, keyboard focus comes back to it", async () => {
    // The trigger is disabled while the action runs (the fieldset of a
    // TypedActionForm disables it too), so the dialog's own focus return
    // lands on a disabled button and drops to <body>. A keyboard admin who
    // pressed Delete and got an error would have to start from the top of
    // the page.
    let release: (state: AdminFormState) => void = () => {};
    render(
      <TypedActionForm
        action={() =>
          new Promise<AdminFormState>((resolve) => {
            release = resolve;
          })
        }
      >
        <ConfirmDeleteButton message={MESSAGE}>Удалить сезон</ConfirmDeleteButton>
      </TypedActionForm>,
    );
    trigger().focus();
    await openDialog();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: ru.confirm.confirmDelete }));
    });
    const busy = await screen.findByRole("button", { name: ru.formSubmit.deletingDefault });
    // A browser's focus fixup moves focus to <body> the moment the focused
    // control is disabled. jsdom does not (and ignores blur() on a disabled
    // control), so drop focus by hand: focus a throwaway node, remove it.
    expect(busy).toBeDisabled();
    const throwaway = document.body.appendChild(document.createElement("button"));
    throwaway.focus();
    throwaway.remove();
    expect(document.activeElement).toBe(document.body);

    await act(async () => {
      release({ status: "error", code: "episode_is_choice_target" });
    });
    await waitFor(() => expect(trigger()).toHaveFocus());
  });

  it("does not steal focus back if the admin has moved on meanwhile", async () => {
    let release: (state: AdminFormState) => void = () => {};
    render(
      <>
        <input aria-label="elsewhere" />
        <TypedActionForm
          action={() =>
            new Promise<AdminFormState>((resolve) => {
              release = resolve;
            })
          }
        >
          <ConfirmDeleteButton message={MESSAGE}>Удалить сезон</ConfirmDeleteButton>
        </TypedActionForm>
      </>,
    );
    await openDialog();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: ru.confirm.confirmDelete }));
    });
    await screen.findByRole("button", { name: ru.formSubmit.deletingDefault });
    const elsewhere = screen.getByLabelText("elsewhere");
    elsewhere.focus();

    await act(async () => {
      release({ status: "error", code: "episode_is_choice_target" });
    });
    await waitFor(() => expect(trigger()).toBeEnabled());
    expect(elsewhere).toHaveFocus();
  });

  it("the trigger keeps the size it is given", () => {
    render(
      <form>
        <ConfirmDeleteButton message="x" size="md">
          Удалить сезон
        </ConfirmDeleteButton>
      </form>,
    );
    expect(trigger().className).toContain("h-10");
  });
});
