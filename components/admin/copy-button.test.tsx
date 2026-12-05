/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/i18n/admin-client", async () => {
  const { ru } = await import("@/lib/i18n/admin-dictionaries");
  return { useAdminT: () => ru };
});

import { ru } from "@/lib/i18n/admin-dictionaries";
import { CopyButton } from "./copy-button";

// The tracked-link copy button (#512): it says "Copied" only when the copy
// happened — to the eye and to a screen reader — and a failed copy says so
// and hands the link over in a selected field.

const URL_VALUE = "https://matio.test/watch/test-show?utm_source=ig&utm_medium=social&utm_campaign=test";
const writeText = vi.fn();

function setClipboard(value: unknown) {
  Object.defineProperty(navigator, "clipboard", { value, configurable: true });
}

function setExecCommand(impl: () => boolean) {
  Object.defineProperty(document, "execCommand", { value: vi.fn(impl), configurable: true });
}

beforeEach(() => {
  writeText.mockReset();
  setClipboard({ writeText });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const button = () => screen.getByRole("button", { name: ru.links.copyAria("Test link") });

describe("CopyButton", () => {
  it("copies with the Clipboard API, shows and announces Copied, then goes back", async () => {
    vi.useFakeTimers();
    writeText.mockResolvedValue(undefined);
    render(<CopyButton value={URL_VALUE} name="Test link" />);

    await act(async () => {
      fireEvent.click(button());
    });

    expect(writeText).toHaveBeenCalledWith(URL_VALUE);
    expect(button()).toHaveTextContent(ru.links.copied);
    expect(screen.getByRole("status")).toHaveTextContent(ru.links.copied);
    expect(screen.queryByRole("alert")).toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(1700);
    });
    expect(button()).toHaveTextContent(ru.links.copy);
    expect(screen.getByRole("status")).toHaveTextContent("");
  });

  it("falls back to execCommand where the Clipboard API is missing, and believes it only when it says true", async () => {
    setClipboard(undefined);
    setExecCommand(() => true);
    render(<CopyButton value={URL_VALUE} name="Test link" />);

    await act(async () => {
      fireEvent.click(button());
    });

    expect(document.execCommand).toHaveBeenCalledWith("copy");
    expect(screen.getByRole("status")).toHaveTextContent(ru.links.copied);
    // The helper textarea is gone again.
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("a failed copy is never reported as copied: it says so and offers the link selected in a field", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    setExecCommand(() => false);
    render(<CopyButton value={URL_VALUE} name="Test link" />);

    await act(async () => {
      fireEvent.click(button());
    });

    expect(screen.getByRole("status")).toHaveTextContent("");
    expect(button()).toHaveTextContent(ru.links.copy);
    expect(screen.getByRole("alert")).toHaveTextContent(ru.links.copyFailed);
    const field = screen.getByLabelText(ru.links.copyManualLabel("Test link")) as HTMLInputElement;
    expect(field.value).toBe(URL_VALUE);
    expect(field.readOnly).toBe(true);
    expect(document.activeElement).toBe(field);
    expect(field.selectionStart).toBe(0);
    expect(field.selectionEnd).toBe(URL_VALUE.length);
  });

  it("an execCommand that throws is a failure too, and a later success clears it", async () => {
    setClipboard(undefined);
    setExecCommand(() => {
      throw new Error("not allowed");
    });
    render(<CopyButton value={URL_VALUE} name="Test link" />);

    await act(async () => {
      fireEvent.click(button());
    });
    expect(screen.getByRole("alert")).toHaveTextContent(ru.links.copyFailed);

    setClipboard({ writeText });
    writeText.mockResolvedValue(undefined);
    await act(async () => {
      fireEvent.click(button());
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent(ru.links.copied);
  });

  it("names the link it copies, starting with the visible word", () => {
    render(<CopyButton value={URL_VALUE} name="Test link" />);
    expect(button().getAttribute("aria-label")!.startsWith(ru.links.copy)).toBe(true);
  });
});
