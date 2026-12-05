import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, userEvent, within } from "storybook/test";

import { AdminLocaleProvider } from "@/lib/i18n/admin-client";
import { ru } from "@/lib/i18n/admin-dictionaries";
import { FilterItem, RowFilter } from "./row-filter";

// The in-page search of the admin lists (#512) — ideas, applications,
// actors. It filters the rows already on the page and never touches the
// URL. Fake rows.

const ROWS = [
  { id: "1", name: "Ана Тестова", city: "Тест-город", email: "ana@example.invalid" },
  { id: "2", name: "Борис Пример", city: "Пример-сити", email: "boris@example.invalid" },
  { id: "3", name: "Вера Образец", city: "Тест-город", email: "vera@example.invalid" },
];

function List() {
  const t = ru.careersList;
  return (
    <div className="scheme-dark max-w-3xl">
      <RowFilter
        items={ROWS.map((r) => ({ id: r.id, text: `${r.name} ${r.city} ${r.email}` }))}
        label={t.searchLabel}
        placeholder={t.searchPlaceholder}
        emptyLabel={t.searchEmpty}
      >
        <ul role="list" className="divide-y divide-white/[0.06] rounded-2xl border border-white/[0.08]">
          {ROWS.map((r) => (
            <FilterItem key={r.id} id={r.id} className="px-4 py-3 text-sm text-cream">
              {r.name} · <span className="text-cream/65">{r.city}</span>
            </FilterItem>
          ))}
        </ul>
      </RowFilter>
    </div>
  );
}

const meta = {
  title: "Admin/Row filter",
  component: List,
  // AdminLocaleProvider calls useRouter — the story needs the App Router mock.
  parameters: { nextjs: { appDirectory: true } },
  decorators: [
    (Story) => (
      <AdminLocaleProvider locale="ru">
        <Story />
      </AdminLocaleProvider>
    ),
  ],
} satisfies Meta<typeof List>;

export default meta;
type Story = StoryObj<typeof meta>;

export const AllRows: Story = {
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getAllByRole("listitem")).toHaveLength(3);
  },
};

export const Filtered: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(canvas.getByLabelText(ru.careersList.searchLabel), "тест-город");
    await expect(canvas.getAllByRole("listitem")).toHaveLength(2);
    await expect(canvas.getByRole("status")).toHaveTextContent(ru.rowFilter.count(2, 3));
  },
};

export const NothingMatches: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(canvas.getByLabelText(ru.careersList.searchLabel), "zzz");
    await expect(canvas.getByText(ru.careersList.searchEmpty)).toBeVisible();
  },
};
