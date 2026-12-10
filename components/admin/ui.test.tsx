/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import Link from "next/link";
import { afterEach, describe, expect, it } from "vitest";

import {
  AdminPageHeader,
  Badge,
  DangerPanelView,
  EmptyState,
  EpisodeReplacementBadgeView,
  EpisodeStatusBadgeView,
  Field,
  Panel,
  QualityBadgeView,
  Spinner,
  adminButton,
  episodeVideoState,
  type BadgeTone,
  type EpisodeStatusLabels,
} from "./ui";

// The universal admin primitives (#512). One module draws every admin
// button, panel, field, badge and page header, for server pages and client
// forms alike — so what is pinned here is the contract the ~20 call sites
// lean on: the landmark and heading structure, the label ↔ control link, the
// error replacing the hint, and the four episode states being distinct.

afterEach(cleanup);

describe("AdminPageHeader", () => {
  it("renders the ancestors as links, outermost first, inside a named breadcrumb landmark", () => {
    render(
      <AdminPageHeader
        crumbs={[
          { label: "Сериалы", href: "/admin" },
          { label: "Алая клятва", href: "/admin/shows/s-1" },
          { label: "Сезон 1" },
        ]}
        crumbsLabel="Путь к странице"
        title="Эпизод 3"
      />,
    );

    const trail = screen.getByRole("navigation", { name: "Путь к странице" });
    const items = within(trail).getAllByRole("listitem");
    expect(items.map((li) => li.textContent?.replace("/", "").trim())).toEqual([
      "Сериалы",
      "Алая клятва",
      "Сезон 1",
    ]);
    const links = within(trail).getAllByRole("link");
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Сериалы", "/admin"],
      ["Алая клятва", "/admin/shows/s-1"],
    ]);
    // A crumb without href is text, not a dead link.
    expect(within(trail).getByText("Сезон 1").tagName).toBe("SPAN");
    // The separators are decoration, kept away from screen readers.
    for (const sep of trail.querySelectorAll("[aria-hidden]")) {
      expect(sep.textContent).toBe("/");
    }
  });

  it("the page's own title is the one h1, not a crumb", () => {
    render(
      <AdminPageHeader
        crumbs={[{ label: "Сериалы", href: "/admin" }]}
        crumbsLabel="Путь к странице"
        title="Алая клятва"
      />,
    );
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Алая клятва",
    );
    expect(
      within(screen.getByRole("navigation")).queryByText("Алая клятва"),
    ).toBeNull();
  });

  it("a top-level page has no breadcrumb landmark at all", () => {
    render(<AdminPageHeader title="Сериалы" crumbs={[]} />);
    expect(screen.queryByRole("navigation")).toBeNull();
    render(<AdminPageHeader title="Актёры" />);
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("renders the kicker, pills, subtitle and actions it is given — and nothing it is not", () => {
    const { container, rerender } = render(
      <AdminPageHeader
        kicker="Каталог"
        title="Сериалы"
        pills={<span data-testid="pill">Опубликован</span>}
        subtitle="Всё, что смотрят зрители"
        actions={<Link href="/admin/shows/new">Новый сериал</Link>}
      />,
    );
    expect(screen.getByText("Каталог")).toBeInTheDocument();
    expect(screen.getByTestId("pill")).toBeInTheDocument();
    expect(screen.getByText("Всё, что смотрят зрители")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Новый сериал" })).toBeInTheDocument();

    rerender(<AdminPageHeader title="Сериалы" />);
    expect(container.querySelector("header")?.textContent).toBe("Сериалы");
  });
});

describe("Panel", () => {
  it("is a section headed by its title, with the kicker, hint and right slot", () => {
    render(
      <Panel
        id="seasons"
        kicker="Структура"
        title="Сезоны"
        hint="Порядок задаёт номер"
        right={<button type="button">Добавить</button>}
      >
        <p>тело</p>
      </Panel>,
    );
    const heading = screen.getByRole("heading", { level: 2, name: "Сезоны" });
    const section = heading.closest("section")!;
    expect(section).toHaveAttribute("id", "seasons");
    expect(within(section).getByText("Структура")).toBeInTheDocument();
    expect(within(section).getByText("Порядок задаёт номер")).toBeInTheDocument();
    expect(within(section).getByRole("button", { name: "Добавить" })).toBeInTheDocument();
    // Without bodyClassName the children are not wrapped.
    expect(within(section).getByText("тело").parentElement).toBe(section);
  });

  it("wraps the body in a div carrying bodyClassName when one is given", () => {
    render(
      <Panel title="Поля" bodyClassName="space-y-5">
        <p>одно</p>
        <p>другое</p>
      </Panel>,
    );
    const body = screen.getByText("одно").parentElement!;
    expect(body.tagName).toBe("DIV");
    expect(body).toHaveClass("space-y-5");
    expect(body).toContainElement(screen.getByText("другое"));
  });

  it("a panel without a kicker or hint renders neither", () => {
    const { container } = render(<Panel title="Голый">x</Panel>);
    expect(container.querySelectorAll("p")).toHaveLength(0);
  });
});

describe("DangerPanelView", () => {
  it("names the danger zone and carries the description and the action", () => {
    render(
      <DangerPanelView label="Опасная зона" description="Удаление нельзя отменить.">
        <button type="button">Удалить сериал</button>
      </DangerPanelView>,
    );
    expect(screen.getByText("Опасная зона")).toBeInTheDocument();
    expect(screen.getByText("Удаление нельзя отменить.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Удалить сериал" })).toBeInTheDocument();
  });
});

describe("Field", () => {
  it("links its label to the control through htmlFor, so the control has a name", () => {
    render(
      <Field label="Название" htmlFor="show-title">
        <input id="show-title" />
      </Field>,
    );
    expect(screen.getByLabelText("Название")).toHaveAttribute("id", "show-title");
  });

  it("shows the hint when there is no error", () => {
    render(
      <Field label="Адрес страницы" htmlFor="slug" hint="Латиница и дефисы">
        <input id="slug" />
      </Field>,
    );
    expect(screen.getByText("Латиница и дефисы")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the error INSTEAD of the hint, as an alert", () => {
    render(
      <Field
        label="Адрес страницы"
        htmlFor="slug"
        hint="Латиница и дефисы"
        error="Такой адрес уже занят"
      >
        <input id="slug" />
      </Field>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Такой адрес уже занят");
    expect(screen.queryByText("Латиница и дефисы")).toBeNull();
  });

  it("marks a required field with a star that a screen reader does not read", () => {
    render(
      <Field label="Название" htmlFor="t" required>
        <input id="t" required />
      </Field>,
    );
    const star = screen.getByText("*");
    expect(star).toHaveAttribute("aria-hidden");
    // The accessible name stays the plain label.
    expect(screen.getByRole("textbox", { name: "Название" })).toBeInTheDocument();
  });
});

describe("Badge", () => {
  const TONES: BadgeTone[] = ["green", "red", "amber", "gold", "neutral"];

  it("gives every tone its own colour classes", () => {
    const classes = TONES.map((tone) => {
      const { container } = render(<Badge tone={tone}>x</Badge>);
      const cls = container.firstElementChild!.className;
      cleanup();
      return cls;
    });
    expect(new Set(classes).size).toBe(TONES.length);
    expect(classes[0]).toContain("text-admin-green");
    expect(classes[1]).toContain("text-admin-red");
    expect(classes[2]).toContain("text-admin-amber");
    expect(classes[3]).toContain("text-gold");
  });

  it("keeps a caller's extra class", () => {
    const { container } = render(
      <Badge tone="gold" className="ml-2">
        Главный
      </Badge>,
    );
    expect(container.firstElementChild).toHaveClass("ml-2");
    expect(container.firstElementChild).toHaveTextContent("Главный");
  });

  it("never prints text smaller than 11px (the admin's floor)", () => {
    const { container } = render(<Badge tone="neutral">x</Badge>);
    expect(container.firstElementChild!.className).not.toMatch(/text-\[(9|10)px\]/);
  });
});

describe("EpisodeStatusBadgeView", () => {
  const LABELS: EpisodeStatusLabels = {
    none: "Нет видео",
    processing: "Обработка",
    ready: "Готово",
    errored: "Ошибка",
  };

  it.each([
    ["none", "Нет видео", "text-cream/70"],
    ["processing", "Обработка", "text-admin-amber"],
    ["ready", "Готово", "text-admin-green"],
    ["errored", "Ошибка", "text-admin-red"],
  ] as const)("%s says %s in its own colour", (state, label, colour) => {
    const { container } = render(<EpisodeStatusBadgeView state={state} labels={LABELS} />);
    const badge = container.firstElementChild!;
    expect(badge).toHaveTextContent(label);
    expect(badge.className).toContain(colour);
  });

  it("pairs every colour with a distinct shape, so the state reads without colour", () => {
    const shapes = (["none", "processing", "ready", "errored"] as const).map((state) => {
      const { container } = render(
        <EpisodeStatusBadgeView state={state} labels={LABELS} />,
      );
      const glyph = container.firstElementChild!.firstElementChild!;
      const shape = glyph.outerHTML.replace(/class="[^"]*"/g, "");
      cleanup();
      return shape;
    });
    expect(new Set(shapes).size).toBe(4);
  });
});

describe("EpisodeReplacementBadgeView (#542)", () => {
  const LABELS = {
    uploading: "Загрузка новой версии начата",
    processing: "Новая версия обрабатывается",
    failed: "Новая версия: ошибка",
  };

  it.each([
    ["uploading", LABELS.uploading, "text-cream/70"],
    ["processing", LABELS.processing, "text-admin-amber"],
    ["failed", LABELS.failed, "text-admin-red"],
  ] as const)("%s says so in its own colour, with its own shape", (state, label, colour) => {
    const { container } = render(<EpisodeReplacementBadgeView state={state} labels={LABELS} />);
    const badge = container.firstElementChild!;
    expect(badge).toHaveTextContent(label);
    expect(badge.className).toContain(colour);
    expect(badge.firstElementChild).not.toBeNull();
  });

  it("draws nothing when no replacement is in flight", () => {
    const { container } = render(<EpisodeReplacementBadgeView state="none" labels={LABELS} />);
    expect(container.firstElementChild).toBeNull();
  });
});

describe("QualityBadgeView (#542)", () => {
  const LABELS = { unknown: "нет данных" };
  const badge = (tier: string | null) => {
    const { container } = render(<QualityBadgeView tier={tier} labels={LABELS} />);
    const el = container.firstElementChild!;
    const out = { text: el.textContent, gold: el.className.includes("text-gold") };
    cleanup();
    return out;
  };

  it("2160p reads 4K, in gold", () => {
    expect(badge("2160p")).toEqual({ text: "4K", gold: true });
  });

  it("the other tiers read as themselves, neutral", () => {
    expect(["1440p", "1080p", "720p"].map(badge)).toEqual([
      { text: "1440p", gold: false },
      { text: "1080p", gold: false },
      { text: "720p", gold: false },
    ]);
  });

  it("no tier recorded — or one Mux adds later — reads «нет данных»", () => {
    expect(badge(null)).toEqual({ text: "нет данных", gold: false });
    expect(badge("audio-only")).toEqual({ text: "нет данных", gold: false });
  });
});

describe("episodeVideoState", () => {
  it("a row without a Mux asset has no video, whatever the status column says", () => {
    // The column DEFAULTS to `processing`: on its own it cannot tell
    // "nothing uploaded" from "transcoding".
    expect(episodeVideoState("processing", false)).toBe("none");
    expect(episodeVideoState("ready", false)).toBe("none");
    expect(episodeVideoState("errored", false)).toBe("none");
  });

  it("with an asset, the status column speaks", () => {
    expect(episodeVideoState("processing", true)).toBe("processing");
    expect(episodeVideoState("ready", true)).toBe("ready");
    expect(episodeVideoState("errored", true)).toBe("errored");
  });
});

describe("EmptyState", () => {
  it("says what is missing and offers the action that fills it", () => {
    render(
      <EmptyState
        title="Сериалов пока нет"
        hint="Создайте первый — он появится здесь"
        action={<Link href="/admin/shows/new">Новый сериал</Link>}
      />,
    );
    expect(screen.getByText("Сериалов пока нет")).toBeInTheDocument();
    expect(screen.getByText("Создайте первый — он появится здесь")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Новый сериал" })).toHaveAttribute(
      "href",
      "/admin/shows/new",
    );
  });

  it("is just the title when there is no hint and no action", () => {
    const { container } = render(<EmptyState title="Пусто" />);
    expect(container.firstElementChild!.children).toHaveLength(1);
  });
});

describe("Spinner", () => {
  it("is decoration — hidden from screen readers, sized by the caller", () => {
    const { container } = render(<Spinner className="size-3" />);
    const svg = container.querySelector("svg")!;
    expect(svg).toHaveAttribute("aria-hidden");
    expect(svg).toHaveClass("size-3");
  });
});

describe("adminButton", () => {
  it("draws each variant differently", () => {
    const variants = ["primary", "secondary", "ghost", "danger"] as const;
    const classes = variants.map((variant) => adminButton({ variant }));
    expect(new Set(classes).size).toBe(variants.length);
    expect(adminButton({ variant: "primary" })).toContain("bg-gold-cta");
    expect(adminButton({ variant: "primary" })).toContain("shadow-cta");
    expect(adminButton({ variant: "danger" })).toContain("text-admin-red");
  });

  it("has two sizes, the smaller still a 32px target", () => {
    expect(adminButton({ size: "sm" })).not.toBe(adminButton({ size: "md" }));
    expect(adminButton({ size: "sm" })).toContain("h-8");
    expect(adminButton({ size: "md" })).toContain("h-10");
  });

  it("defaults to the secondary, medium button", () => {
    expect(adminButton()).toBe(adminButton({ variant: "secondary", size: "md" }));
  });

  it("the primary pill gets more side padding at md than its base", () => {
    expect(adminButton({ variant: "primary", size: "md" })).toContain("px-5");
    expect(adminButton({ variant: "primary", size: "sm" })).not.toContain("px-5");
  });

  it("every variant shows a keyboard focus ring and a disabled state", () => {
    for (const variant of ["primary", "secondary", "ghost", "danger"] as const) {
      const cls = adminButton({ variant });
      expect(cls).toContain("focus-visible:ring-2");
      expect(cls).toContain("disabled:opacity-60");
    }
  });
});
