/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The artwork field of the show and actor forms. Its history is a data-loss
// bug (#512): the input carrying the URL was `disabled` while an upload ran,
// a disabled control is left out of FormData, and the server read the
// missing key as "artwork cleared" — it wiped the column and deleted the
// live file. So the contract pinned first is what the FORM SUBMITS while an
// upload is in flight.
const h = vi.hoisted(() => ({ upload: vi.fn() }));

vi.mock("@vercel/blob/client", () => ({ upload: h.upload }));
vi.mock("@/lib/i18n/admin-client", async () => {
  const { ru } = await import("@/lib/i18n/admin-dictionaries");
  return { useAdminT: () => ru };
});

import { ARTWORK_MAX_BYTES } from "@/lib/artwork-upload";
import { ru } from "@/lib/i18n/admin-dictionaries";
import { ImageUploadField } from "./image-upload-field";

const OLD_URL = "https://store.public.blob.vercel-storage.com/shows/poster-old.png";
const NEW_URL = "https://store.public.blob.vercel-storage.com/shows/poster-new.png";

afterEach(cleanup);
beforeEach(() => {
  h.upload.mockReset();
});

function Harness({
  initial = OLD_URL,
  onUploadingChange,
  onChange,
}: {
  initial?: string;
  onUploadingChange?: (uploading: boolean) => void;
  onChange?: (v: string) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <form data-testid="form">
      <ImageUploadField
        label="Постер"
        name="posterImageUrl"
        value={value}
        onChange={(v) => {
          setValue(v);
          onChange?.(v);
        }}
        onUploadingChange={onUploadingChange}
        ratio="poster"
        hint="Портрет 2:3"
      />
    </form>
  );
}

const fileInput = () => screen.getByLabelText("Постер") as HTMLInputElement;
const urlInput = () =>
  screen.getByRole("textbox", { name: ru.imageUpload.urlAria("Постер") }) as HTMLInputElement;
const submitted = () =>
  new FormData(screen.getByTestId("form") as HTMLFormElement).get("posterImageUrl");

function png(name = "poster.png", size?: number): File {
  const file = new File(["x"], name, { type: "image/png" });
  if (size !== undefined) Object.defineProperty(file, "size", { value: size });
  return file;
}

async function choose(file: File) {
  await act(async () => {
    fireEvent.change(fileInput(), { target: { files: [file] } });
  });
}

describe("ImageUploadField — what the form submits", () => {
  it("still submits the CURRENT link while an upload is running", async () => {
    // An upload that never settles: the save happens mid-upload.
    h.upload.mockReturnValue(new Promise(() => {}));
    const onUploadingChange = vi.fn();
    render(<Harness onUploadingChange={onUploadingChange} />);

    await choose(png());

    expect(h.upload).toHaveBeenCalledTimes(1);
    expect(onUploadingChange).toHaveBeenCalledWith(true);
    // The visible field is locked for the duration…
    expect(urlInput()).toHaveAttribute("readonly");
    // …and the form still carries the old artwork, not a missing key.
    expect(submitted()).toBe(OLD_URL);
  });

  it("submits an empty string, not a missing key, when the artwork is cleared", () => {
    render(<Harness />);
    fireEvent.change(urlInput(), { target: { value: "" } });
    expect(submitted()).toBe("");
  });

  it("writes the uploaded file's link into the field and reports the upload over", async () => {
    h.upload.mockResolvedValue({ url: NEW_URL });
    const onUploadingChange = vi.fn();
    const onChange = vi.fn();
    render(<Harness onUploadingChange={onUploadingChange} onChange={onChange} />);

    await choose(png("My Poster (final).png"));

    // The path is pinned by the token route: shows/poster-<safe name>.
    expect(h.upload.mock.calls[0][0]).toBe("shows/poster-My-Poster-final-.png");
    expect(h.upload.mock.calls[0][2]).toMatchObject({
      access: "public",
      handleUploadUrl: "/api/admin/upload-image",
      contentType: "image/png",
    });
    expect(onChange).toHaveBeenCalledWith(NEW_URL);
    expect(onUploadingChange.mock.calls).toEqual([[true], [false]]);
    expect(submitted()).toBe(NEW_URL);
    expect(urlInput()).not.toHaveAttribute("readonly");
  });

  it("lets the admin paste a link by hand", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.change(urlInput(), { target: { value: "/shows/legacy.png" } });
    expect(onChange).toHaveBeenCalledWith("/shows/legacy.png");
    expect(submitted()).toBe("/shows/legacy.png");
  });
});

describe("ImageUploadField — what it refuses before uploading", () => {
  it("says which formats are accepted and never starts the upload", async () => {
    render(<Harness />);
    await choose(new File(["<svg/>"], "logo.svg", { type: "image/svg+xml" }));

    expect(screen.getByRole("alert")).toHaveTextContent(ru.imageUpload.unsupportedType);
    expect(h.upload).not.toHaveBeenCalled();
    expect(submitted()).toBe(OLD_URL);
  });

  it("says the file is over 15 MB and never starts the upload", async () => {
    render(<Harness />);
    await choose(png("huge.png", ARTWORK_MAX_BYTES + 1));

    expect(screen.getByRole("alert")).toHaveTextContent(ru.imageUpload.tooLarge);
    expect(h.upload).not.toHaveBeenCalled();
  });

  it("takes a file of exactly 15 MB", async () => {
    h.upload.mockResolvedValue({ url: NEW_URL });
    render(<Harness />);
    await choose(png("edge.png", ARTWORK_MAX_BYTES));
    expect(h.upload).toHaveBeenCalledTimes(1);
  });

  it("states the formats and the size cap up front, and offers only those types in the picker", () => {
    render(<Harness />);
    expect(screen.getByText(ru.imageUpload.formatHint)).toBeInTheDocument();
    expect(ru.imageUpload.formatHint).toMatch(/AVIF/);
    expect(ru.imageUpload.formatHint).toMatch(/15/);
    expect(fileInput()).toHaveAttribute(
      "accept",
      "image/png,image/jpeg,image/webp,image/avif,image/gif",
    );
  });
});

describe("ImageUploadField — a failed upload", () => {
  it("speaks the admin's language; the vendor's text is only under 'technical details'", async () => {
    const VENDOR = "Vercel Blob: Failed to retrieve the client token";
    h.upload.mockRejectedValue(new Error(VENDOR));
    const onUploadingChange = vi.fn();
    render(<Harness onUploadingChange={onUploadingChange} />);

    await choose(png());

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(ru.imageUpload.uploadFailed);
    // The raw sentence is present for whoever debugs it — inside <details>.
    const raw = screen.getByText(VENDOR);
    expect(raw.closest("details")).not.toBeNull();
    expect(screen.getByText(ru.uploadWidget.technicalDetails).tagName).toBe("SUMMARY");
    // The old artwork is untouched and the form is told the upload is over.
    expect(submitted()).toBe(OLD_URL);
    expect(onUploadingChange.mock.calls).toEqual([[true], [false]]);
  });

  it("shows no 'technical details' when the failure carries no text", async () => {
    h.upload.mockRejectedValue("nope");
    render(<Harness />);
    await choose(png());

    expect(screen.getByRole("alert")).toHaveTextContent(ru.imageUpload.uploadFailed);
    expect(screen.queryByText(ru.uploadWidget.technicalDetails)).toBeNull();
  });

  it("can be dismissed", async () => {
    h.upload.mockRejectedValue(new Error("boom"));
    render(<Harness />);
    await choose(png());

    fireEvent.click(screen.getByRole("button", { name: ru.imageUpload.dismiss }));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("ImageUploadField — the preview", () => {
  it("shows the picture, and says so when its link does not open", () => {
    render(<Harness />);
    const img = screen.getByAltText(ru.imageUpload.altPreview("Постер"));
    expect(img).toHaveAttribute("src", OLD_URL);

    fireEvent.error(img);
    expect(screen.getByText(ru.imageUpload.couldntLoadUrl)).toBeInTheDocument();
  });

  it("invites a drop when there is no artwork, and uploads a dropped file", async () => {
    h.upload.mockResolvedValue({ url: NEW_URL });
    render(<Harness initial="" />);
    const prompt = screen.getByText(ru.imageUpload.dropImage, { exact: false });
    expect(prompt).toHaveTextContent(ru.imageUpload.orBrowse);

    const dropZone = prompt.closest("label")!;
    fireEvent.dragOver(dropZone);
    expect(dropZone.className).toContain("border-gold/70");
    fireEvent.dragLeave(dropZone);
    expect(dropZone.className).not.toContain("bg-gold/[0.06]");

    await act(async () => {
      fireEvent.drop(dropZone, { dataTransfer: { files: [png("dropped.png")] } });
    });
    expect(h.upload.mock.calls[0][0]).toBe("shows/poster-dropped.png");
    expect(submitted()).toBe(NEW_URL);
  });

  it("uploads an actor avatar under the actors folder", async () => {
    h.upload.mockResolvedValue({ url: NEW_URL });
    render(
      <ImageUploadField
        label="Аватар"
        name="avatarImageUrl"
        value=""
        onChange={() => {}}
        ratio="avatar"
        hint=""
      />,
    );
    await act(async () => {
      fireEvent.change(screen.getByLabelText("Аватар"), {
        target: { files: [png("face.png")] },
      });
    });
    expect(h.upload.mock.calls[0][0]).toBe("actors/avatar-face.png");
  });
});
