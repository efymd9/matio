import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, screen, userEvent, within } from "storybook/test";

import { AdminLocaleProvider } from "@/lib/i18n/admin-client";
import { ru } from "@/lib/i18n/admin-dictionaries";
import { RecordDeleteForm, type DeleteRecordState } from "./record-delete-form";

// The delete of a story idea or a job application (#512): the dialog names
// the record, and a failed delete is said inline. The action is a stand-in.

const failed = fn(async (): Promise<DeleteRecordState> => ({ ok: false, error: "failed" }));

const meta = {
  title: "Admin/Record delete",
  component: RecordDeleteForm,
  parameters: { nextjs: { appDirectory: true } },
  decorators: [
    (Story) => (
      <AdminLocaleProvider locale="ru">
        <div className="scheme-dark flex justify-end p-6">
          <Story />
        </div>
      </AdminLocaleProvider>
    ),
  ],
  args: {
    action: fn(async (): Promise<DeleteRecordState> => ({ ok: true })),
    label: ru.ideasList.delete,
    confirm: ru.ideasList.deleteConfirm("Последнее письмо"),
    failed: ru.ideasList.deleteFailed,
    context: "Последнее письмо",
  },
} satisfies Meta<typeof RecordDeleteForm>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {
  play: async ({ canvasElement }) => {
    // A real browser puts a space between the visible word and the hidden
    // «: <record>» tail (the tail is absolutely positioned), jsdom does not.
    const button = within(canvasElement).getByRole("button", { name: /Последнее письмо/ });
    await expect(button).toBeVisible();
    await expect(button).toHaveTextContent(`${ru.ideasList.delete}: Последнее письмо`);
  },
};

export const Failure: Story = {
  args: { action: failed },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: /Последнее письмо/ }));
    const dialog = await screen.findByRole("alertdialog");
    await expect(dialog).toHaveTextContent(ru.ideasList.deleteConfirm("Последнее письмо"));
    await userEvent.click(within(dialog).getByRole("button", { name: ru.confirm.confirmDelete }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(ru.ideasList.deleteFailed);
  },
};
