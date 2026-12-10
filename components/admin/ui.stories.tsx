import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, within } from "storybook/test";

import { AdminLocaleProvider } from "@/lib/i18n/admin-client";
import { ru } from "@/lib/i18n/admin-dictionaries";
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
  type BadgeTone,
} from "./ui";

// The admin's shared primitives on one board (#512): every button variant
// and size, the badges, a panel of fields (one in its error state), the
// empty state, the danger zone and a page header with crumbs and actions.
// The owner looks here to judge the panel as ONE tool; a change to a
// primitive shows up here before it shows up on twenty pages. State board,
// not a variant board — no goldens.

const meta = {
  title: "Admin/Primitives",
  parameters: { nextjs: { appDirectory: true } },
  decorators: [
    (Story) => (
      <AdminLocaleProvider locale="ru">
        <div className="scheme-dark max-w-4xl space-y-10 text-cream">
          <Story />
        </div>
      </AdminLocaleProvider>
    ),
  ],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const VARIANTS = ["primary", "secondary", "ghost", "danger"] as const;
const SIZES = ["sm", "md"] as const;
const TONES: BadgeTone[] = ["green", "red", "amber", "gold", "neutral"];

const inputCls =
  "h-10 w-full rounded-lg border border-white/12 bg-white/[0.04] px-3 text-sm text-cream outline-none focus-visible:ring-2 focus-visible:ring-gold/70";

export const Buttons: Story = {
  render: () => (
    <div className="space-y-4">
      {SIZES.map((size) => (
        <div key={size} className="flex flex-wrap items-center gap-3">
          {VARIANTS.map((variant) => (
            <button key={variant} type="button" className={adminButton({ variant, size })}>
              {variant} · {size}
            </button>
          ))}
          <button type="button" disabled className={adminButton({ variant: "primary", size })}>
            <Spinner />
            {ru.formSubmit.savingDefault}
          </button>
        </div>
      ))}
      <a href="#link" className={adminButton({ variant: "secondary" })}>
        Ссылка-кнопка
      </a>
    </div>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    for (const size of SIZES) {
      for (const variant of VARIANTS) {
        const button = canvas.getByRole("button", { name: `${variant} · ${size}` });
        // The smallest button is still a 32px target.
        await expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(32);
      }
    }
    await expect(canvas.getByRole("link", { name: "Ссылка-кнопка" })).toBeVisible();
  },
};

export const Badges: Story = {
  render: () => (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {TONES.map((tone) => (
          <Badge key={tone} tone={tone}>
            {tone}
          </Badge>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        {(["none", "processing", "ready", "errored"] as const).map((state) => (
          <EpisodeStatusBadgeView
            key={state}
            state={state}
            labels={{
              none: ru.adminUi.noVideo,
              processing: ru.adminUi.processing,
              ready: ru.adminUi.ready,
              errored: ru.adminUi.error,
            }}
          />
        ))}
      </div>
    </div>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    for (const label of [ru.adminUi.noVideo, ru.adminUi.processing, ru.adminUi.ready, ru.adminUi.error]) {
      const badge = canvas.getByText(label);
      // The admin's floor: no text under 11px.
      await expect(parseFloat(getComputedStyle(badge).fontSize)).toBeGreaterThanOrEqual(11);
    }
  },
};

const REPLACEMENT_LABELS = {
  uploading: ru.adminUi.replacementUploading,
  processing: ru.adminUi.replacementProcessing,
  failed: ru.adminUi.replacementFailed,
};
const QUALITY_LABELS = { unknown: ru.adminUi.qualityUnknown };

/** Replacing a live episode's video (#542): the pending new version in
 *  each of its states, and the quality the site serves now. */
export const ReplacementAndQuality: Story = {
  render: () => (
    <div className="space-y-4">
      <div data-testid="replacement" className="flex flex-wrap gap-2">
        {(["none", "uploading", "processing", "failed"] as const).map((state) => (
          <EpisodeReplacementBadgeView key={state} state={state} labels={REPLACEMENT_LABELS} />
        ))}
      </div>
      <div data-testid="quality" className="flex flex-wrap gap-2">
        {["2160p", "1440p", "1080p", "720p", null, "audio-only"].map((tier) => (
          <QualityBadgeView key={String(tier)} tier={tier} labels={QUALITY_LABELS} />
        ))}
      </div>
    </div>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    // "none" draws nothing: three badges for four states.
    await expect(canvas.getByTestId("replacement").children).toHaveLength(3);
    for (const label of Object.values(REPLACEMENT_LABELS)) {
      const badge = canvas.getByText(label);
      await expect(badge).toBeVisible();
      await expect(parseFloat(getComputedStyle(badge).fontSize)).toBeGreaterThanOrEqual(11);
    }
    const quality = within(canvas.getByTestId("quality"));
    await expect(quality.getByText("4K")).toBeVisible();
    for (const tier of ["1440p", "1080p", "720p"]) {
      await expect(quality.getByText(tier)).toBeVisible();
    }
    // NULL and a tier Mux may add later both read "not recorded".
    await expect(quality.getAllByText(ru.adminUi.qualityUnknown)).toHaveLength(2);
  },
};

export const PanelWithFields: Story = {
  render: () => (
    <Panel
      id="details"
      kicker="Основное"
      title="Описание сериала"
      hint="То, что зритель видит на странице сериала."
      right={<Badge tone="green">Опубликован</Badge>}
      bodyClassName="space-y-5"
    >
      <Field label="Название" htmlFor="story-title" required hint="Как в каталоге.">
        <input id="story-title" className={inputCls} defaultValue="Алая клятва" required />
      </Field>
      <Field
        label="Адрес страницы (slug)"
        htmlFor="story-slug"
        hint="Латиница, цифры и дефисы."
        error="Такой адрес уже занят другим сериалом."
      >
        <input id="story-slug" className={inputCls} defaultValue="the-scarlet-oath" aria-invalid />
      </Field>
    </Panel>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("heading", { level: 2, name: "Описание сериала" })).toBeVisible();
    await expect(canvas.getByRole("textbox", { name: "Название" })).toHaveValue("Алая клятва");
    // The error replaces the hint, as an alert.
    await expect(canvas.getByRole("alert")).toHaveTextContent("Такой адрес уже занят");
    await expect(canvas.queryByText("Латиница, цифры и дефисы.")).toBeNull();
  },
};

export const Empty: Story = {
  render: () => (
    <EmptyState
      title="Сериалов пока нет"
      hint="Создайте первый — он появится здесь и в каталоге после публикации."
      action={
        <a href="#new" className={adminButton({ variant: "primary" })}>
          Новый сериал
        </a>
      }
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("Сериалов пока нет")).toBeVisible();
    await expect(canvas.getByRole("link", { name: "Новый сериал" })).toBeVisible();
  },
};

export const DangerZone: Story = {
  render: () => (
    <DangerPanelView
      label={ru.adminUi.dangerZone}
      description="Сериал пропадёт с сайта и из каталога. Эпизоды и видео останутся в базе."
    >
      <button type="button" className={adminButton({ variant: "danger" })}>
        Удалить сериал
      </button>
    </DangerPanelView>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(ru.adminUi.dangerZone)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Удалить сериал" })).toBeVisible();
  },
};

export const PageHeader: Story = {
  render: () => (
    <AdminPageHeader
      crumbs={[
        { label: ru.nav.shows, href: "#shows" },
        { label: "Алая клятва", href: "#show" },
        { label: "Сезон 1" },
      ]}
      crumbsLabel={ru.adminUi.breadcrumbs}
      kicker="Эпизод"
      title="Эпизод 3 · Клятва"
      pills={<EpisodeStatusBadgeView state="ready" labels={{ none: "", processing: "", ready: ru.adminUi.ready, errored: "" }} />}
      subtitle="Видео загружено, доступ — по подписке."
      actions={
        <>
          <a href="#watch" className={adminButton({ variant: "secondary", size: "sm" })}>
            Открыть на сайте
          </a>
          <button type="button" className={adminButton({ variant: "primary", size: "sm" })}>
            Сохранить
          </button>
        </>
      }
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const trail = canvas.getByRole("navigation", { name: ru.adminUi.breadcrumbs });
    const crumbs = within(trail).getAllByRole("link");
    await expect(crumbs.map((a) => a.textContent)).toEqual([ru.nav.shows, "Алая клятва"]);
    // Each crumb is a 32px tap target even though the trail is small text.
    for (const crumb of crumbs) {
      await expect(crumb.getBoundingClientRect().height).toBeGreaterThanOrEqual(32);
    }
    await expect(canvas.getByRole("heading", { level: 1 })).toHaveTextContent("Эпизод 3 · Клятва");
  },
};
