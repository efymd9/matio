"use client";

import { createUpload } from "@mux/upchunk";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import type {
  CreateMuxUploadResult,
  DiscardPendingVersionResult,
  MarkReprocessingResult,
  ReconcilePendingVersionResult,
} from "@/app/admin/actions";
import { ConfirmDeleteButton } from "@/components/admin/confirm-delete-button";
import {
  EpisodeReplacementBadgeView,
  Spinner,
  adminButton,
} from "@/components/admin/ui";
import { looksLikeVideoFile, replacementState } from "@/lib/admin-episodes";
import { formatClock } from "@/lib/admin-format";
import { useAdminT } from "@/lib/i18n/admin-client";

type Status = "idle" | "preparing" | "uploading" | "uploaded" | "error";

// What went wrong, and at which step — the step decides what "Try again"
// repeats and which hint is true:
//   file  — the picked file is not a video; nothing was started
//   start — the upload URL could not be minted; nothing was sent
//   chunk — the browser → Mux upload died; the file is there in part
//   mark  — the file is in Mux in full, only the last step failed
type Failure = {
  step: "file" | "start" | "chunk" | "mark";
  message: string;
  /** Raw technical text for the disclosure; never the headline. */
  detail: string | null;
};

// The legacy path (nothing playable): the episode is off the site until
// Mux is done, so the page is re-read often. A replacement (#542): viewers
// keep the old video meanwhile, so a calmer pace — a re-upload wave can
// leave dozens of tabs polling.
const POLL_EVERY_MS = 10_000;
const POLL_REPLACING_MS = 30_000;
// A 4K master can take tens of minutes. At the ceiling the widget asks Mux
// once (reconcile) instead of polling on: a lost webhook ends here.
const POLL_CEILING_MS = 60 * 60_000;
// Same threshold as lib/episode-asset.ts:DURATION_CHANGE_SECONDS (a
// server-only module): a longer change reads as a different cut.
const DURATION_CHANGE_SECONDS = 2;

/** This tab's upload: what the two server steps said about it. */
type Run = {
  uploadId: string;
  replacing: boolean;
  superseded: boolean;
  /** The row has shown this upload as its pending one at least once —
   *  until then an empty slot is the page not having caught up, not a
   *  discard. */
  seenPending: boolean;
  /** The row before the upload: its live asset and length, and a failed
   *  new version already on it (not this upload's). */
  assetAtStart: string | null;
  durationAtStart: number | null;
  pendingAssetAtStart: string | null;
};

type Notice = { text: string; tone: "ok" | "error" };

type Outcome =
  | "processing"
  | "ready"
  | "errored"
  | "live"
  | "failed"
  | "superseded"
  | "discarded";

function formatSize(bytes: number): string {
  if (bytes >= 1_073_741_824) return `${(bytes / 1_073_741_824).toFixed(2)} GB`;
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}

// What a rejected server action leaves us for the "technical details"
// disclosure. In production the message is React's masked text and the
// useful part is the digest — the key to the server log line.
function technicalDetail(err: unknown): string | null {
  if (!(err instanceof Error)) return null;
  const digest = (err as { digest?: unknown }).digest;
  return typeof digest === "string" && digest ? `digest ${digest}` : err.message;
}

// Drag-and-drop video uploader. The Mux wiring: `createUpload` mints the
// direct-upload URL, upchunk streams the file in chunks straight to Mux, and
// `markReprocessing` tells the server the bytes are there, on the upload
// `success` event (so a cancelled upload never strands the episode — see
// app/admin/actions.ts). Over a video that is already playable (#542) the
// upload is a REPLACEMENT: the live video stays on the site, the row's
// pending columns say where the new one stands, and the episode switches
// by itself once Mux is done; «Проверить в Mux» and «Отменить новую версию»
// are the ways out of a stuck one. Everything here is the surface around
// that.
//
// Every action arrives as a prop, bound to its episode by the page: the
// widget imports no server module, so it renders in a story or a test
// without one.
export function UploadWidget({
  episodeStatus,
  assetId,
  liveOnSite,
  pendingUploadId,
  pendingAssetId,
  durationSeconds,
  createUpload: mintUpload,
  markReprocessing,
  discardAction,
  reconcileAction,
}: {
  // The episode row's live status and Mux asset id, re-read on every
  // router.refresh(). This is how the widget knows transcoding finished:
  // the Mux webhook flips the row to `ready`, a refresh re-renders the
  // server page, and the new prop values land here without any client-side
  // polling of Mux itself.
  //
  // The two only mean something TOGETHER (#512): `status` defaults to
  // `processing`, so (processing, no asset) is an episode that never had a
  // video, and (processing, asset) is one Mux is transcoding.
  episodeStatus: "processing" | "ready" | "errored";
  assetId: string | null;
  /** The episode is on the public site right now (published show, ready
   *  video). */
  liveOnSite: boolean;
  /** The replacement of a ready video in flight (#542): the upload it was
   *  started with, and the asset Mux made of it. */
  pendingUploadId: string | null;
  pendingAssetId: string | null;
  /** The live video's length — a replacement that changes it says so. */
  durationSeconds: number | null;
  createUpload: () => Promise<CreateMuxUploadResult>;
  markReprocessing: (
    uploadId: string,
    replacing: boolean,
  ) => Promise<MarkReprocessingResult>;
  /** «Отменить новую версию» / «Скрыть» — of the pending asset shown here. */
  discardAction: (shownPendingAssetId: string) => Promise<DiscardPendingVersionResult>;
  /** «Проверить в Mux». */
  reconcileAction: () => Promise<ReconcilePendingVersionResult>;
}) {
  const t = useAdminT();
  const router = useRouter();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [status, setStatus] = useState<Status>("idle");
  const [progress, setProgress] = useState(0);
  const [failure, setFailure] = useState<Failure | null>(null);
  // Attempts left while upchunk is retrying a chunk; null when not retrying.
  const [retrying, setRetrying] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [run, setRun] = useState<Run | null>(null);
  // Mux has not confirmed the result: the mark could not ask it, or the
  // poll ceiling's check still found it pending.
  const [notConfirmed, setNotConfirmed] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [checking, setChecking] = useState(false);
  const uploadRef = useRef<{ abort: () => void } | null>(null);
  // Kept so a failed last step can be repeated without re-uploading.
  const uploadIdRef = useRef<string | null>(null);
  const replacingRef = useRef(false);
  // The bound action is a new function on every refresh of the page; the
  // poll must not restart (and lose its ceiling) because of that.
  const reconcileRef = useRef(reconcileAction);
  useEffect(() => {
    reconcileRef.current = reconcileAction;
  });

  const isWorking = status === "preparing" || status === "uploading";
  const hasVideo = episodeStatus === "ready";
  // The one rule (lib/admin-episodes.ts). A `ready` row always has its
  // playback id — the invariant every write keeps — so the status stands
  // in for it here.
  const replacement = replacementState({
    status: episodeStatus,
    muxPlaybackId: hasVideo ? "" : null,
    muxPendingUploadId: pendingUploadId,
    muxPendingAssetId: pendingAssetId,
  });

  // Render-phase adjustment, not an effect: the first render that shows
  // this tab's upload as the row's pending one.
  if (run && !run.seenPending && pendingUploadId === run.uploadId) {
    setRun({ ...run, seenPending: true });
  }

  // After our own upload: where the NEW video stands.
  let outcome: Outcome = "processing";
  if (run?.replacing) {
    // A replacement: the live video never left; only the pending columns
    // and, at the end, the asset id move.
    if (assetId !== run.assetAtStart && episodeStatus === "ready") {
      outcome = "live";
    } else if (replacement === "failed" && pendingAssetId !== run.pendingAssetAtStart) {
      outcome = "failed";
    } else if (
      (pendingUploadId !== null && pendingUploadId !== run.uploadId) ||
      run.superseded
    ) {
      outcome = "superseded";
    } else if (
      run.seenPending &&
      pendingUploadId === null &&
      pendingAssetId === null &&
      assetId === run.assetAtStart
    ) {
      outcome = "discarded";
    }
  } else if (run) {
    // The legacy path. A row still carrying the old asset id with a
    // non-processing status has not caught up yet — the action's refresh
    // lands a beat after its promise resolves — and reading it literally
    // announced «Готово» seconds after an upload, or "Mux could not
    // process" over a re-upload of an errored episode.
    const rowIsFresh = episodeStatus === "processing" || assetId !== run.assetAtStart;
    outcome = rowIsFresh ? episodeStatus : "processing";
  }

  // Is there a transcode to wait for? Either ours, just uploaded, or one
  // found on arrival: the page was opened (or reloaded) mid-transcode, or
  // mid-replacement.
  const waitingOnMux =
    status === "uploaded"
      ? outcome === "processing"
      : status === "idle" &&
        !file &&
        ((episodeStatus === "processing" && assetId !== null) ||
          replacement === "uploading" ||
          replacement === "processing");
  const pollEvery = (status === "uploaded" ? run?.replacing : replacement !== "none")
    ? POLL_REPLACING_MS
    : POLL_EVERY_MS;

  // An upload in flight lives only in this tab's memory: a reload or a closed
  // tab loses all progress and has to start from zero.
  useEffect(() => {
    if (!isWorking) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [isWorking]);

  // While Mux transcodes, the row sits in `processing` until the webhook
  // arrives — minutes for a long episode. One silent refresh used to be the
  // whole story, and to a human the wait was indistinguishable from a
  // failure (issue #136: the editor re-uploaded a finished file and reported
  // the uploader broken). Poll the server page instead until the row leaves
  // `processing` — ready OR errored — with a ceiling so a lost webhook can't
  // leave an interval running forever. The same poll runs on a revisit, so
  // the banner's "the page will update itself" is true there too (#512).
  // At the ceiling (#542) the widget asks Mux once instead — the way out of
  // a lost webhook — and says so when the answer is still "not yet".
  useEffect(() => {
    if (!waitingOnMux) return;
    const startedAt = Date.now();
    const tick = setInterval(() => {
      if (Date.now() - startedAt > POLL_CEILING_MS) {
        clearInterval(tick);
        void reconcileRef.current().then(
          (r) => {
            if (!r.ok || r.outcome === "processing" || r.outcome === "uploading") {
              setNotConfirmed(true);
            }
          },
          () => setNotConfirmed(true),
        );
        return;
      }
      router.refresh();
    }, pollEvery);
    return () => clearInterval(tick);
  }, [waitingOnMux, pollEvery, router]);

  // Leaving the page mid-upload must not leave an orphan instance behind: it
  // holds window online/offline listeners and would resume on its own.
  useEffect(
    () => () => {
      uploadRef.current?.abort();
      uploadRef.current = null;
    },
    [],
  );

  function pickFile(next: File | null) {
    if (!next) return;
    // By MIME type, or — for the containers a browser reports with an empty
    // or non-video type — by extension (lib/admin-episodes.ts).
    if (!looksLikeVideoFile(next)) {
      setFailure({
        step: "file",
        message: t.uploadWidget.invalidVideoFile,
        detail: null,
      });
      return;
    }
    setFile(next);
    setStatus("idle");
    setProgress(0);
    setFailure(null);
  }

  function fail(step: Failure["step"], message: string, detail: string | null) {
    setStatus("error");
    setRetrying(null);
    setFailure({ step, message, detail });
  }

  // The last step: tell the server the file is in Mux. Separate from the
  // upload so "Try again" after a failure here repeats ONLY this — the
  // multi-gigabyte file is already there.
  async function finishUpload(uploadId: string) {
    setStatus("uploading");
    setFailure(null);
    let marked: MarkReprocessingResult = { ok: false };
    let detail: string | null = null;
    try {
      marked = await markReprocessing(uploadId, replacingRef.current);
    } catch (err) {
      detail = technicalDetail(err);
    }
    if (!marked.ok) {
      fail("mark", t.uploadWidget.uploadFinishedButMarkFailed, detail);
      return;
    }
    const answer = marked;
    setRun((r) => {
      if (!r || r.uploadId !== uploadId) return r;
      const superseded = answer.superseded === true;
      if (answer.replacing && !r.replacing && answer.liveAssetId !== undefined) {
        // Adopted: the row got its first video while this upload ran, so
        // the upload is now a replacement of THAT video — compare against
        // it, not against the empty row the upload started on.
        return {
          ...r,
          replacing: true,
          superseded,
          assetAtStart: answer.liveAssetId,
          durationAtStart: answer.liveDurationSeconds ?? null,
          pendingAssetAtStart: null,
        };
      }
      // Never downgraded: a replacement this tab started stays one even
      // when the mark finds it already live (a short clip promoted first).
      return { ...r, replacing: r.replacing || answer.replacing, superseded };
    });
    if (answer.unconfirmed) setNotConfirmed(true);
    setStatus("uploaded");
    // Polling (effect above) takes over from here until the webhook moves
    // the row out of `processing`.
  }

  async function startUpload() {
    if (!file) return;
    setStatus("preparing");
    setFailure(null);
    setProgress(0);
    setNotice(null);
    setNotConfirmed(false);
    setRun(null);

    // The copy is always ours. A thrown action's message is masked in
    // production ("Minified React error #441…") and English in development;
    // it goes under the disclosure, never in the headline.
    let minted: CreateMuxUploadResult;
    try {
      minted = await mintUpload();
    } catch (err) {
      fail("start", t.uploadWidget.failedToStartUpload, technicalDetail(err));
      return;
    }
    if (!minted.ok) {
      if (minted.code === "replacement_in_progress") {
        // Another tab's new version reached processing: show it.
        router.refresh();
        fail("start", t.uploadWidget.replacementInProgress, null);
      } else {
        fail(
          "start",
          minted.code === "start_failed"
            ? t.uploadWidget.startFailed
            : t.uploadWidget.muxUnavailable,
          null,
        );
      }
      return;
    }
    const { uploadUrl, uploadId } = minted;
    uploadIdRef.current = uploadId;
    replacingRef.current = minted.replacing === true;
    setRun({
      uploadId,
      replacing: minted.replacing === true,
      superseded: false,
      seenPending: false,
      assetAtStart: assetId,
      durationAtStart: durationSeconds,
      pendingAssetAtStart: pendingAssetId,
    });

    setStatus("uploading");
    setRetrying(null);
    const upload = createUpload({
      endpoint: uploadUrl,
      file,
      chunkSize: 5120, // 5 MB chunks (upchunk counts in KB; must divide by 256)
      // THE fix for issue #130. upchunk only retries statuses listed here, and
      // its default list is [408, 502, 503, 504] — which does NOT include 0.
      // A dropped connection is stamped by XHR as status 0, so upchunk called
      // it fatal and gave up on the FIRST hiccup, never touching its retry
      // budget: "Server responded with 0. Stopping upload." at ~5%, minutes in.
      // 429/500 are here for the same reason — the resumable session answers
      // with them under throttling, and the default treats those as terminal.
      retryCodes: [0, 408, 429, 500, 502, 503, 504],
      // Per CHUNK, reset after each success; there is no exponential backoff in
      // this library, so the window is (attempts-1) × delay ≈ 45s. That rides
      // out a Wi-Fi→LTE handover without hanging the widget on a dead network.
      attempts: 10,
      delayBeforeAttempt: 5,
      // Lets the chunk size follow the actual line speed (doubles under 10s,
      // halves over 30s). The ceiling matters: the library's own default is
      // ~500 MB, and one drop would then throw away half a gigabyte of upload.
      dynamicChunkSize: true,
      minChunkSize: 1024, // 1 MB
      maxChunkSize: 20480, // 20 MB
    });
    uploadRef.current = upload;
    upload.on("error", (e) => {
      const detail = (e as CustomEvent<{ message?: string }>).detail;
      // The instance keeps window online/offline listeners for its whole life
      // and never removes them: a dead upload would resume itself the moment
      // the network came back, while the UI shows an error.
      upload.abort();
      uploadRef.current = null;
      fail("chunk", t.uploadWidget.uploadFailed, detail?.message ?? null);
    });
    // Fired per failed attempt while the retry budget lasts. This is a normal
    // part of a long upload, not a failure — keep the progress bar and say so.
    upload.on("attemptFailure", (e) => {
      const detail = (e as CustomEvent<{ attemptsLeft?: number }>).detail;
      setRetrying(detail?.attemptsLeft ?? 0);
    });
    upload.on("progress", (e) => {
      setProgress((e as CustomEvent<number>).detail);
      setRetrying(null);
    });
    upload.on("success", async () => {
      uploadRef.current = null;
      setProgress(100);
      setRetrying(null);
      await finishUpload(uploadId);
    });
  }

  // «Проверить в Mux»: the same writes the webhook would make, now.
  async function check() {
    setChecking(true);
    setNotice(null);
    let r: ReconcilePendingVersionResult;
    try {
      r = await reconcileAction();
    } catch {
      r = { ok: false, code: "failed" };
    }
    setChecking(false);
    if (!r.ok) {
      setNotice({ text: t.uploadWidget.checkUnavailable, tone: "error" });
    } else if (r.outcome === "promoted") {
      setNotConfirmed(false);
      setNotice({ text: t.uploadWidget.replacementLive, tone: "ok" });
    } else if (r.outcome === "processing") {
      setNotice({ text: t.uploadWidget.checkStillProcessing, tone: "ok" });
    } else if (r.outcome === "uploading") {
      setNotice({ text: t.uploadWidget.checkStillUploading, tone: "ok" });
    } else {
      // failed / cleared / nothing: the refreshed page shows the state.
      setNotConfirmed(false);
    }
  }

  // «Отменить новую версию» / «Скрыть»: the form's action, behind the
  // confirmation dialog. Only the pending asset shown on this page.
  async function discard() {
    if (!pendingAssetId) return;
    let r: DiscardPendingVersionResult;
    try {
      r = await discardAction(pendingAssetId);
    } catch {
      r = { ok: false, code: "failed" };
    }
    if (r.ok) {
      setNotConfirmed(false);
      setNotice({
        text:
          r.outcome === "promoted"
            ? t.uploadWidget.replacementLive
            : t.uploadWidget.replacementDiscarded,
        tone: "ok",
      });
    } else {
      setNotice({
        text: r.code === "stale" ? t.uploadWidget.discardStale : t.uploadWidget.discardFailed,
        tone: "error",
      });
    }
  }

  function tryAgain() {
    if (failure?.step === "mark" && uploadIdRef.current) {
      void finishUpload(uploadIdRef.current);
      return;
    }
    void startUpload();
  }

  function reset() {
    uploadRef.current?.abort();
    uploadRef.current = null;
    uploadIdRef.current = null;
    setFile(null);
    setStatus("idle");
    setProgress(0);
    setFailure(null);
    setRetrying(null);
    if (inputRef.current) inputRef.current.value = "";
  }

  const outcomeLines: Record<Outcome, string> = {
    ready: t.uploadWidget.transcodingDone,
    errored: t.uploadWidget.erroredBanner,
    processing: run?.replacing
      ? t.adminUi.replacementProcessingLine
      : t.uploadWidget.transcodingWait,
    live: t.uploadWidget.replacementLive,
    failed: t.adminUi.replacementFailedLine,
    superseded: t.uploadWidget.replacementSuperseded,
    discarded: t.uploadWidget.replacementDiscarded,
  };
  // A replacement of another length is worth a look at the intro marks and
  // the fork window (they were set against the old cut).
  const from = run?.durationAtStart ?? null;
  const durationLine =
    outcome === "live" &&
    from !== null &&
    durationSeconds !== null &&
    Math.abs(durationSeconds - from) > DURATION_CHANGE_SECONDS
      ? t.uploadWidget.durationChanged(formatClock(from)!, formatClock(durationSeconds)!)
      : null;

  const canRetry =
    status === "error" && file !== null && failure !== null && failure.step !== "file";

  return (
    <div className="space-y-3">
      <input
        ref={inputRef}
        id={inputId}
        type="file"
        // The extensions sit next to video/*: the picker greys out a file
        // whose type the OS does not map to video, and pickFile would have
        // taken it by its extension.
        accept="video/*,.mkv,.mxf,.mts,.m2ts"
        className="peer sr-only"
        disabled={isWorking || replacement === "processing"}
        onChange={(e) => pickFile(e.target.files?.[0] ?? null)}
      />

      {/* The row's own state when nothing is being uploaded right now.
          Transcoding = `processing` WITH an asset: without the asset check
          every brand-new episode claimed its video was "already uploaded"
          (#512), and without the banner a revisit mid-transcode showed a
          bare drop zone — the picture that read as "it failed" in #136. */}
      {!file && episodeStatus === "processing" && assetId !== null && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-lg border border-gold/25 bg-gold/[0.06] px-3.5 py-2.5"
        >
          <span className="mt-0.5 shrink-0 text-gold">
            <Spinner className="size-3.5" />
          </span>
          <p className="text-sm leading-relaxed text-cream/85">
            {t.uploadWidget.processingBanner}
          </p>
        </div>
      )}
      {!file && episodeStatus === "errored" && (
        <div className="flex items-start gap-2 rounded-lg border border-admin-red/30 bg-admin-red/[0.06] px-3.5 py-2.5">
          <span className="mt-0.5 shrink-0 text-admin-red" aria-hidden>
            <CrossGlyph />
          </span>
          <p className="text-sm leading-relaxed text-cream/85">
            {t.uploadWidget.erroredBanner}
          </p>
        </div>
      )}

      {/* A new version of a ready video in flight (#542): the live one is
          untouched in every state shown here. The lines below the badge
          belong to a revisit — right after this tab's own upload the card
          says the same thing. */}
      {replacement !== "none" && !isWorking ? (
        <div
          className={`space-y-2 rounded-lg border px-3.5 py-2.5 ${
            replacement === "failed"
              ? "border-admin-red/30 bg-admin-red/[0.06]"
              : replacement === "processing"
                ? "border-admin-amber/30 bg-admin-amber/[0.06]"
                : "border-white/10 bg-white/[0.03]"
          }`}
        >
          <EpisodeReplacementBadgeView
            state={replacement}
            labels={{
              uploading: t.adminUi.replacementUploading,
              processing: t.adminUi.replacementProcessing,
              failed: t.adminUi.replacementFailed,
            }}
          />
          {status !== "uploaded" && replacement === "processing" ? (
            <p className="text-sm leading-relaxed text-cream/85">
              {t.adminUi.replacementProcessingLine}
            </p>
          ) : null}
          {status !== "uploaded" && replacement === "failed" ? (
            <p className="text-sm leading-relaxed text-admin-red">
              {t.adminUi.replacementFailedLine}
            </p>
          ) : null}
          {notConfirmed && replacement !== "failed" ? (
            <p role="status" className="text-sm leading-relaxed text-admin-amber">
              {t.uploadWidget.notConfirmed}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            {replacement !== "failed" ? (
              <button
                type="button"
                onClick={check}
                disabled={checking}
                aria-busy={checking}
                className={adminButton({ variant: "ghost", size: "sm" })}
              >
                {checking ? <Spinner className="size-3.5" /> : null}
                {checking ? t.uploadWidget.checking : t.uploadWidget.checkWithMux}
              </button>
            ) : null}
            {pendingAssetId !== null ? (
              <form action={discard}>
                <ConfirmDeleteButton
                  title={
                    replacement === "failed"
                      ? t.uploadWidget.dismissTitle
                      : t.uploadWidget.discardTitle
                  }
                  message={
                    replacement === "failed"
                      ? t.uploadWidget.dismissConfirm
                      : t.uploadWidget.discardConfirm
                  }
                  confirmLabel={
                    replacement === "failed"
                      ? t.uploadWidget.dismissNewVersion
                      : t.uploadWidget.discardNewVersion
                  }
                  pendingLabel={t.uploadWidget.discarding}
                >
                  {replacement === "failed"
                    ? t.uploadWidget.dismissNewVersion
                    : t.uploadWidget.discardNewVersion}
                </ConfirmDeleteButton>
              </form>
            ) : null}
          </div>
        </div>
      ) : null}
      {notice ? (
        <p
          role="status"
          className={`text-sm leading-relaxed ${
            notice.tone === "error" ? "text-admin-red" : "text-cream/85"
          }`}
        >
          {notice.text}
        </p>
      ) : null}
      {/* The legacy path's unconfirmed mark: Mux could not be asked. */}
      {notConfirmed && replacement === "none" && waitingOnMux ? (
        <p role="status" className="text-sm leading-relaxed text-admin-amber">
          {t.uploadWidget.notConfirmed}
        </p>
      ) : null}

      {/* Drop zone — also the file picker via the wrapping label. While a
          file is selected or uploading we swap it for the detail card so
          the drop target doesn't fight the progress UI. */}
      {!file && replacement === "processing" ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-white/10 bg-black/20 px-6 py-10 text-center">
          <span className="flex size-11 items-center justify-center rounded-full bg-white/[0.06]">
            <UploadGlyph />
          </span>
          <span className="max-w-sm text-sm text-cream/70">
            {t.uploadWidget.replacementInProgress}
          </span>
        </div>
      ) : !file ? (
        <label
          htmlFor={inputId}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            pickFile(e.dataTransfer.files?.[0] ?? null);
          }}
          className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border border-dashed px-6 py-10 text-center transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-gold/70 ${
            dragOver
              ? "border-gold/70 bg-gold/[0.06]"
              : "border-white/15 bg-black/20 hover:border-white/30 hover:bg-white/[0.03]"
          }`}
        >
          <span className="flex size-11 items-center justify-center rounded-full bg-white/[0.06]">
            <UploadGlyph />
          </span>
          <span className="text-sm font-semibold text-cream">
            {t.uploadWidget.dropVideoPrefix}
            <span className="text-gold">{t.uploadWidget.browse}</span>
          </span>
          <span className="text-xs text-cream/60">
            {t.uploadWidget.acceptedFormatsHint}
          </span>
        </label>
      ) : (
        <div className="rounded-2xl border border-white/10 bg-black/20 p-4">
          <div className="flex items-center gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-white/[0.06]">
              <FilmGlyph />
            </span>
            <div className="min-w-0 flex-1">
              <p className="break-all text-sm font-semibold text-cream">
                {file.name}
              </p>
              <p className="font-mono text-xs text-cream/60">
                {formatSize(file.size)}
              </p>
            </div>
            {status === "uploaded" ? (
              <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-admin-green/15 px-2.5 py-1 text-[11px] font-bold text-admin-green">
                <CheckGlyph />
                {t.uploadWidget.uploadedBadge}
              </span>
            ) : !isWorking ? (
              <button
                type="button"
                onClick={reset}
                className={adminButton({ variant: "ghost", size: "sm" })}
              >
                {t.uploadWidget.remove}
              </button>
            ) : null}
          </div>

          {/* Progress bar — visible while uploading or after success. */}
          {(isWorking || status === "uploaded") && (
            <div className="mt-3.5">
              <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.08]">
                <div
                  className="h-full rounded-full bg-gold transition-[width] duration-200 ease-out"
                  style={{
                    width: `${status === "preparing" ? 4 : progress}%`,
                  }}
                />
              </div>
              <p
                role="status"
                className={`mt-1.5 text-xs leading-relaxed ${
                  status === "uploaded" &&
                  (outcome === "errored" || outcome === "failed")
                    ? "text-admin-red"
                    : "text-cream/70"
                }`}
              >
                {status === "preparing"
                  ? t.uploadWidget.preparingUpload
                  : status === "uploading"
                    ? retrying !== null
                      ? t.uploadWidget.retryingChunk(retrying)
                      : t.uploadWidget.uploadingProgress(progress.toFixed(0))
                    : outcomeLines[outcome]}
              </p>
              {status === "uploaded" && durationLine ? (
                <p role="note" className="mt-1 text-xs leading-relaxed text-admin-amber">
                  {durationLine}
                </p>
              ) : null}
            </div>
          )}

          {/* Before the upload: what replacing a working video costs, then
              the button. The warning is said BEFORE the click (#512) — the
              old video is detached the moment the new file lands. */}
          {status === "idle" && (
            <>
              {hasVideo ? (
                <p
                  role="note"
                  className="mt-3.5 rounded-lg border border-admin-amber/30 bg-admin-amber/[0.07] px-3.5 py-2.5 text-sm leading-relaxed text-cream/85"
                >
                  {liveOnSite
                    ? t.uploadWidget.replaceLiveWarning
                    : t.uploadWidget.replaceReadyWarning}
                </p>
              ) : null}
              <button
                type="button"
                onClick={startUpload}
                className={`mt-3.5 w-full ${adminButton({ variant: "primary" })}`}
              >
                <UploadGlyph small />
                {hasVideo
                  ? t.uploadWidget.replaceVideo
                  : t.uploadWidget.startUpload}
              </button>
            </>
          )}
        </div>
      )}

      {failure && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-admin-red/30 bg-admin-red/[0.06] px-3.5 py-2.5"
        >
          <span className="mt-0.5 shrink-0 text-admin-red" aria-hidden>
            <CrossGlyph />
          </span>
          <div className="flex-1">
            <p className="text-sm text-admin-red">{failure.message}</p>
            {/* Each hint is true for its own step only: "the file did not
                upload completely" under a failure to START was a lie, and
                under a failed last step the opposite of the truth. */}
            {canRetry && failure.step === "chunk" && (
              <p className="mt-1 text-xs leading-relaxed text-cream/70">
                {t.uploadWidget.uploadFailedHint}
              </p>
            )}
            {canRetry && failure.step === "mark" && (
              <p className="mt-1 text-xs leading-relaxed text-cream/70">
                {t.uploadWidget.markFailedHint}
              </p>
            )}
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              {canRetry && (
                <button
                  type="button"
                  onClick={tryAgain}
                  className={adminButton({ variant: "secondary", size: "sm" })}
                >
                  {t.uploadWidget.tryAgain}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setFailure(null);
                  setStatus("idle");
                }}
                className={adminButton({ variant: "ghost", size: "sm" })}
              >
                {t.uploadWidget.dismiss}
              </button>
            </div>
            {/* The raw technical text. Hidden by default — it means nothing
                to an editor, but it is the first thing we ask for when they
                report a problem. */}
            {failure.detail && (
              <details className="mt-1.5">
                <summary className="cursor-pointer rounded-sm text-xs text-cream/60 transition-colors hover:text-cream focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70">
                  {t.uploadWidget.technicalDetails}
                </summary>
                <p className="mt-1 break-all font-mono text-xs leading-relaxed text-cream/60">
                  {failure.detail}
                </p>
              </details>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// Small inline glyphs — there's no "upload"/"film" in the site Icon set,
// so these are local to the widget.
function UploadGlyph({ small }: { small?: boolean }) {
  const s = small ? 14 : 20;
  return (
    <svg
      width={s}
      height={s}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={small ? undefined : "text-cream/70"}
      aria-hidden
    >
      <path d="M12 16V4" />
      <path d="m6 10 6-6 6 6" />
      <path d="M4 20h16" />
    </svg>
  );
}

function FilmGlyph() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="text-cream/70"
      aria-hidden
    >
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4" />
    </svg>
  );
}

function CheckGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

function CrossGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}
