import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, userEvent, within } from "storybook/test";

import { ru } from "@/lib/i18n/admin-dictionaries";
import { BlockErrorFallback } from "./block-error-boundary";

// What one failed analytics block looks like (#512): its own title, one line
// that the rest of the page is fine, and a retry that re-fetches — in place
// of the whole dashboard turning into a red error card.

function Fallback({
  title,
  retry,
}: {
  title: string;
  retry: () => void;
}) {
  return BlockErrorFallback(
    { title, message: ru.analyticsSpec.blockError, retryLabel: ru.analyticsSpec.blockRetry },
    { retry },
  );
}

const meta = {
  title: "Admin/Analytics/Block error",
  component: Fallback,
  decorators: [
    (Story) => (
      <div className="max-w-3xl">
        <Story />
      </div>
    ),
  ],
  args: { title: ru.analyticsSpec.sectionGeo, retry: fn() },
} satisfies Meta<typeof Fallback>;

export default meta;
type Story = StoryObj<typeof meta>;

export const FailedBlock: Story = {
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("alert")).toHaveTextContent(ru.analyticsSpec.blockError);
    await userEvent.click(canvas.getByRole("button", { name: ru.analyticsSpec.blockRetry }));
    await expect(args.retry).toHaveBeenCalledTimes(1);
  },
};
