import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, within } from "storybook/test";

import { AdminLocaleProvider } from "@/lib/i18n/admin-client";
import { ru } from "@/lib/i18n/admin-dictionaries";
import { SaveBar } from "./save-bar";

// The sticky save bar of the show and actor forms (#512), one story per
// thing it can say. The bar used to claim «Все изменения сохранены» on a
// blank create form and during a save; the first story is that blank form.

const meta = {
  title: "Admin/Save bar",
  component: SaveBar,
  parameters: { nextjs: { appDirectory: true } },
  decorators: [
    (Story) => (
      <AdminLocaleProvider locale="ru">
        <form className="scheme-dark max-w-4xl pt-24" onSubmit={(e) => e.preventDefault()}>
          <Story />
        </form>
      </AdminLocaleProvider>
    ),
  ],
  args: {
    dirty: false,
    status: "idle",
    pending: false,
    submitLabel: "Сохранить сериал",
    cancelHref: "#back",
  },
} satisfies Meta<typeof SaveBar>;

export default meta;
type Story = StoryObj<typeof meta>;

function says(label: string | null): Story["play"] {
  return async ({ canvasElement }) => {
    const status = within(canvasElement).getByRole("status");
    if (label === null) await expect(status.textContent).toBe("");
    else await expect(status).toHaveTextContent(label);
  };
}

export const BlankCreateForm: Story = {
  args: { submitLabel: "Создать сериал", icon: "plus", cancelHref: undefined },
  play: says(null),
};

export const Unsaved: Story = { args: { dirty: true }, play: says(ru.saveBar.unsaved) };

export const Saving: Story = {
  args: { pending: true, status: "ok" },
  play: async (ctx) => {
    await says(ru.saveBar.saving)!(ctx);
    const button = within(ctx.canvasElement).getByRole("button");
    await expect(button).toBeDisabled();
    await expect(button).toHaveAttribute("aria-busy", "true");
  },
};

export const Saved: Story = { args: { status: "ok" }, play: says(ru.saveBar.saved) };

export const NotSaved: Story = { args: { status: "error" }, play: says(ru.saveBar.notSaved) };

export const Phone: Story = {
  args: { dirty: true },
  globals: { viewport: { value: "mobile", isRotated: false } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("status")).toHaveTextContent(ru.saveBar.unsaved);
    await expect(canvas.getByRole("button", { name: "Сохранить сериал" })).toBeVisible();
    await expect(canvas.getByRole("link", { name: ru.saveBar.cancel })).toBeVisible();
  },
};
