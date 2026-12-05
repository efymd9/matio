/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", async () => await import("@/tools/test/next-link-probe"));
vi.mock("@/lib/i18n/admin-client", async () => {
  const { ru } = await import("@/lib/i18n/admin-dictionaries");
  return { useAdminT: () => ru };
});

import { ru } from "@/lib/i18n/admin-dictionaries";
import type { AdminFormState } from "@/app/admin/actions";
import { ActorForm, EMPTY_ACTOR_FORM, saveBarStatus } from "./actor-form";

// The virtual-actor form (#512): the shared save bar tells the truth — it
// claims nothing on a blank create form, says "Saving…" while the action
// runs and "Saved" only after an ok answer — and changing the page address
// of an existing actor warns that the old /actors/<slug> stops opening.
// Fixtures are fake.

afterEach(cleanup);

type Action = (prev: AdminFormState, fd: FormData) => Promise<AdminFormState>;

const SAVED = {
  name: "Test Actor",
  slug: "test-actor",
  tagline: "",
  bio: "",
  avatarImageUrl: "",
};

const saveBarText = () =>
  screen
    .getAllByRole("status")
    .map((el) => el.textContent ?? "")
    .join("|");

function renderEdit(action: Action, linked = false) {
  render(
    <ActorForm
      action={action}
      mode="edit"
      defaultValues={SAVED}
      linkedFromPublishedShow={linked}
    />,
  );
  return {
    slug: screen.getByLabelText(new RegExp(ru.actorForm.slugLabel.replace(/[()]/g, "\\$&"))) as HTMLInputElement,
    name: screen.getByLabelText(new RegExp(ru.actorForm.nameLabel)) as HTMLInputElement,
    submit: () => fireEvent.submit(screen.getByRole("button", { name: ru.actorForm.saveChanges }).closest("form")!),
  };
}

describe("saveBarStatus", () => {
  it("maps the action's answer onto the save bar", () => {
    expect(saveBarStatus({ status: "idle" })).toBe("idle");
    expect(saveBarStatus({ status: "ok" })).toBe("ok");
    expect(saveBarStatus({ status: "error", code: "slug_taken" })).toBe("error");
  });
});

describe("ActorForm", () => {
  it("a blank create form claims nothing was saved", () => {
    render(
      <ActorForm action={vi.fn()} mode="create" defaultValues={EMPTY_ACTOR_FORM} cancelHref="/admin/actors" />,
    );

    expect(saveBarText()).not.toContain(ru.saveBar.saved);
    expect(screen.getByRole("button", { name: ru.actorForm.createActor })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: ru.saveBar.cancel }).getAttribute("href")).toBe(
      "/admin/actors",
    );
  });

  it("typing in create mode fills the address from the name, and the bar says there are unsaved changes", () => {
    render(<ActorForm action={vi.fn()} mode="create" defaultValues={EMPTY_ACTOR_FORM} />);
    const name = screen.getByLabelText(new RegExp(ru.actorForm.nameLabel)) as HTMLInputElement;

    fireEvent.input(name, { target: { value: "Test Actor" } });
    fireEvent.change(name, { target: { value: "Test Actor" } });

    expect(saveBarText()).toContain(ru.saveBar.unsaved);
    expect((screen.getByDisplayValue("test-actor") as HTMLInputElement).name).toBe("slug");
    // A new actor has no old address to warn about.
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("says Saving… while the action runs, then Saved — never before", async () => {
    let finish: (s: AdminFormState) => void = () => {};
    const action = vi.fn(() => new Promise<AdminFormState>((resolve) => (finish = resolve)));
    const f = renderEdit(action);
    fireEvent.input(f.name, { target: { value: "Test Actor 2" } });

    await act(async () => f.submit());

    expect(saveBarText()).toContain(ru.saveBar.saving);
    expect(saveBarText()).not.toContain(ru.saveBar.saved);
    expect(screen.getByRole("button", { name: ru.saveBar.saving })).toBeDisabled();

    await act(async () => finish({ status: "ok" }));

    expect(saveBarText()).toContain(ru.saveBar.saved);
    expect(action).toHaveBeenCalledTimes(1);
  });

  it("an error keeps what was typed, explains itself, and the bar says not saved", async () => {
    const f = renderEdit(async () => ({ status: "error", code: "slug_taken" }));
    fireEvent.change(f.slug, { target: { value: "taken-address" } });

    await act(async () => f.submit());

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(ru.formErrors.slugTaken);
    // The bar says «fix the error above»: the error is pinned with it, in
    // the same sticky block — not in the page flow under the photo panel.
    const barLine = screen
      .getAllByRole("status")
      .find((el) => el.textContent?.includes(ru.saveBar.notSaved));
    expect(barLine).toBeDefined();
    expect(alert.closest(".sticky")!.contains(barLine!)).toBe(true);
    expect(saveBarText()).toContain(ru.saveBar.notSaved);
    expect(f.slug.value).toBe("taken-address");
  });

  it("changing an existing actor's address warns that the old one stops opening; putting it back clears the warning", () => {
    const f = renderEdit(vi.fn());

    expect(screen.queryByRole("note")).toBeNull();
    fireEvent.change(f.slug, { target: { value: "new-address" } });

    const note = screen.getByRole("note");
    expect(note).toHaveTextContent(ru.actorForm.slugChangeWarning("/actors/test-actor", false));
    expect(f.slug).toHaveAttribute("aria-describedby", note.id);

    fireEvent.change(f.slug, { target: { value: "test-actor" } });
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("for an actor on a published show the warning also names the sitemap and the show pages", () => {
    const f = renderEdit(vi.fn(), true);

    fireEvent.change(f.slug, { target: { value: "new-address" } });

    expect(screen.getByRole("note")).toHaveTextContent(
      ru.actorForm.slugChangeWarning("/actors/test-actor", true),
    );
    expect(ru.actorForm.slugChangeWarning("/x", true)).not.toBe(
      ru.actorForm.slugChangeWarning("/x", false),
    );
  });
});
