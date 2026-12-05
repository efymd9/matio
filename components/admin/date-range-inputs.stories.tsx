import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, userEvent, within } from "storybook/test";

import { ru } from "@/lib/i18n/admin-dictionaries";
import { DateRangeInputs } from "./date-range-inputs";

// The custom date range of the analytics filter bars (#512): a draft that is
// applied once — by the button or Enter — instead of a navigation per
// keystroke.

const meta = {
  title: "Admin/Analytics/Date range",
  component: DateRangeInputs,
  args: {
    from: "2026-11-01",
    to: "2026-11-30",
    labels: {
      from: ru.analyticsSpec.filterFrom,
      to: ru.analyticsSpec.filterTo,
      apply: ru.analyticsSpec.applyRange,
    },
    onApply: fn(),
    inputClassName:
      "h-8 rounded-lg border border-white/10 bg-espresso-2 px-2.5 text-xs font-semibold text-cream [color-scheme:dark]",
  },
} satisfies Meta<typeof DateRangeInputs>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Applied: Story = {};

export const EditAndApply: Story = {
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    const apply = canvas.getByRole("button", { name: ru.analyticsSpec.applyRange });
    await expect(apply).toBeDisabled();
    const from = canvas.getByLabelText(ru.analyticsSpec.filterFrom);
    await userEvent.clear(from);
    await userEvent.type(from, "2026-10-01");
    await expect(args.onApply).not.toHaveBeenCalled();
    await userEvent.click(apply);
    await expect(args.onApply).toHaveBeenCalledTimes(1);
  },
};

export const WhileRefreshing: Story = { args: { pending: true } };
