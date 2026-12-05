/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { ru } from "@/lib/i18n/admin-dictionaries";
import { adminButton } from "./ui";
import { FormSubmitButton } from "./form-submit-button";

// The admin's submit button. It reads two pending sources on its own — a
// <form action> through useFormStatus, TypedActionForm through its context
// (covered in typed-action-form.test.tsx) — and since #512 a third, the
// `pending` prop, for a form that owns its own useActionState and so is
// invisible to both.

afterEach(cleanup);

describe("FormSubmitButton", () => {
  it("is an enabled submit button with its label and icon when idle", () => {
    const { container } = render(<FormSubmitButton icon="plus">Добавить сезон</FormSubmitButton>);
    const button = screen.getByRole("button", { name: "Добавить сезон" });
    expect(button).toHaveAttribute("type", "submit");
    expect(button).toBeEnabled();
    expect(button).not.toHaveAttribute("aria-busy", "true");
    expect(container.querySelector("svg")).not.toBeNull();
  });

  it("`pending` disables it and shows the pending label instead of the label", () => {
    render(
      <FormSubmitButton pending pendingLabel="Отправка…">
        Отправить напоминания
      </FormSubmitButton>,
    );
    const button = screen.getByRole("button");
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(button).toHaveTextContent("Отправка…");
    expect(button).not.toHaveTextContent("Отправить напоминания");
  });

  it("falls back to the dictionary's «Saving…» when no pending label is given", () => {
    render(<FormSubmitButton pending>Сохранить</FormSubmitButton>);
    expect(screen.getByRole("button")).toHaveTextContent(ru.formSubmit.savingDefault);
  });

  it("is the gold primary button by default, at the medium size", () => {
    render(<FormSubmitButton>Сохранить</FormSubmitButton>);
    expect(screen.getByRole("button").className).toBe(
      adminButton({ variant: "primary", size: "md" }),
    );
  });

  it("passes variant and size through to the button's class", () => {
    render(
      <FormSubmitButton variant="secondary" size="sm">
        Сохранить
      </FormSubmitButton>,
    );
    expect(screen.getByRole("button").className).toBe(
      adminButton({ variant: "secondary", size: "sm" }),
    );
  });

  it("in a plain <form action>, it is busy while the action runs", async () => {
    let release: () => void = () => {};
    const action = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      });
    render(
      <form action={action}>
        <FormSubmitButton pendingLabel="Создаём…">Создать</FormSubmitButton>
      </form>,
    );
    const button = screen.getByRole("button");

    await act(async () => {
      fireEvent.click(button);
    });
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent("Создаём…");

    await act(async () => {
      release();
    });
    expect(button).toBeEnabled();
    expect(button).toHaveTextContent("Создать");
  });
});
