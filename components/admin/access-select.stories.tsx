import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, within } from "storybook/test";

import type { EpisodeAccessResult } from "@/app/admin/actions";
import { AdminLocaleProvider } from "@/lib/i18n/admin-client";
import { ru } from "@/lib/i18n/admin-dictionaries";
import { EpisodeAccessSelect } from "./access-select";

// The "who can watch" select of a season row (#512). The closed trigger is
// what the admin reads nine times out of ten: it shows the tier in words,
// never the raw value. What a pick does — «Сохранено», or the old tier back
// with a reason — is pinned in access-select.test.tsx; the action here is a
// stand-in.

const ta = ru.accessSelect;

const meta = {
  title: "Admin/Access select",
  component: EpisodeAccessSelect,
  // AdminLocaleProvider calls useRouter — the story needs the App Router mock.
  parameters: { nextjs: { appDirectory: true } },
  decorators: [
    (Story) => (
      <AdminLocaleProvider locale="ru">
        <div className="scheme-dark flex max-w-sm justify-end p-6">
          <Story />
        </div>
      </AdminLocaleProvider>
    ),
  ],
  args: {
    value: "subscriber",
    label: ta.rowAria(3),
    onChange: fn(async (): Promise<EpisodeAccessResult> => ({ ok: true })),
  },
} satisfies Meta<typeof EpisodeAccessSelect>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Subscribers: Story = {
  play: async ({ canvasElement }) => {
    await expect(
      within(canvasElement).getByRole("combobox", { name: ta.rowAria(3) }),
    ).toHaveTextContent(ta.subscriber);
  },
};

export const Members: Story = {
  args: { value: "member" },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("combobox")).toHaveTextContent(ta.member);
  },
};

export const Free: Story = {
  args: { value: "free" },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("combobox")).toHaveTextContent(ta.free);
  },
};
