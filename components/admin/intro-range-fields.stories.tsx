import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, userEvent, within } from "storybook/test";

import { AdminLocaleProvider } from "@/lib/i18n/admin-client";
import { ru } from "@/lib/i18n/admin-dictionaries";
import { IntroRangeFields } from "./intro-range-fields";

// The skip-intro pair of the episode form (#512): saved markers read as a
// clock, a clock can be typed, and a pair that cannot be saved is refused in
// the browser, on the field that is wrong.

const te = ru.episode;

const meta = {
  title: "Admin/Intro range fields",
  component: IntroRangeFields,
  // AdminLocaleProvider calls useRouter — the story needs the App Router mock.
  parameters: { nextjs: { appDirectory: true } },
  decorators: [
    (Story) => (
      <AdminLocaleProvider locale="ru">
        <form className="scheme-dark max-w-md p-6">
          <Story />
        </form>
      </AdminLocaleProvider>
    ),
  ],
  args: { defaultStart: null, defaultEnd: null, durationSeconds: null },
} satisfies Meta<typeof IntroRangeFields>;

export default meta;
type Story = StoryObj<typeof meta>;

/** No markers, and no video yet — nothing to check an end against. */
export const Empty: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByLabelText(te.fieldStart)).toHaveValue("");
    await expect(canvas.getByLabelText(te.fieldEnd)).toHaveValue("");
  },
};

/** Saved markers, shown as a clock next to the video's length. */
export const Saved: Story = {
  args: { defaultStart: 5, defaultEnd: 90, durationSeconds: 125 },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByLabelText(te.fieldStart)).toHaveValue("0:05");
    await expect(canvas.getByLabelText(te.fieldEnd)).toHaveValue("1:30");
    await expect(canvas.getByText(te.introDurationNote("2:05"))).toBeVisible();
  },
};

/** One field filled: the other one is invalid, with a sentence that says what to do. */
export const HalfFilled: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(canvas.getByLabelText(te.fieldStart), "0:05");
    await expect(canvas.getByLabelText(te.fieldEnd)).toBeInvalid();
    await userEvent.type(canvas.getByLabelText(te.fieldEnd), "1:00");
    await expect(canvas.getByLabelText(te.fieldEnd)).toBeValid();
  },
};
