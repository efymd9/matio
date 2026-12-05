import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, userEvent, within } from "storybook/test";

import type { AdminFormState } from "@/app/admin/actions";
import { AdminLocaleProvider } from "@/lib/i18n/admin-client";
import { ru } from "@/lib/i18n/admin-dictionaries";
import { AddEpisodeForm } from "./add-episode-form";

// The season page's "new episode" form (#512). The action is a stand-in: it
// answers what the real one answers for "add and stay"; the main button's
// real answer is a navigation, which a story has nowhere to go.

const ts = ru.season;

const add = fn(async (): Promise<AdminFormState> => ({ status: "ok" }));

const meta = {
  title: "Admin/Add episode form",
  component: AddEpisodeForm,
  // AdminLocaleProvider calls useRouter — the story needs the App Router mock.
  parameters: { nextjs: { appDirectory: true } },
  decorators: [
    (Story) => (
      <AdminLocaleProvider locale="ru">
        <div className="scheme-dark max-w-4xl p-6">
          <Story />
        </div>
      </AdminLocaleProvider>
    ),
  ],
  args: { action: add, nextNumber: 4, branchFloor: 900 },
  beforeEach: () => {
    add.mockClear();
  },
} satisfies Meta<typeof AddEpisodeForm>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The number starts at the next free one. */
export const Empty: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByLabelText(new RegExp(`^${ts.fieldNumber}`))).toHaveValue(4);
    await expect(canvas.getByRole("button", { name: ts.addAndUpload })).toBeEnabled();
    await expect(canvas.getByRole("button", { name: ts.addAnother })).toBeEnabled();
  },
};

/** "Add and stay": the form clears itself and says the episode is in the list. */
export const AddedAndStayed: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(
      canvas.getByLabelText(new RegExp(`^${ts.fieldTitle}`)),
      "Тестовый эпизод",
    );
    await userEvent.click(canvas.getByRole("button", { name: ts.addAnother }));
    await expect(await canvas.findByRole("status")).toHaveTextContent(ts.addedStay);
    await expect(canvas.getByLabelText(new RegExp(`^${ts.fieldTitle}`))).toHaveValue("");
  },
};

/** The number is taken: said inline, with the typed title kept. */
export const NumberTaken: Story = {
  args: {
    action: fn(
      async (): Promise<AdminFormState> => ({
        status: "error",
        code: "episode_number_taken",
      }),
    ),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(
      canvas.getByLabelText(new RegExp(`^${ts.fieldTitle}`)),
      "Тестовый эпизод",
    );
    await userEvent.click(canvas.getByRole("button", { name: ts.addAndUpload }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      ru.formErrors.episodeNumberTaken,
    );
    await expect(canvas.getByLabelText(new RegExp(`^${ts.fieldTitle}`))).toHaveValue(
      "Тестовый эпизод",
    );
  },
};
