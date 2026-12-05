import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, userEvent, within } from "storybook/test";

import { AdminLocaleProvider } from "@/lib/i18n/admin-client";
import { ru } from "@/lib/i18n/admin-dictionaries";
import { ImageUploadField } from "./image-upload-field";

// The artwork field of the show and actor forms (#512): empty, and refusing
// a file it will not take — before anything is uploaded. (A real upload
// needs the token route, so it is not exercised here.)

function Field(props: { ratio: "poster" | "hero" | "avatar"; label: string; hint: string }) {
  const [value, setValue] = useState("");
  return (
    <form className="max-w-md">
      <ImageUploadField name="artwork" value={value} onChange={setValue} {...props} />
    </form>
  );
}

const meta = {
  title: "Admin/Image upload field",
  component: Field,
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
  args: { ratio: "poster", label: ru.showForm.posterLabel, hint: ru.showForm.posterHint },
} satisfies Meta<typeof Field>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Empty: the drop prompt, the accepted formats and the 15 MB cap. */
export const Empty: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(ru.imageUpload.formatHint)).toBeVisible();
    await expect(
      canvas.getByRole("textbox", {
        name: ru.imageUpload.urlAria(ru.showForm.posterLabel),
      }),
    ).toHaveValue("");
  },
};

export const WideCover: Story = {
  args: { ratio: "hero", label: ru.showForm.heroLabel, hint: ru.showForm.heroHint },
};

/** A file that is not an accepted image is refused in the admin's words. */
export const UnsupportedFile: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    // applyAccept off: the picker would filter this file out by itself;
    // a drop does not, and that is the path this story stands in for.
    await userEvent.upload(
      canvas.getByLabelText(ru.showForm.posterLabel),
      new File(["<svg/>"], "logo.svg", { type: "image/svg+xml" }),
      { applyAccept: false },
    );
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      ru.imageUpload.unsupportedType,
    );
  },
};
