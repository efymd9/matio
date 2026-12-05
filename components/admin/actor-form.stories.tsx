import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, userEvent, within } from "storybook/test";

import type { AdminFormState } from "@/app/admin/actions";
import { AdminLocaleProvider } from "@/lib/i18n/admin-client";
import { ru } from "@/lib/i18n/admin-dictionaries";
import { ActorForm, EMPTY_ACTOR_FORM } from "./actor-form";

// The virtual-actor form (#512) on the shared save bar. The action is a
// stand-in that answers after a short pause, so "Saving…" can be seen.

const pause = () => new Promise((resolve) => setTimeout(resolve, 300));
const saved = fn(async (): Promise<AdminFormState> => (await pause(), { status: "ok" }));
const taken = fn(
  async (): Promise<AdminFormState> => (await pause(), { status: "error", code: "slug_taken" }),
);

const EXISTING = {
  name: "NOVA",
  slug: "nova",
  tagline: "ИИ-детектив с тёмным прошлым",
  bio: "Пара предложений о виртуальном актёре.",
  avatarImageUrl: "",
};

const meta = {
  title: "Admin/Actor form",
  component: ActorForm,
  parameters: { nextjs: { appDirectory: true } },
  decorators: [
    (Story) => (
      <AdminLocaleProvider locale="ru">
        <div className="scheme-dark max-w-4xl">
          <Story />
        </div>
      </AdminLocaleProvider>
    ),
  ],
  args: {
    action: saved,
    mode: "edit",
    defaultValues: EXISTING,
  },
} satisfies Meta<typeof ActorForm>;

export default meta;
type Story = StoryObj<typeof meta>;

const barSays = async (canvasElement: HTMLElement, text: string | null) => {
  const bar = within(canvasElement)
    .getAllByRole("status")
    .find((el) => el.getAttribute("aria-live") === "polite")!;
  if (text === null) await expect(bar.textContent).toBe("");
  else await expect(bar).toHaveTextContent(text);
};

export const BlankCreate: Story = {
  args: { mode: "create", defaultValues: EMPTY_ACTOR_FORM, cancelHref: "#back" },
  play: async ({ canvasElement }) => {
    await barSays(canvasElement, null);
    await expect(
      within(canvasElement).getByRole("button", { name: ru.actorForm.createActor }),
    ).toBeVisible();
  },
};

export const EditSaved: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(canvas.getByLabelText(new RegExp(ru.actorForm.taglineLabel)), " и котом");
    await barSays(canvasElement, ru.saveBar.unsaved);
    await userEvent.click(canvas.getByRole("button", { name: ru.actorForm.saveChanges }));
    await expect(await canvas.findByText(ru.saveBar.saved)).toBeVisible();
  },
};

export const AddressChangeWarning: Story = {
  args: { linkedFromPublishedShow: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const slug = canvas.getByDisplayValue("nova");
    await userEvent.clear(slug);
    await userEvent.type(slug, "nova-2");
    await expect(canvas.getByRole("note")).toHaveTextContent(
      ru.actorForm.slugChangeWarning("/actors/nova", true),
    );
  },
};

export const SlugTaken: Story = {
  args: { action: taken },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: ru.actorForm.saveChanges }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(ru.formErrors.slugTaken);
    await barSays(canvasElement, ru.saveBar.notSaved);
  },
};
