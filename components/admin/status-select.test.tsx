/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { en, ru, type AdminLocale } from "@/lib/i18n/admin-dictionaries";

// The bug the owner saw on every admin dropdown (#512): Base UI's
// <Select.Value> prints the raw VALUE unless the Root is handed `items`, so
// the closed trigger read `published` / `horizontal` in a Russian panel. The
// popup is never opened for the label checks — the trigger is what the admin
// sees nine times out of ten. Rendered with the REAL components/ui/select:
// a mock is exactly what let this bug through (fork-panel.test.tsx mocks
// the module, and its triggers render nothing).
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/lib/i18n/admin-actions", () => ({ setAdminLocale: async () => {} }));

import { AdminLocaleProvider } from "@/lib/i18n/admin-client";
import { StatusSelect } from "./status-select";
import { OrientationSelect } from "./orientation-select";

afterEach(cleanup);

// How a mouse picks an option: Base UI commits a click only when the press
// STARTED on the item (opening can place an item under a cursor that never
// pressed it).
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

function inLocale(locale: AdminLocale, ui: ReactNode) {
  return render(<AdminLocaleProvider locale={locale}>{ui}</AdminLocaleProvider>);
}

const DICTS = [
  ["ru", ru],
  ["en", en],
] as const;

describe("StatusSelect", () => {
  it.each(DICTS)("the closed trigger shows the %s label, never the raw value", (locale, t) => {
    for (const status of ["draft", "published"] as const) {
      inLocale(locale, <StatusSelect name="status" defaultValue={status} />);
      const trigger = screen.getByRole("combobox");
      expect(trigger).toHaveTextContent(t.statusSelect[status]);
      expect(trigger.textContent).not.toContain(status);
      cleanup();
    }
  });

  it("puts the id on the trigger, so a <label htmlFor> names the control", () => {
    render(
      <>
        <label htmlFor="show-status">Статус</label>
        <StatusSelect id="show-status" name="status" defaultValue="draft" />
      </>,
    );
    const trigger = screen.getByRole("combobox", { name: "Статус" });
    expect(trigger).toHaveAttribute("id", "show-status");
  });

  it("submits the value through a hidden input", () => {
    const { container } = render(<StatusSelect name="status" defaultValue="published" />);
    const hidden = container.querySelector<HTMLInputElement>('input[type="hidden"][name="status"]');
    expect(hidden?.value).toBe("published");
  });

  it("a pick updates the trigger, the submitted value and tells the host form", async () => {
    const onValueChange = vi.fn();
    const { container } = render(
      <StatusSelect name="status" defaultValue="draft" onValueChange={onValueChange} />,
    );
    await pick(ru.statusSelect.published);

    expect(onValueChange).toHaveBeenCalledWith("published");
    await waitFor(() =>
      expect(screen.getByRole("combobox")).toHaveTextContent(ru.statusSelect.published),
    );
    expect(
      container.querySelector<HTMLInputElement>('input[type="hidden"][name="status"]')?.value,
    ).toBe("published");
  });
});

describe("OrientationSelect", () => {
  it.each(DICTS)("the closed trigger shows the %s label, never the raw value", (locale, t) => {
    for (const orientation of ["horizontal", "vertical"] as const) {
      inLocale(locale, <OrientationSelect name="orientation" defaultValue={orientation} />);
      const trigger = screen.getByRole("combobox");
      expect(trigger).toHaveTextContent(t.orientationSelect[orientation]);
      expect(trigger.textContent).not.toContain(orientation);
      cleanup();
    }
  });

  it("puts the id on the trigger, so a <label htmlFor> names the control", () => {
    render(
      <>
        <label htmlFor="show-orientation">Формат видео</label>
        <OrientationSelect id="show-orientation" name="orientation" defaultValue="vertical" />
      </>,
    );
    expect(screen.getByRole("combobox", { name: "Формат видео" })).toHaveAttribute(
      "id",
      "show-orientation",
    );
  });

  it("a pick updates the trigger, the submitted value and tells the host form", async () => {
    const onValueChange = vi.fn();
    const { container } = render(
      <OrientationSelect
        name="orientation"
        defaultValue="horizontal"
        onValueChange={onValueChange}
      />,
    );
    await pick(ru.orientationSelect.vertical);

    expect(onValueChange).toHaveBeenCalledWith("vertical");
    await waitFor(() =>
      expect(screen.getByRole("combobox")).toHaveTextContent(ru.orientationSelect.vertical),
    );
    expect(
      container.querySelector<HTMLInputElement>('input[type="hidden"][name="orientation"]')
        ?.value,
    ).toBe("vertical");
  });

  it("works without an onValueChange — the prop is optional", async () => {
    render(<OrientationSelect name="orientation" defaultValue="horizontal" />);
    await pick(ru.orientationSelect.vertical);
    await waitFor(() =>
      expect(screen.getByRole("combobox")).toHaveTextContent(ru.orientationSelect.vertical),
    );
  });
});

// The option lists are portaled into <body>, outside the shell's lang and
// colour scheme (<html> says "en"): each popup carries both itself, so a
// screen reader voices «Черновик» in Russian.
describe("the portaled option lists", () => {
  async function openList() {
    await act(async () => {
      fireEvent.click(screen.getByRole("combobox"));
    });
    return screen.findByRole("listbox");
  }

  it.each([
    ["StatusSelect", <StatusSelect key="s" name="status" defaultValue="draft" />],
    ["OrientationSelect", <OrientationSelect key="o" name="orientation" defaultValue="vertical" />],
  ] as const)("%s carries the panel's lang and dark scheme", async (_name, ui) => {
    inLocale("en", ui);
    const list = await openList();
    const popup = list.closest("[lang]");
    expect(popup).toHaveAttribute("lang", "en");
    expect(popup).toHaveClass("scheme-dark");
    cleanup();

    render(ui);
    expect((await openList()).closest("[lang]")).toHaveAttribute("lang", "ru");
  });
});
