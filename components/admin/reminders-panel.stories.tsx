import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, screen, userEvent, within } from "storybook/test";

import { AdminLocaleProvider } from "@/lib/i18n/admin-client";
import { ru } from "@/lib/i18n/admin-dictionaries";
import type { SendRemindersState } from "@/app/admin/reminder-actions";
import { RemindersPanel } from "./reminders-panel";

// The "Episode reminders" panel (#512): what the admin is shown before one
// press sends an email to everyone waiting. The action is a stand-in — no
// email leaves a story.

const tr = ru.reminders;
const send = fn(
  async (): Promise<SendRemindersState> => ({ status: "ok", sent: 28, rejected: 2 }),
);

const meta = {
  title: "Admin/Reminders panel",
  component: RemindersPanel,
  parameters: { nextjs: { appDirectory: true } },
  decorators: [
    (Story) => (
      <AdminLocaleProvider locale="ru">
        <div className="scheme-dark max-w-2xl p-6">
          <Story />
        </div>
      </AdminLocaleProvider>
    ),
  ],
  args: {
    action: send,
    showId: "show-1",
    showTitle: "Тестовый сериал",
    isPublished: true,
    configured: true,
    pendingCount: 30,
    sentCount: 120,
    episodes: [
      { id: "ep-2", label: "S1 · E2 — Тестовый финал" },
      { id: "ep-1", label: "S1 · E1 — Тестовый пилот" },
    ],
  },
  beforeEach: () => {
    send.mockClear();
  },
} satisfies Meta<typeof RemindersPanel>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ReadyToSend: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByLabelText(tr.episodeLabel)).toHaveValue("ep-2");
    await expect(
      canvas.getByText(tr.summary({ count: 30, episode: "S1 · E2 — Тестовый финал" })),
    ).toBeVisible();
  },
};

/** The confirmation names the show, the episode and the number. */
export const Confirming: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: tr.sendCta }));
    // The dialog is portaled to <body>, outside the canvas.
    const dialog = await screen.findByRole("alertdialog");
    await expect(dialog).toHaveAccessibleName(tr.confirmTitle);
    await expect(dialog).toHaveTextContent("Тестовый сериал");
    await expect(dialog).toHaveTextContent("S1 · E2 — Тестовый финал");
    await expect(send).not.toHaveBeenCalled();
  },
};

/** After a send: how many went out and how many the mail service refused. */
export const Sent: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: tr.sendCta }));
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: tr.confirmCta }));
    const result = await canvas.findByText(new RegExp(tr.sentOk(28)));
    await expect(result).toHaveTextContent(tr.rejected(2));
    await expect(send).toHaveBeenCalledTimes(1);
  },
};

export const NobodyWaiting: Story = {
  args: { pendingCount: 0, sentCount: 150 },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(tr.noPending)).toBeVisible();
    await expect(canvas.queryByRole("button", { name: tr.sendCta })).toBeNull();
  },
};

export const NotPublished: Story = {
  args: { isPublished: false },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(tr.publishFirst)).toBeVisible();
  },
};
