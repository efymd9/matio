import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, userEvent, within } from "storybook/test";

import type { AdminFormState } from "@/app/admin/actions";
import { AdminLocaleProvider } from "@/lib/i18n/admin-client";
import { ru } from "@/lib/i18n/admin-dictionaries";
import { ForkPanel, type ForkPanelOption } from "./fork-panel";

// The "Branching" panel of the episode page (#512). The save action is a
// stand-in — it records what was sent and answers; no story writes a fork.

const tf = ru.fork;

const save = fn(async (): Promise<AdminFormState> => ({ status: "ok" }));

// The episode under edit is "self". Two of the others are its branches.
const OPTIONS: ForkPanelOption[] = [
  { id: "ep-1", number: 1, title: "Тестовая завязка", status: "ready", branchOfEpisodeId: null },
  { id: "b-1", number: 901, title: "Тестовый поцелуй", status: "ready", branchOfEpisodeId: "self" },
  { id: "b-2", number: 902, title: "Тестовое объятие", status: "ready", branchOfEpisodeId: "self" },
  { id: "b-3", number: 903, title: "Тестовая прогулка", status: "processing", branchOfEpisodeId: "self" },
  { id: "ep-3", number: 3, title: "Тестовая развязка", status: "ready", branchOfEpisodeId: null },
];

const meta = {
  title: "Admin/Fork panel",
  component: ForkPanel,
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
  args: {
    episodeId: "self",
    action: save,
    options: OPTIONS,
    values: {
      branchOfEpisodeId: null,
      forkPromptEn: "Kiss or hug?",
      forkPromptEs: "¿Beso o abrazo?",
      forkWindowSeconds: 12,
      choices: [
        { toEpisodeId: "b-1", labelEn: "Kiss", labelEs: "Beso", isDefault: false },
        { toEpisodeId: "b-2", labelEn: "Hug", labelEs: "Abrazo", isDefault: true },
      ],
    },
  },
  beforeEach: () => {
    save.mockClear();
  },
} satisfies Meta<typeof ForkPanel>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A saved fork. The closed selects name episodes — never an id. */
export const Fork: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByRole("combobox", { name: tf.branchOfLabel }),
    ).toHaveTextContent(tf.branchOfNone);
    await expect(
      canvas.getByRole("combobox", { name: `${tf.choiceN(1)} · ${tf.target}` }),
    ).toHaveTextContent("E901 · Тестовый поцелуй");
    await expect(canvas.getByTestId("fork-preview")).toHaveTextContent("Kiss or hug?");
  },
};

/** Almost every episode: no branch, no fork — one line and a button. */
export const NoBranching: Story = {
  args: {
    values: {
      branchOfEpisodeId: null,
      forkPromptEn: "",
      forkPromptEs: "",
      forkWindowSeconds: 10,
      choices: [],
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(tf.collapsedHint)).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: tf.openPanel }));
    await expect(canvas.getByTestId("fork-preview")).toHaveTextContent(tf.previewLinear);
  },
};

/** One option and no question: the episode leads on without asking. */
export const SilentTransition: Story = {
  args: {
    values: {
      branchOfEpisodeId: "ep-1",
      forkPromptEn: "",
      forkPromptEs: "",
      forkWindowSeconds: 10,
      choices: [{ toEpisodeId: "ep-3", labelEn: "", labelEs: "", isDefault: false }],
    },
  },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByTestId("fork-preview")).toHaveTextContent(
      tf.previewAuto("E3 · Тестовая развязка"),
    );
  },
};

/** Removing an option writes nothing: the panel says it holds unsaved changes. */
export const UnsavedChanges: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: tf.removeChoiceAria(1) }));
    await expect(canvas.getByText(tf.unsaved)).toBeVisible();
    await expect(save).not.toHaveBeenCalled();
  },
};

/** After a save. */
export const Saved: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: tf.save }));
    await expect(await canvas.findByText(tf.saved)).toBeVisible();
  },
};

/** The server refuses the fork: its reason, inline, with everything typed kept. */
export const Refused: Story = {
  args: {
    action: fn(
      async (): Promise<AdminFormState> => ({
        status: "error",
        code: "choice_target_not_ready",
      }),
    ),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: tf.save }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      ru.formErrors.choiceTargetNotReady,
    );
    await expect(canvas.getByLabelText(tf.promptEn)).toHaveValue("Kiss or hug?");
  },
};
