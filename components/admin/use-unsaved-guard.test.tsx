/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/i18n/admin-client", async () => {
  const { ru } = await import("@/lib/i18n/admin-dictionaries");
  return { useAdminT: () => ru };
});

import { ru } from "@/lib/i18n/admin-dictionaries";
import { UnsavedGuard } from "./unsaved-guard";
import { leavesThePage, loadDocument, useUnsavedGuard } from "./use-unsaved-guard";

// The "you have unsaved changes" guard of the show form (#512): which
// clicks count as leaving, that the guard is armed only while there is
// something to lose, and that the question is the panel's own dialog — not
// the browser's window.confirm — with "stay" losing nothing and "leave"
// going where the click was going.

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const HERE = "https://matio.test/admin/shows/abc";

function anchor(href: string, attrs: Record<string, string> = {}) {
  const a = document.createElement("a");
  a.setAttribute("href", href);
  for (const [k, v] of Object.entries(attrs)) a.setAttribute(k, v);
  return a;
}
const plain = {
  button: 0,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  defaultPrevented: false,
};

describe("leavesThePage", () => {
  it("is true for a plain click on a link to another page", () => {
    expect(leavesThePage(plain, anchor("https://matio.test/admin"), HERE)).toBe(true);
    expect(
      leavesThePage(plain, anchor("https://matio.test/admin/shows/abc/seasons/s1"), HERE),
    ).toBe(true);
    expect(leavesThePage(plain, anchor("https://elsewhere.test/"), HERE)).toBe(true);
    // Same path, different query: the list's filter tabs.
    expect(leavesThePage(plain, anchor(`${HERE}?status=draft`), HERE)).toBe(true);
  });

  it("is false for the page's own section links — only the #fragment changes", () => {
    expect(leavesThePage(plain, anchor(`${HERE}#episodes`), HERE)).toBe(false);
    expect(leavesThePage(plain, anchor(`${HERE}#cast`), `${HERE}#details`)).toBe(false);
  });

  it("is false for anything that does not navigate THIS tab", () => {
    const other = "https://matio.test/shows/test-show";
    expect(leavesThePage(plain, anchor(other, { target: "_blank" }), HERE)).toBe(false);
    expect(leavesThePage(plain, anchor(other, { download: "" }), HERE)).toBe(false);
    expect(leavesThePage({ ...plain, metaKey: true }, anchor(other), HERE)).toBe(false);
    expect(leavesThePage({ ...plain, ctrlKey: true }, anchor(other), HERE)).toBe(false);
    expect(leavesThePage({ ...plain, shiftKey: true }, anchor(other), HERE)).toBe(false);
    expect(leavesThePage({ ...plain, altKey: true }, anchor(other), HERE)).toBe(false);
    // Middle click opens a new tab.
    expect(leavesThePage({ ...plain, button: 1 }, anchor(other), HERE)).toBe(false);
    // Someone already refused this click.
    expect(leavesThePage({ ...plain, defaultPrevented: true }, anchor(other), HERE)).toBe(false);
  });

  it("is true for an explicit target=_self", () => {
    expect(
      leavesThePage(plain, anchor("https://matio.test/admin", { target: "_self" }), HERE),
    ).toBe(true);
  });

  it("is false for links that are not pages", () => {
    expect(leavesThePage(plain, anchor("mailto:someone@example.invalid"), HERE)).toBe(false);
    expect(leavesThePage(plain, anchor("https://matio.test/admin"), "not a url")).toBe(false);
  });
});

const navigate = vi.fn();

function Guarded({ active }: { active: boolean }) {
  return (
    <div>
      <UnsavedGuard active={active} navigate={navigate} />
      <a href="/admin">
        <span>Shows</span>
      </a>
      <a href="#episodes">Episodes</a>
      <button type="button">Not a link</button>
    </div>
  );
}

function click(el: Element) {
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  act(() => {
    el.dispatchEvent(event);
  });
  return event;
}
function unload() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event;
}
const question = () => screen.queryByRole("alertdialog");

describe("UnsavedGuard", () => {
  afterEach(() => navigate.mockReset());

  it("does nothing while there is nothing to lose", () => {
    const confirm = vi.spyOn(window, "confirm");
    render(<Guarded active={false} />);

    expect(click(screen.getByText("Shows")).defaultPrevented).toBe(false);
    expect(unload().defaultPrevented).toBe(false);
    expect(question()).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("holds a click that leaves the page and asks in the panel's own dialog — also for a click inside the link", () => {
    const confirm = vi.spyOn(window, "confirm");
    render(<Guarded active />);

    // The click lands on the <span> inside the <a>.
    expect(click(screen.getByText("Shows")).defaultPrevented).toBe(true);

    const dialog = question()!;
    expect(dialog).toHaveTextContent(ru.leaveGuard.title);
    // Portaled outside the shell's lang: it must say Russian itself.
    expect(dialog.closest("[lang]")).toHaveAttribute("lang", "ru");
    expect(dialog).toHaveTextContent(ru.leaveGuard.message);
    // Never the browser's own box: its buttons cannot be translated.
    expect(confirm).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("'stay' closes the question, goes nowhere and keeps guarding", () => {
    render(<Guarded active />);
    click(screen.getByText("Shows"));

    fireEvent.click(screen.getByRole("button", { name: ru.leaveGuard.stay }));

    expect(question()).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
    expect(unload().defaultPrevented).toBe(true);
    // And the next click is asked about again.
    expect(click(screen.getByText("Shows")).defaultPrevented).toBe(true);
    expect(question()).not.toBeNull();
  });

  it("'leave' goes where the click was going, and the browser does not ask a second time on unload", () => {
    render(<Guarded active />);
    click(screen.getByText("Shows"));

    fireEvent.click(screen.getByRole("button", { name: ru.leaveGuard.leave }));

    expect(navigate).toHaveBeenCalledTimes(1);
    expect(new URL(navigate.mock.calls[0][0] as string).pathname).toBe("/admin");
    expect(question()).toBeNull();
    // The document now unloads: the browser's own box would be the same
    // question again.
    expect(unload().defaultPrevented).toBe(false);
  });

  it("never asks about a section link or a button", () => {
    render(<Guarded active />);

    expect(click(screen.getByText("Episodes")).defaultPrevented).toBe(false);
    expect(click(screen.getByText("Not a link")).defaultPrevented).toBe(false);
    expect(question()).toBeNull();
  });

  it("stops a reload or a closed tab with the browser's own prompt", () => {
    render(<Guarded active />);
    expect(unload().defaultPrevented).toBe(true);
  });

  it("is disarmed when the work is saved and when the form goes away", () => {
    const { rerender, unmount } = render(<Guarded active />);
    const link = screen.getByText("Shows");

    rerender(<Guarded active={false} />);
    expect(click(link).defaultPrevented).toBe(false);
    expect(unload().defaultPrevented).toBe(false);

    rerender(<Guarded active />);
    unmount();
    expect(unload().defaultPrevented).toBe(false);
  });

  it("drops an open question when the work is saved meanwhile", () => {
    const { rerender } = render(<Guarded active />);
    click(screen.getByText("Shows"));
    expect(question()).not.toBeNull();

    rerender(<Guarded active={false} />);

    expect(question()).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe("useUnsavedGuard", () => {
  it("leave() without a held click does nothing", () => {
    const go = vi.fn();
    const { result } = renderHook(() => useUnsavedGuard(true, go));

    expect(result.current.leaving).toBeNull();
    act(() => result.current.leave());

    expect(go).not.toHaveBeenCalled();
    // Still armed: nothing was agreed to.
    expect(unload().defaultPrevented).toBe(true);
  });

  it("with no navigate given (the show form), a confirmed leave is a document load of the held link", () => {
    // jsdom cannot load another document, and window.location cannot be
    // spied on, but it does carry out a same-document (#fragment) load. So
    // the held link is another page while the click is held, and by the
    // time the admin confirms the test has moved to that page's path: the
    // only way location.hash can then change is window.location.assign.
    const start = window.location.href;
    const { result } = renderHook(() => useUnsavedGuard(true));
    const target = new URL("/admin/shows/next#cast", start).href;
    const link = document.body.appendChild(anchor(target));

    try {
      click(link);
      expect(result.current.leaving).toBe(target);

      window.history.pushState(null, "", "/admin/shows/next");
      expect(window.location.hash).toBe("");
      act(() => result.current.leave());

      expect(result.current.leaving).toBeNull();
      expect(window.location.href).toBe(target);
    } finally {
      link.remove();
      window.history.pushState(null, "", start);
    }
  });
});

describe("loadDocument", () => {
  it("is a document load of the held link — location.assign, not a client-side transition", () => {
    const location = { assign: vi.fn() };
    loadDocument("https://matio.test/admin", location);
    expect(location.assign).toHaveBeenCalledWith("https://matio.test/admin");
  });
});
