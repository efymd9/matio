import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { en, ru, type AdminDict, type AdminLocale } from "@/lib/i18n/admin-dictionaries";

// The two admin primitives that fetch their own copy on the server (#512).
// They are thin: read the request's admin dictionary, hand the labels to the
// universal *View twin. What can go wrong is the wiring — a label from the
// wrong key, or a locale that does not reach it — so that is what is pinned,
// by calling the async components and inspecting the element they return.
const h = vi.hoisted(() => ({ locale: "ru" as AdminLocale }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/i18n/admin-server", () => ({
  getAdminDict: async () => ({
    locale: h.locale,
    t: (h.locale === "en" ? en : ru) as AdminDict,
  }),
}));

import { DangerPanelView, EpisodeStatusBadgeView } from "./ui";
import { DangerPanel, EpisodeStatusBadge } from "./ui-server";

type AnyElement = ReactElement<Record<string, unknown>>;

beforeEach(() => {
  h.locale = "ru";
});

describe("DangerPanel", () => {
  it.each([
    ["ru", ru],
    ["en", en],
  ] as const)("passes the %s dictionary's danger-zone label to the view", async (locale, t) => {
    h.locale = locale;
    const child = <button type="button">x</button>;
    const el = (await DangerPanel({
      description: "Удаление нельзя отменить.",
      children: child,
    })) as AnyElement;

    expect(el.type).toBe(DangerPanelView);
    expect(el.props.label).toBe(t.adminUi.dangerZone);
    expect(el.props.description).toBe("Удаление нельзя отменить.");
    expect(el.props.children).toBe(child);
  });
});

describe("EpisodeStatusBadge", () => {
  it.each([
    ["ru", ru],
    ["en", en],
  ] as const)("passes all four %s state labels and the state to the view", async (locale, t) => {
    h.locale = locale;
    const el = (await EpisodeStatusBadge({ state: "processing" })) as AnyElement;

    expect(el.type).toBe(EpisodeStatusBadgeView);
    expect(el.props.state).toBe("processing");
    expect(el.props.labels).toEqual({
      none: t.adminUi.noVideo,
      processing: t.adminUi.processing,
      ready: t.adminUi.ready,
      errored: t.adminUi.error,
    });
  });

  it("the four labels are four different words", async () => {
    const el = (await EpisodeStatusBadge({ state: "ready" })) as AnyElement;
    const labels = Object.values(el.props.labels as Record<string, string>);
    expect(new Set(labels).size).toBe(4);
  });
});
