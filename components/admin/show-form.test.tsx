/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The show form (#512). What is pinned is what the admin is TOLD: the save
// bar never claims a save that did not happen, a server error appears where
// they are looking with the field at fault focused, renaming a live show
// says what breaks, and nothing is saved while artwork is still uploading.
const h = vi.hoisted(() => ({ upload: vi.fn() }));

vi.mock("@vercel/blob/client", () => ({ upload: h.upload }));
vi.mock("@/lib/i18n/admin-client", async () => {
  const { ru } = await import("@/lib/i18n/admin-dictionaries");
  return { useAdminT: () => ru };
});
// Base UI's Select is a portaled, pointer-driven popup. What the form relies
// on is its onValueChange contract, so each option becomes a plain button
// that calls it. A BUTTON on purpose: clicking it fires no `input` event, so
// a pick can only reach the form through onValueChange — the real Select
// fires none either, which is exactly why the form used to miss it.
vi.mock("@/components/ui/select", () => ({
  Select: ({
    items,
    onValueChange,
    children,
  }: {
    items: Record<string, string>;
    onValueChange: (v: string) => void;
    children: React.ReactNode;
  }) => (
    <div>
      {Object.keys(items).map((value) => (
        <button key={value} type="button" onClick={() => onValueChange(value)}>
          {`pick:${value}`}
        </button>
      ))}
      {children}
    </div>
  ),
  SelectTrigger: ({ id, children }: { id?: string; children: React.ReactNode }) => (
    <button type="button" id={id}>
      {children}
    </button>
  ),
  SelectValue: () => null,
  SelectContent: () => null,
  SelectItem: () => null,
}));

import { ru } from "@/lib/i18n/admin-dictionaries";
import type { AdminFormState } from "@/app/admin/actions";
import { SHOW_FORM_SECTIONS } from "./show-form-sections";
import {
  EMPTY_SHOW_FORM,
  ShowForm,
  renamesPublishedShow,
  type ShowFormValues,
} from "./show-form";

type Action = (prev: AdminFormState, fd: FormData) => Promise<AdminFormState>;

const SAVED: ShowFormValues = {
  title: "Test Show",
  slug: "test-show",
  description: "A test description.",
  posterImageUrl: "https://store.public.blob.vercel-storage.com/shows/poster-a.png",
  heroImageUrl: "",
  genre: "drama",
  status: "published",
  orientation: "horizontal",
  justReleased: false,
  popularNow: true,
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
beforeEach(() => {
  h.upload.mockReset();
});

function renderEdit(action: Action, values: Partial<ShowFormValues> = {}) {
  return render(
    <ShowForm action={action} mode="edit" defaultValues={{ ...SAVED, ...values }} />,
  );
}
function renderCreate(action: Action = async () => ({ status: "idle" })) {
  return render(
    <ShowForm action={action} mode="create" defaultValues={EMPTY_SHOW_FORM} cancelHref="/admin" />,
  );
}

const title = () => screen.getByRole("textbox", { name: /^Название/ }) as HTMLInputElement;
const slug = () => screen.getByRole("textbox", { name: /Адрес страницы/ }) as HTMLInputElement;
const bar = () => screen.getByRole("status");
const form = () => title().closest("form") as HTMLFormElement;
const type = (el: HTMLElement, value: string) => fireEvent.input(el, { target: { value } });
async function submit() {
  await act(async () => {
    fireEvent.submit(form());
  });
}

describe("ShowForm — the save bar tells the truth", () => {
  it("claims nothing on a blank new form — and offers to create, not to save", () => {
    renderCreate();
    expect(bar()).toBeEmptyDOMElement();
    expect(screen.queryByText(ru.saveBar.saved)).toBeNull();
    expect(screen.getByRole("button", { name: ru.showForm.createShow })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: ru.saveBar.cancel })).toHaveAttribute("href", "/admin");
  });

  it("claims nothing on an untouched edit form either", () => {
    renderEdit(async () => ({ status: "ok" }));
    expect(bar()).toBeEmptyDOMElement();
    expect(screen.getByRole("button", { name: ru.showForm.saveChanges })).toBeInTheDocument();
  });

  it("says 'unsaved' after typing", () => {
    renderEdit(async () => ({ status: "ok" }));
    type(title(), "Test Show 2");
    expect(bar()).toHaveTextContent(ru.saveBar.unsaved);
  });

  it("says 'unsaved' after the status alone is switched", () => {
    // The riskiest control on the form, and the one the old bar missed: a
    // select emits no `input` event.
    renderEdit(async () => ({ status: "ok" }));
    fireEvent.click(screen.getByRole("button", { name: "pick:draft" }));
    expect(bar()).toHaveTextContent(ru.saveBar.unsaved);
  });

  it("says 'unsaved' after the video format alone is switched", () => {
    renderEdit(async () => ({ status: "ok" }));
    fireEvent.click(screen.getByRole("button", { name: "pick:vertical" }));
    expect(bar()).toHaveTextContent(ru.saveBar.unsaved);
  });

  it("does not call a re-pick of the current option an edit", () => {
    renderEdit(async () => ({ status: "ok" }));
    fireEvent.click(screen.getByRole("button", { name: "pick:published" }));
    fireEvent.click(screen.getByRole("button", { name: "pick:horizontal" }));
    expect(bar()).toBeEmptyDOMElement();
  });

  it("says 'saving' while the save is in flight, then 'saved'", async () => {
    let release!: (state: AdminFormState) => void;
    const action = vi.fn<Action>(
      () =>
        new Promise<AdminFormState>((resolve) => {
          release = resolve;
        }),
    );
    renderEdit(action);
    type(title(), "Test Show 2");

    await submit();
    expect(bar()).toHaveTextContent(ru.saveBar.saving);
    expect(bar()).not.toHaveTextContent(ru.saveBar.saved);

    await act(async () => {
      release({ status: "ok" });
    });
    expect(bar()).toHaveTextContent(ru.saveBar.saved);
  });

  it("keeps an edit typed DURING the save as 'unsaved' after it lands", async () => {
    let release!: (state: AdminFormState) => void;
    renderEdit(
      () =>
        new Promise<AdminFormState>((resolve) => {
          release = resolve;
        }),
    );
    type(title(), "Test Show 2");
    await submit();
    // Not part of the save that is already on its way.
    type(title(), "Test Show 3");
    await act(async () => {
      release({ status: "ok" });
    });
    expect(bar()).toHaveTextContent(ru.saveBar.unsaved);
  });
});

describe("ShowForm — what is submitted", () => {
  it("sends every field, the selects' values and both artwork links", async () => {
    const action = vi.fn<Action>(async () => ({ status: "ok" }));
    renderEdit(action);
    type(title(), "Test Show 2");
    fireEvent.click(screen.getByRole("button", { name: "pick:draft" }));
    fireEvent.click(screen.getByRole("button", { name: "pick:vertical" }));

    await submit();

    const sent = Object.fromEntries(action.mock.calls[0][1].entries());
    expect(sent).toEqual({
      title: "Test Show 2",
      slug: "test-show",
      description: "A test description.",
      genre: "drama",
      posterImageUrl: SAVED.posterImageUrl,
      heroImageUrl: "",
      status: "draft",
      orientation: "vertical",
      popularNow: "on",
    });
  });

  it("follows the title with a suggested address on a new show until the address is typed by hand", () => {
    renderCreate();
    type(title(), "Тестовый Сериал");
    expect(slug().value).toBe("testovyy-serial");

    type(slug(), "my-own");
    type(title(), "Другое название");
    expect(slug().value).toBe("my-own");
  });

  it("never rewrites the address of an existing show from its title", () => {
    renderEdit(async () => ({ status: "ok" }));
    type(title(), "A Completely New Title");
    expect(slug().value).toBe("test-show");
  });
});

describe("ShowForm — a server error", () => {
  it("shows the reason next to the save bar and keeps what was typed", async () => {
    renderEdit(async () => ({ status: "error", code: "publish_branch_not_ready" }));
    type(title(), "Test Show 2");

    await submit();

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(ru.formErrors.publishBranchNotReady);
    // In the sticky block with the bar — not in the page flow under the
    // last panel, where it used to be off-screen.
    expect(alert.closest(".sticky")!.contains(bar())).toBe(true);
    expect(bar()).toHaveTextContent(ru.saveBar.notSaved);
    expect(title().value).toBe("Test Show 2");
    // No field is blamed for a publish-guard error.
    expect(slug()).not.toHaveAttribute("aria-invalid");
    expect(document.activeElement).not.toBe(slug());
  });

  it("puts a taken address at the field: marked, focused, and named as possibly a deleted show's", async () => {
    // A draft: renaming a published show adds its own warning (below).
    renderEdit(async () => ({ status: "error", code: "slug_taken" }), { status: "draft" });
    type(slug(), "taken-slug");

    await submit();

    expect(screen.getByRole("alert")).toHaveTextContent(ru.formErrors.showSlugTaken);
    expect(slug()).toHaveAttribute("aria-invalid", "true");
    expect(document.activeElement).toBe(slug());
    // The generic "slug taken" line is not shown a second time.
    expect(screen.queryByText(ru.formErrors.slugTaken)).toBeNull();
  });

  it("retires the error as soon as the admin edits again", async () => {
    renderEdit(async () => ({ status: "error", code: "slug_taken" }), { status: "draft" });
    await submit();
    expect(screen.getByRole("alert")).toBeInTheDocument();

    type(slug(), "another-slug");

    expect(screen.queryByRole("alert")).toBeNull();
    expect(slug()).not.toHaveAttribute("aria-invalid");
    expect(bar()).toHaveTextContent(ru.saveBar.unsaved);
  });
});

describe("ShowForm — renaming a live show", () => {
  it("says which links stop opening once the address of a PUBLISHED show is changed", () => {
    renderEdit(async () => ({ status: "ok" }));
    expect(screen.queryByText(ru.showForm.slugChangeWarning("test-show"))).toBeNull();

    type(slug(), "test-show-renamed");
    const warning = screen.getByText(ru.showForm.slugChangeWarning("test-show"));
    expect(warning).toHaveTextContent("/shows/test-show");
    expect(warning).toHaveTextContent("/watch/test-show");

    // A warning, not a block: putting the address back clears it.
    type(slug(), "test-show");
    expect(screen.queryByText(ru.showForm.slugChangeWarning("test-show"))).toBeNull();
  });

  it("stays quiet for a draft and for a new show", () => {
    renderEdit(async () => ({ status: "ok" }), { status: "draft" });
    type(slug(), "renamed");
    expect(screen.queryByText(ru.showForm.slugChangeWarning("test-show"))).toBeNull();
    cleanup();

    renderCreate();
    type(slug(), "brand-new");
    expect(screen.queryByText(ru.showForm.slugChangeWarning(""))).toBeNull();
  });

  it("is keyed on the SAVED status, not on the one picked in the form", () => {
    // "Unpublish and rename" in one save breaks the same links.
    renderEdit(async () => ({ status: "ok" }));
    fireEvent.click(screen.getByRole("button", { name: "pick:draft" }));
    type(slug(), "renamed");
    expect(screen.getByText(ru.showForm.slugChangeWarning("test-show"))).toBeInTheDocument();
  });

  it("renamesPublishedShow — the rule itself", () => {
    const saved = { status: "published" as const, slug: "test-show" };
    expect(renamesPublishedShow("edit", saved, "other")).toBe(true);
    expect(renamesPublishedShow("edit", saved, "test-show")).toBe(false);
    expect(renamesPublishedShow("edit", saved, " test-show ")).toBe(false);
    expect(renamesPublishedShow("edit", { ...saved, status: "draft" }, "other")).toBe(false);
    expect(renamesPublishedShow("create", saved, "other")).toBe(false);
  });
});

describe("ShowForm — artwork still uploading", () => {
  it("refuses to save, says why, and saves once the upload is done", async () => {
    let finish!: (result: { url: string }) => void;
    h.upload.mockReturnValue(
      new Promise<{ url: string }>((resolve) => {
        finish = resolve;
      }),
    );
    const action = vi.fn<Action>(async () => ({ status: "ok" }));
    renderEdit(action);

    await act(async () => {
      fireEvent.change(screen.getByLabelText(ru.showForm.posterLabel), {
        target: { files: [new File(["x"], "new.png", { type: "image/png" })] },
      });
    });
    await submit();

    expect(action).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(ru.showForm.uploadInProgress);

    const NEW = "https://store.public.blob.vercel-storage.com/shows/poster-new.png";
    await act(async () => {
      finish({ url: NEW });
    });
    // The notice goes with the upload; the new artwork is an unsaved edit.
    expect(screen.queryByText(ru.showForm.uploadInProgress)).toBeNull();
    expect(bar()).toHaveTextContent(ru.saveBar.unsaved);

    await submit();
    expect(action).toHaveBeenCalledTimes(1);
    expect(action.mock.calls[0][1].get("posterImageUrl")).toBe(NEW);
  });
});

describe("ShowForm — leaving with unsaved work", () => {
  function unload() {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  }

  it("lets an untouched form go and stops the browser once something is typed", () => {
    renderEdit(async () => ({ status: "ok" }));
    expect(unload()).toBe(false);

    type(title(), "Test Show 2");
    expect(unload()).toBe(true);
  });

  it("asks before a link takes the admin away, and stays when they say so", () => {
    const confirm = vi.spyOn(window, "confirm");
    renderCreate();
    type(title(), "Half-typed show");

    const cancel = screen.getByRole("link", { name: ru.saveBar.cancel });
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    act(() => {
      cancel.dispatchEvent(click);
    });

    // The click is held and the panel's own dialog asks — not the browser's.
    expect(click.defaultPrevented).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent(ru.leaveGuard.message);

    fireEvent.click(screen.getByRole("button", { name: ru.leaveGuard.stay }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(title()).toHaveValue("Half-typed show");
  });

  it("still guards after a failed save — nothing was saved, though the form looks clean", async () => {
    renderEdit(async () => ({ status: "error", code: "unknown" }));
    type(title(), "Test Show 2");
    await submit();
    expect(unload()).toBe(true);
  });

  it("stops guarding once the save has landed", async () => {
    renderEdit(async () => ({ status: "ok" }));
    type(title(), "Test Show 2");
    await submit();
    expect(unload()).toBe(false);
  });
});

describe("ShowForm — labels and anchors", () => {
  it("names every control: the two selects answer to their visible labels", () => {
    renderEdit(async () => ({ status: "ok" }));
    expect(screen.getByLabelText(ru.showForm.statusLabel)).toHaveAttribute("id", "status");
    expect(screen.getByLabelText(ru.showForm.orientationLabel)).toHaveAttribute(
      "id",
      "orientation",
    );
    expect(screen.getByRole("group", { name: ru.showForm.homepageRowsLabel })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: ru.showForm.popularNowLabel })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: ru.showForm.justReleasedLabel })).not.toBeChecked();
  });

  it("carries the anchor ids the show page's section nav links to", () => {
    const { container } = renderEdit(async () => ({ status: "ok" }));
    for (const id of Object.values(SHOW_FORM_SECTIONS)) {
      expect(container.querySelector(`section#${id}`)).not.toBeNull();
    }
    expect(SHOW_FORM_SECTIONS).toEqual({
      details: "details",
      artwork: "artwork",
      visibility: "visibility",
    });
  });

  it("speaks plainly: the address field says what it is and where it leads", () => {
    renderEdit(async () => ({ status: "ok" }));
    expect(screen.getByText(ru.showForm.slugHint)).toHaveTextContent("matio.tv/shows/");
    expect(screen.getByText(ru.showForm.artworkTitle).textContent).not.toMatch(/hero/i);
    expect(screen.getByLabelText(ru.showForm.heroLabel)).toBeInTheDocument();
  });
});
