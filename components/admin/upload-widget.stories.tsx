import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, userEvent, within } from "storybook/test";

import type {
  CreateMuxUploadResult,
  DiscardPendingVersionResult,
  MarkReprocessingResult,
  ReconcilePendingVersionResult,
} from "@/app/admin/actions";
import { AdminLocaleProvider } from "@/lib/i18n/admin-client";
import { ru } from "@/lib/i18n/admin-dictionaries";
import { UploadWidget } from "./upload-widget";

// The video uploader of the episode page (#512), in the states the row can
// be in when the page opens, and at the moments it has something to say
// before or after a click. Every server action is a stand-in: no story mints
// an upload URL or sends a byte — `createUpload` answers "Mux did not accept
// the request", which is also the one failure worth showing.
//
// Replacing a live episode's video (#542): the new version started,
// processing (a second file refused), failed — and «Проверить в Mux» /
// «Отменить новую версию» on them. What the widget says AFTER its own upload
// (live, superseded, discarded, not confirmed) needs a real upload to Mux,
// which no story makes; upload-widget.test.tsx drives those.

const tw = ru.uploadWidget;
const tu = ru.adminUi;

const createUpload = fn(
  async (): Promise<CreateMuxUploadResult> => ({ ok: false, code: "mux_unavailable" }),
);
const markReprocessing = fn(
  async (): Promise<MarkReprocessingResult> => ({ ok: true, replacing: false }),
);
const discardAction = fn(
  async (): Promise<DiscardPendingVersionResult> => ({ ok: true, outcome: "discarded" }),
);
const reconcileAction = fn(
  async (): Promise<ReconcilePendingVersionResult> => ({ ok: true, outcome: "processing" }),
);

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
    pendingUploadId: null,
    pendingAssetId: null,
    durationSeconds: null,
    createUpload,
    markReprocessing,
    discardAction,
    reconcileAction,
  },
  beforeEach: () => {
    createUpload.mockClear();
    markReprocessing.mockClear();
    discardAction.mockClear();
    reconcileAction.mockClear();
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

const LIVE = {
  episodeStatus: "ready",
  assetId: "asset-1",
  liveOnSite: true,
  durationSeconds: 600,
} as const;

/** A new version's upload was started (R·U): the live video plays on. */
export const ReplacementStarted: Story = {
  args: { ...LIVE, pendingUploadId: "upload-2" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(tu.replacementUploading)).toBeVisible();
    // Nothing to discard yet; Mux can be asked.
    await expect(canvas.queryByRole("button", { name: tw.discardNewVersion })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: tw.checkWithMux }));
    await expect(reconcileAction).toHaveBeenCalledTimes(1);
    await expect(await canvas.findByText(tw.checkStillProcessing)).toBeVisible();
  },
};

/** The new version is transcoding (R·P): viewers keep the old one, a second file is refused. */
export const ReplacementProcessing: Story = {
  args: { ...LIVE, pendingUploadId: "upload-2", pendingAssetId: "asset-2" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(tu.replacementProcessing)).toBeVisible();
    await expect(canvas.getByText(tu.replacementProcessingLine)).toBeVisible();
    await expect(canvas.getByText(tw.replacementInProgress)).toBeVisible();
    await expect(
      canvasElement.querySelector<HTMLInputElement>('input[type="file"]'),
    ).toBeDisabled();
    await expect(canvas.queryByText(tw.browse)).toBeNull();
  },
};

/** «Отменить новую версию»: asked first, then only the version shown is dropped. */
export const DiscardNewVersion: Story = {
  args: { ...LIVE, pendingUploadId: "upload-2", pendingAssetId: "asset-2" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: tw.discardNewVersion }));
    const dialog = within(document.body).getByRole("alertdialog");
    await expect(dialog).toHaveTextContent(tw.discardConfirm);
    await expect(discardAction).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: tw.discardNewVersion }));
    await expect(await canvas.findByText(tw.replacementDiscarded)).toBeVisible();
    await expect(discardAction).toHaveBeenCalledWith("asset-2");
  },
};

/** Mux could not process the new file (R·F): the old video is still live; «Скрыть». */
export const ReplacementFailed: Story = {
  args: { ...LIVE, pendingAssetId: "asset-2" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(tu.replacementFailed)).toBeVisible();
    await expect(canvas.getByText(tu.replacementFailedLine)).toBeVisible();
    await expect(canvas.queryByRole("button", { name: tw.checkWithMux })).toBeNull();
    await expect(canvas.getByRole("button", { name: tw.dismissNewVersion })).toBeVisible();
    // A new file can be picked over a failed version.
    await expect(canvas.getByText(tw.browse)).toBeVisible();
  },
};

/** «Проверить в Mux» when Mux cannot be reached: our sentence, in red. */
export const CheckUnavailable: Story = {
  args: { ...LIVE, pendingUploadId: "upload-2", pendingAssetId: "asset-2" },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    (args.reconcileAction as typeof reconcileAction).mockResolvedValueOnce({
      ok: false,
      code: "mux_unavailable",
    });
    await userEvent.click(canvas.getByRole("button", { name: tw.checkWithMux }));
    await expect(await canvas.findByText(tw.checkUnavailable)).toBeVisible();
  },
};
