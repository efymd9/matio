import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, within } from "storybook/test";

import { AdminLocaleProvider } from "@/lib/i18n/admin-client";
import { ru } from "@/lib/i18n/admin-dictionaries";
import { AdminPageSkeleton } from "./page-skeleton";

// What an admin route shows while its server component reads the database
// (#512): the list shape (a section) and the detail shape (a show, a season).

const meta = {
  title: "Admin/Page skeleton",
  component: AdminPageSkeleton,
  parameters: { nextjs: { appDirectory: true } },
  decorators: [
    (Story) => (
      <AdminLocaleProvider locale="ru">
        <div className="scheme-dark max-w-7xl">
          <Story />
        </div>
      </AdminLocaleProvider>
    ),
  ],
} satisfies Meta<typeof AdminPageSkeleton>;

export default meta;
type Story = StoryObj<typeof meta>;

function announces(variant: "list" | "detail"): Story["play"] {
  return async ({ canvasElement }) => {
    const status = within(canvasElement).getByRole("status");
    await expect(status).toHaveAttribute("aria-busy", "true");
    await expect(status).toHaveAttribute("data-variant", variant);
    await expect(status).toHaveTextContent(ru.adminUi.loading);
  };
}

export const List: Story = { args: { variant: "list" }, play: announces("list") };

export const Detail: Story = { args: { variant: "detail" }, play: announces("detail") };
