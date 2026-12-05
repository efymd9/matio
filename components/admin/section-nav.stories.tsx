import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, within } from "storybook/test";

import { ru } from "@/lib/i18n/admin-dictionaries";
import { SectionNav } from "./section-nav";

// The in-page section links of the show page (#512).

const meta = {
  title: "Admin/Section nav",
  component: SectionNav,
  decorators: [
    (Story) => (
      <div className="scheme-dark p-6">
        <Story />
      </div>
    ),
  ],
  args: {
    label: ru.showEdit.sectionNavAria,
    sections: [
      { id: "episodes", label: ru.showEdit.navEpisodes },
      { id: "details", label: ru.showEdit.navDetails },
      { id: "artwork", label: ru.showEdit.navArtwork },
      { id: "cast", label: ru.showEdit.navCast },
      { id: "reminders", label: ru.showEdit.navReminders },
    ],
  },
} satisfies Meta<typeof SectionNav>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ShowPage: Story = {
  play: async ({ canvasElement }) => {
    const nav = within(canvasElement).getByRole("navigation", {
      name: ru.showEdit.sectionNavAria,
    });
    const links = within(nav).getAllByRole("link");
    await expect(links).toHaveLength(5);
    await expect(links[0]).toHaveAttribute("href", "#episodes");
  },
};
