import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, within } from "storybook/test";

import { AdminLocaleProvider } from "@/lib/i18n/admin-client";
import { ru } from "@/lib/i18n/admin-dictionaries";
import { CopyButton } from "./copy-button";

// The tracked-link copy button (#512). Whether a click copies depends on the
// browser's clipboard permission, so the play only pins what is always
// true: the button names the link it copies, and the live region that
// announces "Copied" is there and silent until something is copied. The
// copied / failed states are pinned in copy-button.test.tsx.

const meta = {
  title: "Admin/Copy button",
  component: CopyButton,
  parameters: { nextjs: { appDirectory: true } },
  decorators: [
    (Story) => (
      <AdminLocaleProvider locale="ru">
        <div className="scheme-dark p-6">
          <Story />
        </div>
      </AdminLocaleProvider>
    ),
  ],
  args: {
    value: "https://matio.tv/watch/test-show?utm_source=ig&utm_medium=social&utm_campaign=test",
    name: "Тестовый рил",
  },
} satisfies Meta<typeof CopyButton>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Idle: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("button", { name: ru.links.copyAria("Тестовый рил") })).toBeVisible();
    await expect(canvas.getByRole("status").textContent).toBe("");
  },
};
