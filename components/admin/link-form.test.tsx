/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/i18n/admin-client", async () => {
  const { ru } = await import("@/lib/i18n/admin-dictionaries");
  return { useAdminT: () => ru };
});

import { ru } from "@/lib/i18n/admin-dictionaries";
import type { CreateLinkState } from "@/app/admin/links/actions";
import { LinkForm, type LinkTargetShow } from "./link-form";

// The tracked-link generator (#512). The bug it pins: a <form action>
// submit made React reset the form after every result — the typed name
// vanished on an error, and the two controlled selects snapped back to
// their first option in the DOM while the preview kept the admin's pick, so
// a resubmit could store a link to "/" + instagram. jsdom runs the same
// form-reset algorithm, so these assertions failed on the old form.

afterEach(cleanup);

const SHOWS: LinkTargetShow[] = [
  { slug: "test-show", title: "Test Show", status: "published" },
  { slug: "draft-show", title: "Draft Show", status: "draft" },
];

type Action = (prev: CreateLinkState, fd: FormData) => Promise<CreateLinkState>;

function setup(action: Action) {
  render(<LinkForm action={action} shows={SHOWS} origin="https://matio.test" />);
  const name = screen.getByLabelText(new RegExp(ru.links.nameLabel)) as HTMLInputElement;
  const target = screen.getByLabelText(new RegExp(ru.links.targetLabel)) as HTMLSelectElement;
  const source = screen.getByLabelText(new RegExp("utm_source")) as HTMLSelectElement;
  const campaign = screen.getByLabelText(new RegExp("utm_campaign")) as HTMLInputElement;
  const submit = () => fireEvent.submit(name.form!);
  return { name, target, source, campaign, submit };
}

function fill(f: ReturnType<typeof setup>) {
  fireEvent.change(f.name, { target: { value: "Test reel" } });
  fireEvent.change(f.target, { target: { value: "watch:test-show" } });
  fireEvent.change(f.source, { target: { value: "tiktok" } });
  fireEvent.change(f.campaign, { target: { value: "test-campaign" } });
}

describe("LinkForm", () => {
  it("an error keeps what the admin typed and picked — and the resubmit posts the pick, not the first option", async () => {
    const posted: Array<Record<string, FormDataEntryValue | null>> = [];
    const action = vi.fn(async (_prev: CreateLinkState, fd: FormData): Promise<CreateLinkState> => {
      posted.push({ name: fd.get("name"), target: fd.get("target"), source: fd.get("source") });
      return { status: "error", code: "unknown" };
    });
    const f = setup(action);
    fill(f);

    await act(async () => f.submit());

    expect(screen.getByRole("alert")).toHaveTextContent(ru.links.errUnknown);
    expect(f.name.value).toBe("Test reel");
    expect(f.target.value).toBe("watch:test-show");
    expect(f.source.value).toBe("tiktok");

    await act(async () => f.submit());

    expect(posted).toEqual([
      { name: "Test reel", target: "watch:test-show", source: "tiktok" },
      { name: "Test reel", target: "watch:test-show", source: "tiktok" },
    ]);
  });

  it("a success clears only the name: the target, source and campaign stay for the next link", async () => {
    const f = setup(async () => ({ status: "ok" }));
    fill(f);

    await act(async () => f.submit());

    expect(screen.getByText(ru.links.createdOk)).toHaveAttribute("role", "status");
    expect(f.name.value).toBe("");
    expect(f.target.value).toBe("watch:test-show");
    expect(f.source.value).toBe("tiktok");
    expect(f.campaign.value).toBe("test-campaign");
    // The preview still shows the link just made.
    expect(
      screen.getByText(
        "https://matio.test/watch/test-show?utm_source=tiktok&utm_medium=social&utm_campaign=test-campaign",
      ),
    ).toBeInTheDocument();
  });

  it("locks the form while the link is being created, so a double click creates one link", async () => {
    let finish: (s: CreateLinkState) => void = () => {};
    const action = vi.fn(() => new Promise<CreateLinkState>((resolve) => (finish = resolve)));
    const f = setup(action);
    fill(f);

    await act(async () => f.submit());

    const busy = screen.getByRole("button", { name: ru.links.submitPending });
    expect(busy).toBeDisabled();
    expect(f.name).toBeDisabled();
    expect(f.target).toBeDisabled();
    fireEvent.click(busy);
    expect(action).toHaveBeenCalledTimes(1);

    await act(async () => finish({ status: "ok" }));
    expect(screen.getByRole("button", { name: ru.links.submit })).not.toBeDisabled();
  });

  it("groups the targets: published shows, then drafts under a warning label, each show's player next to its page", () => {
    const f = setup(async () => ({ status: "idle" }));

    const groups = f.target.querySelectorAll("optgroup");
    expect([...groups].map((g) => g.label)).toEqual([
      ru.links.targetGroupPublished,
      ru.links.targetGroupUnpublished,
    ]);
    expect([...groups[0].querySelectorAll("option")].map((o) => o.value)).toEqual([
      "watch:test-show",
      "show:test-show",
    ]);
    expect([...groups[1].querySelectorAll("option")].map((o) => o.value)).toEqual([
      "watch:draft-show",
      "show:draft-show",
    ]);
    expect(within(f.target).getByRole("option", { name: ru.links.targetHome })).toBeTruthy();
  });

  it("warns when the picked target is a show that is not published, and only then", () => {
    const f = setup(async () => ({ status: "idle" }));

    expect(screen.queryByText(ru.links.targetUnpublishedWarning)).toBeNull();
    fireEvent.change(f.target, { target: { value: "show:draft-show" } });
    expect(screen.getByText(ru.links.targetUnpublishedWarning)).toBeInTheDocument();
    fireEvent.change(f.target, { target: { value: "watch:test-show" } });
    expect(screen.queryByText(ru.links.targetUnpublishedWarning)).toBeNull();
  });

  it("a custom path and a custom source are posted and previewed in their canonical form", async () => {
    const posted: Array<Record<string, FormDataEntryValue | null>> = [];
    const f = setup(async (_prev, fd) => {
      posted.push(Object.fromEntries(fd.entries()));
      return { status: "ok" };
    });
    fireEvent.change(f.name, { target: { value: "Test post" } });
    fireEvent.change(f.target, { target: { value: "custom" } });
    fireEvent.change(screen.getByLabelText(new RegExp(ru.links.customPathLabel)), {
      target: { value: "/Ideas" },
    });
    fireEvent.change(f.source, { target: { value: "custom" } });
    fireEvent.change(screen.getByRole("textbox", { name: ru.links.sourceLabel }), {
      target: { value: "Pinterest" },
    });
    fireEvent.change(screen.getByLabelText(new RegExp("utm_medium")), {
      target: { value: "Paid" },
    });
    fireEvent.change(f.campaign, { target: { value: "Test Campaign" } });

    expect(
      screen.getByText(
        "https://matio.test/ideas?utm_source=pinterest&utm_medium=paid&utm_campaign=testcampaign",
      ),
    ).toBeInTheDocument();

    await act(async () => f.submit());

    expect(posted[0]).toMatchObject({
      target: "custom",
      customPath: "/Ideas",
      source: "custom",
      customSource: "Pinterest",
      medium: "Paid",
      campaign: "Test Campaign",
    });
  });

  it("an invalid custom path shows no preview", () => {
    const f = setup(async () => ({ status: "idle" }));
    fireEvent.change(f.target, { target: { value: "custom" } });
    fireEvent.change(screen.getByLabelText(new RegExp(ru.links.customPathLabel)), {
      target: { value: "//evil.example" },
    });
    fireEvent.change(f.campaign, { target: { value: "test" } });
    expect(screen.queryByText(/utm_campaign=test/)).toBeNull();
  });

  it("a blank-looking name is refused in the browser, with the dictionary's words", () => {
    const f = setup(async () => ({ status: "idle" }));
    expect(f.name).toHaveAttribute("pattern", ".*\\S.*");
    expect(f.name).toHaveAttribute("title", ru.links.errNameRequired);
    expect(f.name).toBeRequired();
  });
});
