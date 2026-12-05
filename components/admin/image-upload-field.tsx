"use client";

import { upload } from "@vercel/blob/client";
import { useId, useRef, useState } from "react";
import { Icon } from "@/components/site/icon";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ARTWORK_ACCEPT, checkArtworkFile } from "@/lib/artwork-upload";
import { useAdminT } from "@/lib/i18n/admin-client";
import { cn } from "@/lib/utils";

type Status = "idle" | "uploading" | "error";

// What went wrong, as the admin reads it: one line in their language and,
// only for a failure we cannot name, the vendor's own text behind a
// "technical details" disclosure.
type UploadError = { message: string; detail?: string };

// Drag-and-drop artwork field for the show and actor forms. `value` /
// `onChange` drive the form's controlled artwork state; a drop streams the
// file straight to Vercel Blob via @vercel/blob/client and the URL it
// returns is written back into the same field, so the existing
// createShow/updateShow server action persists it unchanged. The link input
// stays below as a fallback for same-origin paths (e.g. a legacy
// /shows/*.png). Note: an arbitrary external host won't render through
// next/image on the public pages — only uploaded Blob URLs and same-origin
// paths are served there.
//
// Raw <img> for the preview (not next/image): the source is admin-entered or
// freshly-uploaded and arbitrary (any host), so it can't pass next/image's
// remotePatterns allowlist. Auth-gated, low-traffic preview — raw img is the
// right tool here; the public surfaces use next/image (and the Blob host is
// allowlisted in next.config.ts for them).
export function ImageUploadField({
  label,
  name,
  value,
  onChange,
  onUploadingChange,
  ratio,
  hint,
}: {
  label: string;
  name: string;
  value: string;
  onChange: (v: string) => void;
  /** Told when an upload starts and when it ends (either way), so the host
   *  form can refuse to save in between. */
  onUploadingChange?: (uploading: boolean) => void;
  ratio: "poster" | "hero" | "avatar";
  hint: string;
}) {
  const t = useAdminT();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<Status>("idle");
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<UploadError | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [broken, setBroken] = useState(false);

  const trimmed = value.trim();
  const uploading = status === "uploading";

  async function handleFile(file: File | null) {
    if (!file) return;
    // Checked here, before a byte is sent: the token route enforces the same
    // list and the same 15 MB, but its refusal comes back as the vendor's
    // English text after the whole file has been uploaded.
    const problem = checkArtworkFile(file);
    if (problem) {
      setStatus("error");
      setError({
        message:
          problem === "too_large"
            ? t.imageUpload.tooLarge
            : t.imageUpload.unsupportedType,
      });
      if (inputRef.current) inputRef.current.value = "";
      return;
    }
    setStatus("uploading");
    setError(null);
    setProgress(0);
    setBroken(false);
    onUploadingChange?.(true);

    try {
      // Sanitise the filename for a clean pathname; the server adds a random
      // suffix (addRandomSuffix) so this never collides or overwrites.
      // The prefix must stay in lockstep with UPLOAD_PATH in
      // app/api/admin/upload-image/route.ts — the token issuer pins it.
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]+/g, "-");
      const pathPrefix =
        ratio === "avatar" ? "actors/avatar" : `shows/${ratio}`;
      const result = await upload(`${pathPrefix}-${safeName}`, file, {
        access: "public",
        handleUploadUrl: "/api/admin/upload-image",
        contentType: file.type,
        onUploadProgress: (e) => setProgress(e.percentage),
      });
      onChange(result.url);
      setStatus("idle");
    } catch (err) {
      // The vendor's client turns every refusal of the token route (signed
      // out, a server fault, a missing store) into one and the same English
      // sentence, so there is nothing to tell apart here: one line of advice
      // in the admin's language, the raw text only for whoever debugs it.
      setStatus("error");
      setError({
        message: t.imageUpload.uploadFailed,
        detail: err instanceof Error && err.message ? err.message : undefined,
      });
    } finally {
      onUploadingChange?.(false);
      // Allow re-selecting the same file after a remove/replace.
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  const boxRatio =
    ratio === "poster"
      ? "aspect-[2/3] w-full max-w-[200px]"
      : ratio === "avatar"
        ? "aspect-square w-full max-w-[200px]"
        : "aspect-video w-full";

  return (
    <div className="space-y-2.5">
      <Label htmlFor={inputId} className="text-cream/85">
        {label}
      </Label>

      <input
        ref={inputRef}
        id={inputId}
        type="file"
        accept={ARTWORK_ACCEPT}
        className="peer sr-only"
        disabled={uploading}
        onChange={(e) => handleFile(e.target.files?.[0] ?? null)}
      />

      {/* The preview box is also the drop target + click-to-browse surface. */}
      <label
        htmlFor={inputId}
        onDragOver={(e) => {
          e.preventDefault();
          if (!uploading) setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (!uploading) handleFile(e.dataTransfer.files?.[0] ?? null);
        }}
        className={cn(
          "group relative block cursor-pointer overflow-hidden rounded-xl border bg-black/40 transition-colors peer-focus-visible:border-gold/70 peer-focus-visible:ring-2 peer-focus-visible:ring-gold/70",
          boxRatio,
          dragOver
            ? "border-gold/70 bg-gold/[0.06]"
            : "border-white/10 hover:border-white/25",
          uploading && "cursor-wait",
        )}
      >
        {trimmed && !broken ? (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={trimmed}
              alt={t.imageUpload.altPreview(label)}
              className="absolute inset-0 h-full w-full object-cover"
              onError={() => setBroken(true)}
            />
            {/* Hover scrim prompting replace — hidden while uploading. */}
            {!uploading && (
              <div className="absolute inset-0 flex items-center justify-center bg-black/0 opacity-0 transition-all duration-150 group-hover:bg-black/55 group-hover:opacity-100">
                <span className="flex items-center gap-1.5 text-xs font-semibold text-cream">
                  <UploadGlyph />
                  {t.imageUpload.dropOrClickToReplace}
                </span>
              </div>
            )}
          </>
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-3 text-center">
            <span
              className={cn(
                "flex size-9 items-center justify-center rounded-full bg-white/[0.06]",
                broken ? "text-admin-red" : "text-cream/55",
              )}
            >
              <Icon name={broken ? "close" : "info"} size={15} />
            </span>
            <span className="text-xs font-semibold text-cream/75">
              {broken ? t.imageUpload.couldntLoadUrl : t.imageUpload.dropImage}
              {!broken && (
                <span className="text-gold"> {t.imageUpload.orBrowse}</span>
              )}
            </span>
          </div>
        )}

        {/* Upload progress overlay */}
        {uploading && (
          <div
            role="status"
            aria-live="polite"
            className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-black/70 px-4"
          >
            <div className="h-1.5 w-full max-w-[140px] overflow-hidden rounded-full bg-white/[0.12]">
              <div
                className="h-full rounded-full bg-gold transition-[width] duration-200 ease-out"
                style={{ width: `${progress}%` }}
              />
            </div>
            <span className="font-mono text-xs text-cream/75">
              {t.imageUpload.uploadingPercent(progress.toFixed(0))}
            </span>
          </div>
        )}

        {/* Aspect-ratio chip */}
        <span className="pointer-events-none absolute right-2 top-2 rounded-[3px] bg-black/60 px-1.5 py-0.5 font-mono text-[11px] text-cream/75 backdrop-blur-md">
          {ratio === "poster" ? "2:3" : ratio === "avatar" ? "1:1" : "≈21:9"}
        </span>
      </label>

      {/* What the form SUBMITS. A hidden input, because a hidden input is
          never disabled: the visible link field below is locked while an
          upload runs, and a locked (disabled) control is left out of
          FormData — which the server read as "the admin cleared the
          artwork", wiped the column and deleted the live file (#512). During
          an upload this still carries the CURRENT link; onChange only runs
          once the upload has succeeded. */}
      <input type="hidden" name={name} value={value} />

      {/* The link itself — filled in after an upload, editable for a paste
          or a legacy /shows/*.png path. No `name`: the hidden input above is
          the one that submits. */}
      <Input
        value={value}
        readOnly={uploading}
        aria-label={t.imageUpload.urlAria(label)}
        onChange={(e) => {
          onChange(e.target.value);
          setBroken(false);
          if (status === "error") setStatus("idle");
        }}
        placeholder={t.imageUpload.urlPlaceholder}
        className="font-mono text-xs read-only:cursor-wait read-only:opacity-60"
      />

      <div className="space-y-0.5 text-xs text-cream/55">
        {hint ? <p>{hint}</p> : null}
        <p>{t.imageUpload.formatHint}</p>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-admin-red/30 bg-admin-red/[0.07] px-3 py-2"
        >
          <span className="mt-0.5 shrink-0 text-admin-red">
            <Icon name="close" size={13} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-xs text-admin-red">{error.message}</p>
            {error.detail ? (
              <details className="mt-1 text-xs text-cream/60">
                <summary className="cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70">
                  {t.uploadWidget.technicalDetails}
                </summary>
                <p className="mt-1 break-words font-mono">{error.detail}</p>
              </details>
            ) : null}
            <button
              type="button"
              onClick={() => {
                setError(null);
                setStatus("idle");
              }}
              className="mt-0.5 inline-flex min-h-8 items-center rounded-sm text-xs font-medium text-cream/65 transition-colors hover:text-cream focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70"
            >
              {t.imageUpload.dismiss}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// Local upload glyph — the site Icon set has no "upload" entry (same reason
// the Mux upload widget defines its own).
function UploadGlyph() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M12 16V4" />
      <path d="m6 10 6-6 6 6" />
      <path d="M4 20h16" />
    </svg>
  );
}
