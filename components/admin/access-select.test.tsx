/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { en, ru, type AdminLocale } from "@/lib/i18n/admin-dictionaries";

// The two "who can watch" selects, rendered with the REAL components/ui/
// select (#512). Two things are pinned: the closed trigger shows the tier's
// label and never the raw enum, and the season page's instant select — the
// paywall setting — tells the admin whether the change took, putting the
// old value back when it did not.
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/lib/i18n/admin-actions", () => ({ setAdminLocale: async () => {} }));

import { AdminLocaleProvider } from "@/lib/i18n/admin-client";
import { AccessFormSelect, EpisodeAccessSelect } from "./access-select";

afterEach(cleanup);

const ta = ru.accessSelect;
const LABEL = ta.rowAria(3);

function inLocale(locale: AdminLocale, ui: ReactNode) {
  return render(<AdminLocaleProvider locale={locale}>{ui}</AdminLocaleProvider>);
}

// How a mouse picks an option: Base UI commits a click only when the press
// STARTED on the item.
async function pick(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole("combobox"));
  });
  const option = await screen.findByRole("option", { name });
  await act(async () => {
    fireEvent.pointerDown(option, { pointerType: "mouse" });
    fireEvent.click(option);
  });
}

const DICTS = [
  ["ru", ru],
  ["en", en],
] as const;
const TIERS = ["free", "member", "subscriber"] as const;

describe("EpisodeAccessSelect — the instant select in a season row", () => {
  it.each(DICTS)("the closed trigger shows the %s label, never the raw tier", (locale, t) => {
    for (const tier of TIERS) {
      inLocale(
        locale,
        <EpisodeAccessSelect value={tier} onChange={async () => ({ ok: true })} label={LABEL} />,
      );
      const trigger = screen.getByRole("combobox");
      expect(trigger).toHaveTextContent(t.accessSelect[tier]);
      expect(trigger.textContent).not.toContain(tier);
      cleanup();
    }
  });

  it("is named after its episode — every row has one", () => {
    inLocale("ru", <EpisodeAccessSelect value="free" onChange={async () => ({ ok: true })} label={LABEL} />);
    expect(screen.getByRole("combobox", { name: LABEL })).toBeTruthy();
  });

  it("sends the picked tier to the action and says it was saved", async () => {
    const onChange = vi.fn(async () => ({ ok: true as const }));
    inLocale("ru", <EpisodeAccessSelect value="subscriber" onChange={onChange} label={LABEL} />);
    expect(screen.queryByRole("status")).toBeNull();

    await pick(ta.free);

    expect(onChange).toHaveBeenCalledWith("free");
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(ta.saved));
    expect(screen.getByRole("combobox")).toHaveTextContent(ta.free);
  });

  it("puts the stored tier back and says so when the write did not take", async () => {
    // This is the paywall setting: a select left showing a tier that was
    // never saved is worse than an error.
    inLocale(
      "ru",
      <EpisodeAccessSelect
        value="subscriber"
        onChange={async () => ({ ok: false })}
        label={LABEL}
      />,
    );

    await pick(ta.free);

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(ta.notSaved));
    expect(screen.getByRole("combobox")).toHaveTextContent(ta.subscriber);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("treats a thrown action the same way — no masked error page for a failed pick", async () => {
    // A rejection inside a transition otherwise re-throws during render and
    // replaces the whole season page with the error boundary.
    inLocale(
      "ru",
      <EpisodeAccessSelect
        value="member"
        onChange={async () => {
          throw new Error("Minified React error #441");
        }}
        label={LABEL}
      />,
    );

    await pick(ta.subscriber);

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(ta.notSaved));
    expect(screen.getByRole("combobox")).toHaveTextContent(ta.member);
    expect(screen.getByRole("alert").textContent).not.toContain("Minified");
  });

  it("keeps the trigger focusable while a write runs, and ignores a second pick", async () => {
    // A native button that turns disabled under focus drops focus to <body>:
    // a keyboard admin would restart Tab from the top on every row.
    let release!: (r: { ok: boolean }) => void;
    const onChange = vi.fn(
      () =>
        new Promise<{ ok: boolean }>((resolve) => {
          release = resolve;
        }),
    );
    inLocale("ru", <EpisodeAccessSelect value="subscriber" onChange={onChange} label={LABEL} />);

    await pick(ta.free);
    const trigger = screen.getByRole("combobox");
    expect(trigger).not.toBeDisabled();
    expect(trigger).toHaveAttribute("aria-busy", "true");

    await pick(ta.member);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("free");
    expect(screen.getByRole("combobox")).toHaveTextContent(ta.free);

    await act(async () => {
      release({ ok: true });
    });
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(ta.saved));
    expect(screen.getByRole("combobox")).toHaveAttribute("aria-busy", "false");
    expect(screen.getByRole("combobox")).toHaveTextContent(ta.free);
  });

  it("clears the previous outcome when the admin picks again", async () => {
    const onChange = vi
      .fn<(access: string) => Promise<{ ok: boolean }>>()
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce({ ok: true });
    inLocale("ru", <EpisodeAccessSelect value="subscriber" onChange={onChange} label={LABEL} />);

    await pick(ta.free);
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());

    await pick(ta.member);
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(ta.saved));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("combobox")).toHaveTextContent(ta.member);
  });

  it("follows the server's value when it changes under it", () => {
    // The revalidated render after a save, or a change made in another
    // tab: useState alone would keep showing the first value for ever.
    const view = inLocale(
      "ru",
      <EpisodeAccessSelect value="free" onChange={async () => ({ ok: true })} label={LABEL} />,
    );
    view.rerender(
      <AdminLocaleProvider locale="ru">
        <EpisodeAccessSelect
          value="subscriber"
          onChange={async () => ({ ok: true })}
          label={LABEL}
        />
      </AdminLocaleProvider>,
    );
    expect(screen.getByRole("combobox")).toHaveTextContent(ta.subscriber);
  });
});

describe("AccessFormSelect — inside the episode form", () => {
  it.each(DICTS)("the closed trigger shows the %s label, never the raw tier", (locale, t) => {
    for (const tier of TIERS) {
      inLocale(locale, <AccessFormSelect name="access" defaultValue={tier} />);
      const trigger = screen.getByRole("combobox");
      expect(trigger).toHaveTextContent(t.accessSelect[tier]);
      expect(trigger.textContent).not.toContain(tier);
      cleanup();
    }
  });

  it("puts the id on the trigger, so a <label htmlFor> names the control", () => {
    inLocale(
      "ru",
      <>
        <label htmlFor="access">{ta.whoCanWatch}</label>
        <AccessFormSelect id="access" name="access" defaultValue="free" />
      </>,
    );
    expect(screen.getByRole("combobox", { name: ta.whoCanWatch })).toHaveAttribute(
      "id",
      "access",
    );
  });

  it("submits the picked tier through its hidden input", async () => {
    const { container } = inLocale(
      "ru",
      <AccessFormSelect name="access" defaultValue="subscriber" />,
    );
    const hidden = () =>
      container.querySelector<HTMLInputElement>('input[type="hidden"][name="access"]');
    expect(hidden()?.value).toBe("subscriber");

    await pick(ta.member);

    await waitFor(() => expect(hidden()?.value).toBe("member"));
  });

  it("tells the host form about a pick — a select fires no input event of its own", async () => {
    // TypedActionForm clears its "Saved" line when the form hears `input`.
    // Without this a tier changed after a save sat under a standing
    // «Сохранено».
    const heard = vi.fn();
    inLocale(
      "ru",
      <form onInput={heard}>
        <AccessFormSelect name="access" defaultValue="subscriber" />
      </form>,
    );
    expect(heard).not.toHaveBeenCalled();

    await pick(ta.free);

    await waitFor(() => expect(heard).toHaveBeenCalled());
  });
});
