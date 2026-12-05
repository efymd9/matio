/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

// What the fork panel's CLOSED select triggers print (#512) — against the
// REAL components/ui/select. Base UI's <Select.Value> shows the raw value
// unless the Root is given `items`: the panel read "__none" where it meant
// «— обычный эпизод —», and a bare UUID where an option led — the admin
// could not see where an option went without opening the dropdown.
// fork-panel.test.tsx replaces the Select module with a native <select>
// whose trigger renders nothing, which is how this got through; hence a
// file of its own with no such mock.
vi.mock("@/lib/i18n/admin-client", async () => {
  const { ru } = await import("@/lib/i18n/admin-dictionaries");
  return { useAdminT: () => ru };
});

import { ru } from "@/lib/i18n/admin-dictionaries";
import { ForkPanel, type ForkPanelOption } from "./fork-panel";

const tf = ru.fork;

// Ids shaped like the real ones: what the trigger must NOT print.
const PARENT = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const BRANCH = "9b2d7c1a-5e6f-4a3b-8c9d-0e1f2a3b4c5d";
const NEXT = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

const OPTIONS: ForkPanelOption[] = [
  { id: PARENT, number: 1, title: "First", status: "ready", branchOfEpisodeId: null },
  { id: BRANCH, number: 901, title: "Kiss", status: "ready", branchOfEpisodeId: "self" },
  { id: NEXT, number: 3, title: "Third", status: "ready", branchOfEpisodeId: null },
];

function renderPanel(values: Partial<React.ComponentProps<typeof ForkPanel>["values"]>) {
  return render(
    <ForkPanel
      episodeId="self"
      action={async () => ({ status: "ok" })}
      values={{
        branchOfEpisodeId: null,
        forkPromptEn: "",
        forkPromptEs: "",
        forkWindowSeconds: 10,
        choices: [],
        ...values,
      }}
      options={OPTIONS}
    />,
  );
}

const trigger = (name: string) => screen.getByRole("combobox", { name });

afterEach(cleanup);

describe("ForkPanel — the closed selects show labels, not values", () => {
  it("the parent select names the parent episode, not its id", () => {
    renderPanel({ branchOfEpisodeId: PARENT });

    const parent = trigger(tf.branchOfLabel);
    expect(parent).toHaveTextContent("E1 · First");
    expect(parent.textContent).not.toContain(PARENT);
  });

  it("the parent select says «обычный эпизод» for no parent, not the sentinel", () => {
    // A silent transition keeps the panel open without a parent.
    renderPanel({
      choices: [{ toEpisodeId: NEXT, labelEn: "", labelEs: "", isDefault: false }],
    });

    const parent = trigger(tf.branchOfLabel);
    expect(parent).toHaveTextContent(tf.branchOfNone);
    expect(parent.textContent).not.toContain("__none");
  });

  it("an option's select names where it leads — number, title and what it is", () => {
    renderPanel({
      choices: [{ toEpisodeId: BRANCH, labelEn: "", labelEs: "", isDefault: false }],
    });

    const target = trigger(`${tf.choiceN(1)} · ${tf.target}`);
    expect(target).toHaveTextContent(`E901 · Kiss · ${tf.targetBranchOfThis}`);
    expect(target.textContent).not.toContain(BRANCH);
  });

  it("an option with nothing picked asks for an episode in words", () => {
    renderPanel({
      forkPromptEn: "Kiss or hug?",
      choices: [{ toEpisodeId: "", labelEn: "Kiss", labelEs: "", isDefault: false }],
    });

    const target = trigger(`${tf.choiceN(1)} · ${tf.target}`);
    expect(target).toHaveTextContent(tf.targetNone);
    expect(target.textContent).not.toContain("__none");
  });
});
