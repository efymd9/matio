import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, within } from "storybook/test";

import type { SpecFilters } from "@/lib/admin-analytics-v2";
import { AdminLocaleProvider } from "@/lib/i18n/admin-client";
import { ru } from "@/lib/i18n/admin-dictionaries";
import {
  SpecAnalyticsFilters,
  SpecFiltersProvider,
  SpecPendingRegion,
  SpecWindowToggle,
} from "./spec-filters";

// The analytics filter bar (#512): Russian period names with a pressed
// state, the source list with «Прямые заходы», a reset once anything differs
// from the default view, and the active-audience window toggle that lives in
// its own block.

const base: SpecFilters = {
  preset: "30d",
  from: new Date("2026-11-05T10:00:00.000Z"),
  to: new Date("2026-12-05T10:00:00.000Z"),
  prevFrom: new Date("2026-10-06T10:00:00.000Z"),
  prevTo: new Date("2026-11-05T10:00:00.000Z"),
  source: "all",
  country: "all",
  window: 7,
  episode: null,
  customFrom: null,
  customTo: null,
};

function Bar({ filters }: { filters: SpecFilters }) {
  return (
    <SpecFiltersProvider>
      <div className="space-y-4">
        <SpecAnalyticsFilters
          filters={filters}
          countries={["MX", "US", "ES"]}
          countryNames={{ MX: "Мексика", US: "Соединённые Штаты", ES: "Испания" }}
        />
        <SpecPendingRegion>
          <div className="flex justify-end rounded-2xl border border-white/[0.08] p-4">
            <SpecWindowToggle days={filters.window} />
          </div>
        </SpecPendingRegion>
      </div>
    </SpecFiltersProvider>
  );
}

const meta = {
  title: "Admin/Analytics/Filter bar",
  component: Bar,
  parameters: { nextjs: { appDirectory: true } },
  decorators: [
    (Story) => (
      <AdminLocaleProvider locale="ru">
        <div className="max-w-5xl">
          <Story />
        </div>
      </AdminLocaleProvider>
    ),
  ],
  args: { filters: base },
} satisfies Meta<typeof Bar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const DefaultView: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("button", { name: "30 дней" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(canvas.queryByRole("button", { name: ru.analyticsSpec.resetFilters })).toBeNull();
  },
};

export const Filtered: Story = {
  args: { filters: { ...base, preset: "7d", source: "direct", country: "MX", window: 14 } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByRole("button", { name: ru.analyticsSpec.resetFilters }),
    ).toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: "14 дн." })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  },
};

export const CustomRange: Story = {
  args: {
    filters: { ...base, preset: "custom", customFrom: "2026-10-01", customTo: "2026-10-31" },
  },
};
