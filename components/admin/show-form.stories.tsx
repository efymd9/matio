import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, userEvent, within } from "storybook/test";

import { AdminLocaleProvider } from "@/lib/i18n/admin-client";
import { ru } from "@/lib/i18n/admin-dictionaries";
import type { AdminFormState } from "@/app/admin/actions";
import { EMPTY_SHOW_FORM, ShowForm, type ShowFormValues } from "./show-form";

// The show form (#512) in the states its save bar and notices can be in:
// blank, edited, refused by the server, and a live show being moved to
// another address. The action is a stand-in — nothing is saved anywhere.

const SAVED: ShowFormValues = {
  title: "Тестовый сериал",
  slug: "test-show",
  description: "Одно-два предложения о сериале.",
  posterImageUrl: "",
  heroImageUrl: "",
  genre: "drama, thriller",
  status: "published",
  orientation: "horizontal",
  justReleased: true,
  popularNow: false,
};

const save = fn(async (): Promise<AdminFormState> => ({ status: "ok" }));

const meta = {
  title: "Admin/Show form",
  component: ShowForm,
  parameters: { nextjs: { appDirectory: true }, layout: "fullscreen" },
  decorators: [
    (Story) => (
      <AdminLocaleProvider locale="ru">
        <div className="scheme-dark mx-auto max-w-4xl p-6">
          <Story />
        </div>
      </AdminLocaleProvider>
    ),
  ],
  args: { action: save, mode: "edit", defaultValues: SAVED },
  beforeEach: () => {
    save.mockClear();
  },
} satisfies Meta<typeof ShowForm>;

export default meta;
type Story = StoryObj<typeof meta>;

const slugField = (canvasElement: HTMLElement) =>
  within(canvasElement).getByRole("textbox", { name: /Адрес страницы/ });

/** A blank new show: the bar offers to create and claims nothing. */
export const NewShow: Story = {
  args: { mode: "create", defaultValues: EMPTY_SHOW_FORM, cancelHref: "/admin" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("button", { name: ru.showForm.createShow })).toBeVisible();
    await expect(canvas.queryByText(ru.saveBar.saved)).toBeNull();
  },
};

/** An existing show, untouched. */
export const Editing: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("button", { name: ru.showForm.saveChanges })).toBeVisible();
    // Both selects show their LABEL, not the raw enum value.
    await expect(canvas.getByLabelText(ru.showForm.statusLabel)).toHaveTextContent(
      ru.statusSelect.published,
    );
    await expect(canvas.getByLabelText(ru.showForm.orientationLabel)).toHaveTextContent(
      ru.orientationSelect.horizontal,
    );
  },
};

/** One keystroke later the bar says there is something to save. */
export const UnsavedChanges: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(canvas.getByRole("textbox", { name: /^Название/ }), " 2");
    await expect(canvas.getByText(ru.saveBar.unsaved)).toBeVisible();
  },
};

/** Renaming a published show: the warning says which links stop opening. */
export const RenamingALiveShow: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(slugField(canvasElement), "-renamed");
    await expect(canvas.getByText(ru.showForm.slugChangeWarning("test-show"))).toBeVisible();
  },
};

/** The address is taken: said at the field, which is focused and marked. */
export const AddressTaken: Story = {
  args: {
    action: fn(
      async (): Promise<AdminFormState> => ({ status: "error", code: "slug_taken" }),
    ),
    defaultValues: { ...SAVED, status: "draft" },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: ru.showForm.saveChanges }));
    await expect(await canvas.findByText(ru.formErrors.showSlugTaken)).toBeVisible();
    await expect(slugField(canvasElement)).toHaveAttribute("aria-invalid", "true");
    await expect(slugField(canvasElement)).toHaveFocus();
  },
};

/** A publish-guard refusal: the reason sits with the save bar. */
export const PublishBlocked: Story = {
  args: {
    action: fn(
      async (): Promise<AdminFormState> => ({
        status: "error",
        code: "publish_branch_not_ready",
      }),
    ),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: ru.showForm.saveChanges }));
    await expect(
      await canvas.findByText(ru.formErrors.publishBranchNotReady),
    ).toBeVisible();
    await expect(canvas.getByText(ru.saveBar.notSaved)).toBeVisible();
  },
};
