import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";

import { AdminLocaleProvider } from "@/lib/i18n/admin-client";
import { ru } from "@/lib/i18n/admin-dictionaries";
import { ConfirmDeleteButton } from "./confirm-delete-button";

// The gate in front of every destructive admin action (#512) — the dialog
// that replaced window.confirm. The trigger sits in a <form> as it does on
// every admin page; the form's submit is a spy, so "confirm submits, cancel
// does not" is checked here as well as in the unit suite.

const submitted = fn();

const meta = {
  title: "Admin/Confirm delete",
  component: ConfirmDeleteButton,
  parameters: { nextjs: { appDirectory: true } },
  decorators: [
    (Story) => (
      <AdminLocaleProvider locale="ru">
        <form
          className="scheme-dark"
          onSubmit={(e) => {
            e.preventDefault();
            submitted();
          }}
        >
          <Story />
        </form>
      </AdminLocaleProvider>
    ),
  ],
  args: {
    children: "Удалить сезон",
    message:
      "Удалить «Сезон 2» сериала «Алая клятва»?\nВместе с ним удалятся 8 эпизодов и их видео. Это нельзя отменить.",
  },
  beforeEach: () => {
    submitted.mockClear();
  },
} satisfies Meta<typeof ConfirmDeleteButton>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {
  play: async ({ canvasElement }) => {
    const trigger = within(canvasElement).getByRole("button", { name: "Удалить сезон" });
    await expect(trigger).toHaveAttribute("aria-haspopup", "dialog");
    await expect(screen.queryByRole("alertdialog")).toBeNull();
  },
};

export const Open: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Удалить сезон" }));
    // The dialog is portaled to <body>, outside the canvas.
    const dialog = await screen.findByRole("alertdialog");
    await expect(dialog).toHaveAccessibleName(ru.confirm.title);
    await expect(within(dialog).getByText(/Вместе с ним удалятся 8 эпизодов/)).toBeVisible();
    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: ru.confirm.cancel })).toHaveFocus(),
    );
    await expect(submitted).not.toHaveBeenCalled();
  },
};

export const CancelSubmitsNothing: Story = {
  play: async ({ canvasElement }) => {
    const trigger = within(canvasElement).getByRole("button", { name: "Удалить сезон" });
    await userEvent.click(trigger);
    await screen.findByRole("alertdialog");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(trigger).toHaveFocus());
    await expect(submitted).not.toHaveBeenCalled();
  },
};

export const ConfirmSubmitsOnce: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Удалить сезон" }));
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: ru.confirm.confirmDelete }));
    await waitFor(() => expect(submitted).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  },
};

export const CustomCopy: Story = {
  args: {
    children: "В архив",
    title: "Архивировать ссылку?",
    confirmLabel: "В архив",
    message: "Ссылка «tiktok · весна» перестанет считать переходы. Старые переходы останутся в статистике.",
  },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "В архив" }));
    const dialog = await screen.findByRole("alertdialog");
    await expect(dialog).toHaveAccessibleName("Архивировать ссылку?");
  },
};
