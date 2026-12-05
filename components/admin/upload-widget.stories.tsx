import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, userEvent, within } from "storybook/test";

import type {
  CreateMuxUploadResult,
  MarkReprocessingResult,
} from "@/app/admin/actions";
import { AdminLocaleProvider } from "@/lib/i18n/admin-client";
import { ru } from "@/lib/i18n/admin-dictionaries";
import { UploadWidget } from "./upload-widget";

// The video uploader of the episode page (#512), in the states the row can
// be in when the page opens, and at the two moments it has something to say
// before or after a click. Both server actions are stand-ins: no story mints
// an upload URL or sends a byte — `createUpload` answers "Mux did not accept
// the request", which is also the one failure worth showing.

const tw = ru.uploadWidget;

const createUpload = fn(
  async (): Promise<CreateMuxUploadResult> => ({ ok: false, code: "mux_unavailable" }),
);
const markReprocessing = fn(async (): Promise<MarkReprocessingResult> => ({ ok: true }));

const pickVideo = async (canvasElement: HTMLElement) => {
  const input = canvasElement.querySelector<HTMLInputElement>('input[type="file"]')!;
  await userEvent.upload(
    input,
    new File(["video"], "episode-4.mp4", { type: "video/mp4" }),
  );
};

const meta = {
  title: "Admin/Upload widget",
  component: UploadWidget,
  parameters: { nextjs: { appDirectory: true } },
  decorators: [
    (Story) => (
      <AdminLocaleProvider locale="ru">
        <div className="scheme-dark max-w-2xl p-6">
          <Story />
        </div>
      </AdminLocaleProvider>
    ),
  ],
  args: {
    episodeStatus: "processing",
    assetId: null,
    liveOnSite: false,
    createUpload,
    markReprocessing,
  },
  beforeEach: () => {
    createUpload.mockClear();
    markReprocessing.mockClear();
  },
} satisfies Meta<typeof UploadWidget>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A brand-new episode: nothing was ever uploaded, so nothing is "processing". */
export const NewEpisode: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(tw.browse)).toBeVisible();
    await expect(canvas.queryByText(tw.processingBanner)).toBeNull();
  },
};

/** Opened mid-transcode: the row is `processing` and Mux already has the asset. */
export const Transcoding: Story = {
  args: { assetId: "asset-1" },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(tw.processingBanner)).toBeVisible();
  },
};

/** Mux could not process the last upload. */
export const Errored: Story = {
  args: { episodeStatus: "errored", assetId: "asset-1" },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(tw.erroredBanner)).toBeVisible();
  },
};

/** A file picked for an episode that is live: what the replace costs, said before the click. */
export const ReplaceLiveVideo: Story = {
  args: { episodeStatus: "ready", assetId: "asset-1", liveOnSite: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await pickVideo(canvasElement);
    await expect(canvas.getByRole("note")).toHaveTextContent(tw.replaceLiveWarning);
    await expect(canvas.getByRole("button", { name: tw.replaceVideo })).toBeVisible();
    await expect(createUpload).not.toHaveBeenCalled();
  },
};

/** The same for a ready episode of a show that is not published. */
export const ReplaceReadyVideo: Story = {
  args: { episodeStatus: "ready", assetId: "asset-1" },
  play: async ({ canvasElement }) => {
    await pickVideo(canvasElement);
    await expect(within(canvasElement).getByRole("note")).toHaveTextContent(
      tw.replaceReadyWarning,
    );
  },
};

/** Mux refused the upload: our own sentence, and a way to try again. */
export const MuxUnavailable: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await pickVideo(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: tw.startUpload }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(tw.muxUnavailable);
    await expect(canvas.getByRole("button", { name: tw.tryAgain })).toBeVisible();
  },
};
