import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, userEvent, within } from "storybook/test";

import type { CreateLinkState } from "@/app/admin/links/actions";
import { AdminLocaleProvider } from "@/lib/i18n/admin-client";
import { ru } from "@/lib/i18n/admin-dictionaries";
import { LinkForm } from "./link-form";

// The tracked-link generator on /admin/links (#512). The action is a stand-in
// — it answers after a short pause so the locked, "Creating…" state is
// visible. One published show and one draft: the target list groups them
// and warns about the draft.

const pause = () => new Promise((resolve) => setTimeout(resolve, 300));

const answers = {
  ok: fn(async (): Promise<CreateLinkState> => (await pause(), { status: "ok" })),
  duplicate: fn(
    async (): Promise<CreateLinkState> => (await pause(), { status: "error", code: "duplicate" }),
  ),
};

const meta = {
  title: "Admin/Link form",
  component: LinkForm,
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
    action: answers.ok,
    origin: "https://matio.tv",
    shows: [
      { slug: "test-show", title: "Тестовый сериал", status: "published" },
      { slug: "draft-show", title: "Черновик сериала", status: "draft" },
    ],
  },
} satisfies Meta<typeof LinkForm>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("button", { name: ru.links.submit })).toBeEnabled();
    // No campaign yet → no link to preview.
    await expect(canvas.queryByRole("button", { name: ru.links.copyAria(ru.links.previewCopyName) })).toBeNull();
  },
};

export const PreviewAndCreate: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(canvas.getByLabelText(new RegExp(ru.links.nameLabel)), "Тестовый рил");
    await userEvent.selectOptions(canvas.getByLabelText(new RegExp(ru.links.targetLabel)), "watch:test-show");
    await userEvent.type(canvas.getByLabelText(/utm_campaign/), "test-0715");
    await expect(
      canvas.getByText("https://matio.tv/watch/test-show?utm_source=ig&utm_medium=social&utm_campaign=test-0715"),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: ru.links.submit }));
    await expect(await canvas.findByText(ru.links.createdOk)).toBeVisible();
    // Only the name is cleared; the pick stays for the next platform.
    await expect(canvas.getByLabelText(new RegExp(ru.links.nameLabel))).toHaveValue("");
    await expect(canvas.getByLabelText(new RegExp(ru.links.targetLabel))).toHaveValue("watch:test-show");
  },
};

export const DraftTarget: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.selectOptions(canvas.getByLabelText(new RegExp(ru.links.targetLabel)), "show:draft-show");
    await expect(canvas.getByText(ru.links.targetUnpublishedWarning)).toBeVisible();
  },
};

export const DuplicateKeepsInput: Story = {
  args: { action: answers.duplicate },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(canvas.getByLabelText(new RegExp(ru.links.nameLabel)), "Тестовый рил");
    await userEvent.type(canvas.getByLabelText(/utm_campaign/), "taken");
    await userEvent.click(canvas.getByRole("button", { name: ru.links.submit }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(ru.links.errDuplicate);
    await expect(canvas.getByLabelText(new RegExp(ru.links.nameLabel))).toHaveValue("Тестовый рил");
  },
};
