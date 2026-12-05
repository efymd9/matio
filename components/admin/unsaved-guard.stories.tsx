import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";

import { AdminLocaleProvider } from "@/lib/i18n/admin-client";
import { ru } from "@/lib/i18n/admin-dictionaries";
import { UnsavedGuard } from "./unsaved-guard";

// The question a form asks when a link would take the admin away from
// unsaved work (#512). The link here goes nowhere real: the guard holds the
// click, and "leave" calls the stand-in below instead of loading a page.

const navigate = fn();

function Page({ active }: { active: boolean }) {
  return (
    <div className="scheme-dark space-y-4 p-6 text-sm text-cream">
      <UnsavedGuard active={active} navigate={navigate} />
      <p className="text-cream/70">
        {active ? ru.saveBar.unsaved : ru.saveBar.saved}
      </p>
      <a href="/admin" className="font-semibold text-gold underline underline-offset-2">
        {ru.nav.shows}
      </a>
    </div>
  );
}

const meta = {
  title: "Admin/Unsaved guard",
  component: Page,
  // AdminLocaleProvider calls useRouter — the story needs the App Router mock.
  parameters: { nextjs: { appDirectory: true } },
  decorators: [
    (Story) => (
      <AdminLocaleProvider locale="ru">
        <Story />
      </AdminLocaleProvider>
    ),
  ],
  args: { active: true },
  beforeEach: () => {
    navigate.mockClear();
  },
} satisfies Meta<typeof Page>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Asked: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("link", { name: ru.nav.shows }));
    const dialog = await screen.findByRole("alertdialog");
    await expect(dialog).toHaveTextContent(ru.leaveGuard.title);
    await expect(dialog).toHaveTextContent(ru.leaveGuard.message);
    await expect(navigate).not.toHaveBeenCalled();
  },
};

export const Stayed: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("link", { name: ru.nav.shows }));
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: ru.leaveGuard.stay }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await expect(navigate).not.toHaveBeenCalled();
  },
};

export const Left: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("link", { name: ru.nav.shows }));
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: ru.leaveGuard.leave }));
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
    await expect(String(navigate.mock.calls[0][0])).toMatch(/\/admin$/);
  },
};
