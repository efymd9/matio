import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, within } from "storybook/test";

import { AdminLocaleProvider } from "@/lib/i18n/admin-client";
import { ru } from "@/lib/i18n/admin-dictionaries";
import { AdminNavView, type AdminSection } from "./admin-nav";

// The admin's section strip (#512) in each of its states. The router-driven
// wrapper (AdminNav) only maps the URL segment to `active`; that mapping is
// unit-tested, so the Lab renders the presentational half directly.

const meta = {
  title: "Admin/Nav",
  component: AdminNavView,
  parameters: { nextjs: { appDirectory: true } },
  decorators: [
    (Story) => (
      <AdminLocaleProvider locale="ru">
        <div className="scheme-dark border-b border-white/[0.06] py-3">
          <Story />
        </div>
      </AdminLocaleProvider>
    ),
  ],
  args: { active: "shows" },
} satisfies Meta<typeof AdminNavView>;

export default meta;
type Story = StoryObj<typeof meta>;

const LABEL: Record<AdminSection, string> = {
  shows: ru.nav.shows,
  actors: ru.nav.actors,
  analytics: ru.nav.analytics,
  links: ru.nav.trackedLinks,
  ideas: ru.nav.ideas,
  careers: ru.nav.careers,
};

function activeStory(active: AdminSection): Story {
  return {
    args: { active },
    play: async ({ canvasElement }) => {
      const canvas = within(canvasElement);
      const current = canvas
        .getAllByRole("link")
        .filter((a) => a.getAttribute("aria-current") === "page");
      await expect(current).toHaveLength(1);
      await expect(current[0]).toHaveTextContent(LABEL[active]);
    },
  };
}

export const Shows = activeStory("shows");
export const Actors = activeStory("actors");
export const Analytics = activeStory("analytics");
export const Links = activeStory("links");
export const Ideas = activeStory("ideas");
export const Careers = activeStory("careers");

export const NoSection: Story = {
  args: { active: null },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const current = canvas
      .getAllByRole("link")
      .filter((a) => a.getAttribute("aria-current") === "page");
    await expect(current).toHaveLength(0);
  },
};

// A phone: the six links do not fit, the strip scrolls sideways — and on
// the last section it opens already scrolled, so «Отклики» is visible.
export const PhoneOnLastSection: Story = {
  args: { active: "careers" },
  globals: { viewport: { value: "mobile", isRotated: false } },
  decorators: [
    (Story) => (
      <div className="w-[358px]">
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const strip = canvas.getByRole("navigation", { name: ru.nav.sectionsAria });
    await expect(strip.scrollWidth).toBeGreaterThan(strip.clientWidth);
    const current = canvas.getByRole("link", { current: "page" });
    const box = strip.getBoundingClientRect();
    const link = current.getBoundingClientRect();
    await expect(link.left).toBeGreaterThanOrEqual(box.left);
    await expect(link.right).toBeLessThanOrEqual(box.right + 0.5);
    // A 32px tap target.
    await expect(link.height).toBeGreaterThanOrEqual(32);
  },
};
