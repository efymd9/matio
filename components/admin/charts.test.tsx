import { describe, expect, it, vi } from "vitest";

import { en, ru } from "@/lib/i18n/admin-dictionaries";

vi.mock("server-only", () => ({}));
const locale = vi.hoisted(() => ({ value: "ru" as "ru" | "en" }));
vi.mock("@/lib/i18n/admin-server", async () => {
  const dicts = await import("@/lib/i18n/admin-dictionaries");
  return {
    getAdminDict: async () => ({
      locale: locale.value,
      t: locale.value === "ru" ? dicts.ru : dicts.en,
    }),
  };
});

import { expandTree, elements, texts } from "@/lib/test-support/server-tree";
import { DeltaChip, FunnelChart, KpiTile } from "./charts";

const text = async (node: React.ReactNode) => texts(await expandTree(node)).join("");

// KPI tiles and their delta chip (#512): "no data" must never render as a
// red ▼ 100%, a rate moves in percentage points, and the tooltip prints the
// previous value formatted, not a raw float.
describe("DeltaChip", () => {
  it("draws nothing when this period has no measurement", async () => {
    expect(await expandTree(<DeltaChip current={null} prev={40} kind="rate" />)).toBeNull();
  });

  it("says there is no previous data instead of 'from zero'", async () => {
    locale.value = "ru";
    expect(await text(<DeltaChip current={25} prev={null} kind="rate" />)).toBe(
      ru.charts.noPrevious,
    );
  });

  it("shows a rate change in percentage points with the previous value formatted", async () => {
    locale.value = "ru";
    const tree = await expandTree(
      <DeltaChip current={25} prev={100 / 3} kind="rate" />,
    );
    const chip = elements(tree)[0];
    expect(texts(tree).join("")).toContain("8,3 п.п.");
    expect(texts(tree).join("")).toContain(ru.charts.deltaDownAria);
    expect(String(chip.props.title)).not.toMatch(/33\.3333/);
    expect(String(chip.props.title)).toContain("33");
    expect(String(chip.props.className)).toContain("text-admin-red");
  });

  it("keeps the relative change for counts and colours a fall good when asked", async () => {
    locale.value = "en";
    const tree = await expandTree(<DeltaChip current={5} prev={10} goodWhenDown />);
    expect(texts(tree).join("")).toContain("50%");
    expect(String(elements(tree)[0].props.className)).toContain("text-admin-green");
    expect(await text(<DeltaChip current={3} prev={0} />)).toBe(en.charts.newDelta);
    expect(await text(<DeltaChip current={0} prev={0} />)).toBe(en.charts.noChange);
  });
});

describe("KpiTile", () => {
  it("renders the hint line and passes a null rate through without a chip", async () => {
    locale.value = "ru";
    const tree = await expandTree(
      <KpiTile
        label="Возврат"
        value="—"
        current={null}
        prev={40}
        deltaKind="rate"
        hint="что считает метрика"
      />,
    );
    const all = texts(tree).join(" ");
    expect(all).toContain("что считает метрика");
    expect(all).not.toContain("▼");
    expect(all).not.toContain("100");
  });
});

describe("FunnelChart", () => {
  it("formats counts and step shares in the admin locale", async () => {
    locale.value = "ru";
    const all = texts(
      await expandTree(
        <FunnelChart
          steps={[
            { label: "A", value: 12345 },
            { label: "B", value: 1000 },
          ]}
        />,
      ),
    ).join(" ");
    // ru groups with a (narrow) no-break space, never a comma
    expect(all).toMatch(/12\s345/u);
    expect(all).not.toContain("12,345");
    // 1000 / 12345 of the previous step, Russian decimals
    expect(all).toMatch(/8,1\s%/u);
  });
});
