/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { en, ru } from "@/lib/i18n/admin-dictionaries";

// The RU | EN toggle in the admin header — the only language switch left in
// the web app. It flips the panel optimistically (context + cookie) and lets
// the server action reconcile; the server action is mocked, the provider is
// real.
const h = vi.hoisted(() => ({ refresh: vi.fn(), setAdminLocale: vi.fn(async () => {}) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: h.refresh }) }));
vi.mock("@/lib/i18n/admin-actions", () => ({ setAdminLocale: h.setAdminLocale }));

import { AdminLocaleProvider, useAdminT } from "@/lib/i18n/admin-client";
import { AdminLocaleSwitcher } from "./locale-switcher";

afterEach(() => {
  cleanup();
  h.refresh.mockClear();
  h.setAdminLocale.mockClear();
});

function Probe() {
  return <p data-testid="probe">{useAdminT().nav.shows}</p>;
}

function renderSwitcher(locale: "ru" | "en" = "ru") {
  render(
    <AdminLocaleProvider locale={locale}>
      <AdminLocaleSwitcher />
      <Probe />
    </AdminLocaleProvider>,
  );
}

describe("AdminLocaleSwitcher", () => {
  it("is a named group of two toggle buttons, the current one pressed", () => {
    renderSwitcher("ru");
    const group = screen.getByRole("group", { name: ru.language.switchAria });
    const [ruButton, enButton] = Array.from(group.querySelectorAll("button"));
    expect(ruButton).toHaveTextContent("ru");
    expect(ruButton).toHaveAttribute("aria-pressed", "true");
    expect(enButton).toHaveAttribute("aria-pressed", "false");
    expect(ruButton).toHaveAttribute("title", ru.language.ru);
    expect(enButton).toHaveAttribute("title", ru.language.en);
  });

  it("a press flips the whole panel at once and asks the server to remember it", async () => {
    renderSwitcher("ru");
    expect(screen.getByTestId("probe")).toHaveTextContent(ru.nav.shows);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /en/i, pressed: false }));
    });

    expect(screen.getByTestId("probe")).toHaveTextContent(en.nav.shows);
    expect(screen.getByRole("group", { name: en.language.switchAria })).toBeInTheDocument();
    expect(h.setAdminLocale).toHaveBeenCalledWith("en");
    expect(h.refresh).toHaveBeenCalled();
  });

  it("pressing the current language does nothing", async () => {
    renderSwitcher("en");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { pressed: true }));
    });
    expect(h.setAdminLocale).not.toHaveBeenCalled();
    expect(screen.getByTestId("probe")).toHaveTextContent(en.nav.shows);
  });

  it("each button is a 32px target with a keyboard focus ring", () => {
    renderSwitcher();
    for (const button of screen.getAllByRole("button")) {
      expect(button).toHaveClass("h-8");
      expect(button.className).toContain("focus-visible:ring-2");
      expect(button).toHaveAttribute("type", "button");
    }
  });
});
