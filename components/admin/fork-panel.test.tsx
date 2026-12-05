/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

// The fork panel's contract with the owner: what it submits (the field
// shape parseForkForm reads), how a typed error comes back inline, that
// NOTHING is written before Save — removing an option included — and that
// the preview tells the truth about what the viewer will get.
vi.mock("@/lib/i18n/admin-client", async () => {
  const { ru } = await import("@/lib/i18n/admin-dictionaries");
  return { useAdminT: () => ru };
});

// Base UI's Select is a portal + pointer-driven popup; what the panel relies
// on here is its value/onValueChange contract and which items it offers, so
// a native <select> stands in. What the CLOSED trigger prints is checked
// against the real component in fork-panel.select.test.tsx — this mock
// renders no trigger at all, which is exactly how the raw-value bug got
// through (#512).
vi.mock("@/components/ui/select", () => ({
  Select: ({
    value,
    onValueChange,
    children,
  }: {
    value: string;
    onValueChange: (v: string) => void;
    children: React.ReactNode;
  }) => (
    <select value={value} onChange={(e) => onValueChange(e.target.value)}>
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectItem: ({
    value,
    disabled,
    children,
  }: {
    value: string;
    disabled?: boolean;
    children: React.ReactNode;
  }) => (
    <option value={value} disabled={disabled}>
      {children}
    </option>
  ),
}));

import { ru } from "@/lib/i18n/admin-dictionaries";
import { ForkPanel, type ForkPanelOption } from "./fork-panel";

const tf = ru.fork;
const save = vi.fn();

// The episode under edit is ep-2. b-1 and b-2 are its branches (b-2 still
// processing), b-1-1 a branch of b-1; ep-1 / ep-3 are regular episodes.
const OPTIONS: ForkPanelOption[] = [
  { id: "ep-1", number: 1, title: "First", status: "ready", branchOfEpisodeId: null },
  { id: "b-1", number: 901, title: "Kiss", status: "ready", branchOfEpisodeId: "ep-2" },
  { id: "b-2", number: 902, title: "Hug", status: "processing", branchOfEpisodeId: "ep-2" },
  { id: "b-3", number: 903, title: "Walk", status: "ready", branchOfEpisodeId: "ep-2" },
  { id: "b-1-1", number: 911, title: "After", status: "ready", branchOfEpisodeId: "b-1" },
  { id: "ep-3", number: 3, title: "Third", status: "ready", branchOfEpisodeId: null },
];

type Values = React.ComponentProps<typeof ForkPanel>["values"];

function renderPanel(overrides: Partial<Values> = {}) {
  return render(
    <ForkPanel
      episodeId="ep-2"
      action={save}
      values={{
        branchOfEpisodeId: null,
        forkPromptEn: "Kiss or hug?",
        forkPromptEs: "¿Beso o abrazo?",
        forkWindowSeconds: 12,
        choices: [
          { toEpisodeId: "b-1", labelEn: "Kiss", labelEs: "Beso", isDefault: false },
          { toEpisodeId: "b-2", labelEn: "Hug", labelEs: "Abrazo", isDefault: true },
        ],
        ...overrides,
      }}
      options={OPTIONS}
    />,
  );
}

const rows = () => screen.getAllByTestId("fork-choice-row");
const preview = () => screen.getByTestId("fork-preview");
const form = () => screen.getByRole("button", { name: tf.save }).closest("form")!;
const removeButton = (n: number) =>
  screen.getByRole("button", { name: tf.removeChoiceAria(n) });
// The parent select is the first <select>; each row holds its target select.
const parentSelect = () => screen.getAllByRole("combobox")[0] as HTMLSelectElement;
const targetSelect = (row: number) =>
  within(rows()[row]).getByRole("combobox") as HTMLSelectElement;
const optionOf = (select: HTMLSelectElement, value: string) =>
  [...select.options].find((o) => o.value === value);

async function submit() {
  await act(async () => {
    fireEvent.submit(form());
  });
  return save.mock.calls.at(-1)![1] as FormData;
}

beforeEach(() => {
  save.mockReset().mockResolvedValue({ status: "ok" });
});
afterEach(cleanup);

describe("ForkPanel", () => {
  it("renders the saved fork and previews it as the viewer sees it", () => {
    renderPanel();
    expect(rows()).toHaveLength(2);
    expect(preview()).toHaveTextContent("Kiss or hug?");
    expect(preview()).toHaveTextContent("Kiss");
    expect(preview()).toHaveTextContent("Hug");
    expect(preview()).toHaveTextContent(tf.previewTimer(12));
    // The option labels name branches and unfinished videos.
    expect(screen.getAllByText(/E902 · Hug/)[0]).toHaveTextContent(
      tf.targetNotReady,
    );
  });

  it("switches the preview to Spanish", () => {
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "es" }));
    expect(preview()).toHaveTextContent("¿Beso o abrazo?");
    expect(preview()).toHaveTextContent("Abrazo");
    expect(preview()).not.toHaveTextContent("Kiss or hug?");
  });

  it("follows the prompt as it is typed", () => {
    renderPanel();
    fireEvent.change(screen.getByLabelText(tf.promptEn), {
      target: { value: "Stay or go?" },
    });
    expect(preview()).toHaveTextContent("Stay or go?");
  });

  it("adds options up to three", () => {
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: tf.addChoice }));
    expect(rows()).toHaveLength(3);
    expect(screen.queryByRole("button", { name: tf.addChoice })).toBeNull();
  });

  it("submits the field shape the server action parses", async () => {
    renderPanel();
    // Mark the first option as default, then save.
    fireEvent.click(screen.getAllByRole("radio")[0]);
    const fd = await submit();

    expect(save).toHaveBeenCalledTimes(1);
    expect(fd.get("branchOfEpisodeId")).toBe("");
    expect(fd.get("forkPromptEn")).toBe("Kiss or hug?");
    expect(fd.get("forkPromptEs")).toBe("¿Beso o abrazo?");
    expect(fd.get("forkWindowSeconds")).toBe("12");
    expect(fd.getAll("choiceTarget")).toEqual(["b-1", "b-2"]);
    expect(fd.getAll("choiceLabelEn")).toEqual(["Kiss", "Hug"]);
    expect(fd.getAll("choiceLabelEs")).toEqual(["Beso", "Abrazo"]);
    expect(fd.get("defaultChoice")).toBe("0");
    expect(screen.getByText(tf.saved)).toBeTruthy();
  });

  it("shows the server's typed error inline and keeps what was typed", async () => {
    save.mockResolvedValue({ status: "error", code: "choice_target_not_branch" });
    renderPanel();
    fireEvent.change(screen.getByLabelText(tf.promptEn), {
      target: { value: "Stay or go?" },
    });
    await submit();
    expect(screen.getByRole("alert")).toHaveTextContent(
      ru.formErrors.choiceTargetNotBranch,
    );
    expect(
      (screen.getByLabelText(tf.promptEn) as HTMLInputElement).value,
    ).toBe("Stay or go?");
  });

  it("previews a single option as a silent transition, none as linear or an ending", () => {
    renderPanel({
      forkPromptEn: "",
      forkPromptEs: "",
      choices: [{ toEpisodeId: "ep-3", labelEn: "", labelEs: "", isDefault: false }],
    });
    expect(preview()).toHaveTextContent(tf.previewAuto("E3 · Third"));

    fireEvent.click(removeButton(1));
    expect(preview()).toHaveTextContent(tf.previewLinear);

    fireEvent.change(parentSelect(), { target: { value: "ep-1" } });
    expect(preview()).toHaveTextContent(tf.previewEnding);
  });
});

// «Убрать» used to delete a SAVED option at once through a second server
// action, while every other field waited for Save (#512). It judged the fork
// by what was in the database — so replacing one option with another was
// refused with "remove the question" — and it addressed rows by ids every
// save re-minted, so a later removal took the row off the screen and left it
// in the database.
describe("ForkPanel — nothing is written before Save", () => {
  it("removing a saved option calls no server action — it only changes what Save will send", async () => {
    renderPanel();
    fireEvent.click(removeButton(1));

    expect(rows()).toHaveLength(1);
    expect(save).not.toHaveBeenCalled();

    const fd = await submit();
    expect(fd.getAll("choiceTarget")).toEqual(["b-2"]);
  });

  it("lets one option be swapped for another on a fork with a question", async () => {
    renderPanel();
    // Remove option 1, add a row, point it at the third branch — the very
    // sequence the instant removal answered with "remove the question".
    fireEvent.click(removeButton(1));
    fireEvent.click(screen.getByRole("button", { name: tf.addChoice }));
    fireEvent.change(targetSelect(1), { target: { value: "b-3" } });
    expect(screen.queryByRole("alert")).toBeNull();

    const fd = await submit();
    expect(fd.getAll("choiceTarget")).toEqual(["b-2", "b-3"]);
    expect(fd.get("forkPromptEn")).toBe("Kiss or hug?");
  });

  it("hands the default to the first option left when the default one is removed", async () => {
    renderPanel({
      choices: [
        { toEpisodeId: "b-1", labelEn: "Kiss", labelEs: "Beso", isDefault: false },
        { toEpisodeId: "b-2", labelEn: "Hug", labelEs: "Abrazo", isDefault: true },
        { toEpisodeId: "b-3", labelEn: "Walk", labelEs: "Paseo", isDefault: false },
      ],
    });
    // Option 2 is the default. Without the hand-over no radio was checked
    // and the preview highlighted nothing, while the server quietly made
    // option 1 the default.
    fireEvent.click(removeButton(2));

    const radios = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map((r) => r.checked)).toEqual([true, false]);
    expect(preview().querySelector("[data-default]")).toHaveTextContent("Kiss");

    const fd = await submit();
    expect(fd.get("defaultChoice")).toBe("0");
  });

  it("makes the first option of an emptied set the default one", () => {
    renderPanel({
      forkPromptEn: "",
      forkPromptEs: "",
      choices: [{ toEpisodeId: "ep-3", labelEn: "", labelEs: "", isDefault: false }],
    });
    fireEvent.click(removeButton(1));
    fireEvent.click(screen.getByRole("button", { name: tf.addChoice }));
    fireEvent.click(screen.getByRole("button", { name: tf.addChoice }));

    const radios = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map((r) => r.checked)).toEqual([true, false]);
  });

  it("says when it holds unsaved changes, and takes «Сохранено» back on the next edit", async () => {
    renderPanel();
    expect(screen.queryByText(tf.unsaved)).toBeNull();

    fireEvent.click(removeButton(1));
    expect(screen.getByText(tf.unsaved)).toBeTruthy();

    await submit();
    expect(screen.getByText(tf.saved)).toBeTruthy();
    expect(screen.queryByText(tf.unsaved)).toBeNull();

    // «Сохранено» over an edit it does not cover would be a lie about it.
    fireEvent.change(screen.getByLabelText(tf.promptEn), {
      target: { value: "Stay or go?" },
    });
    expect(screen.queryByText(tf.saved)).toBeNull();
    expect(screen.getByText(tf.unsaved)).toBeTruthy();
  });

  it.each([
    ["the timer", () => fireEvent.change(screen.getByLabelText(tf.windowLabel), { target: { value: "20" } })],
    ["the Spanish question", () => fireEvent.change(screen.getByLabelText(tf.promptEs), { target: { value: "¿Sí?" } })],
    ["a label", () => fireEvent.change(screen.getByLabelText(`${tf.choiceN(1)} · ${tf.labelEn}`), { target: { value: "Run" } })],
    ["a Spanish label", () => fireEvent.change(screen.getByLabelText(`${tf.choiceN(1)} · ${tf.labelEs}`), { target: { value: "Corre" } })],
    ["the default option", () => fireEvent.click(screen.getAllByRole("radio")[0])],
    ["the parent", () => fireEvent.change(parentSelect(), { target: { value: "ep-1" } })],
    ["a new row", () => fireEvent.click(screen.getByRole("button", { name: tf.addChoice }))],
  ])("counts a change to %s as unsaved", (_label, edit) => {
    renderPanel();
    edit();
    expect(screen.getByText(tf.unsaved)).toBeTruthy();
  });
});

describe("ForkPanel — the parent list", () => {
  it("does not offer the episode's own branches, nor theirs, as its parent", () => {
    // One of them as the parent makes two episodes each other's branch:
    // both vanish from the site, and the publish guard never sees them.
    renderPanel();
    const offered = [...parentSelect().options].map((o) => o.value);
    expect(offered).toEqual(["__none", "ep-1", "ep-3"]);
  });

  it("names every entry by number and title, and the empty one in words", () => {
    renderPanel();
    expect([...parentSelect().options].map((o) => o.textContent)).toEqual([
      tf.branchOfNone,
      "E1 · First",
      "E3 · Third",
    ]);
  });

  it("keeps a saved parent in the list even when it is one of the branches — it must stay visible to be fixed", () => {
    renderPanel({ branchOfEpisodeId: "b-1" });
    expect(parentSelect().value).toBe("b-1");
    expect(optionOf(parentSelect(), "b-1")).toBeDefined();
  });

  it("warns that a listed episode becoming a branch leaves the site's episode list", () => {
    renderPanel();
    expect(screen.queryByText(tf.becomesBranchWarning)).toBeNull();

    fireEvent.change(parentSelect(), { target: { value: "ep-1" } });
    expect(screen.getByRole("note")).toHaveTextContent(tf.becomesBranchWarning);
  });

  it("does not warn an episode that already is a branch", () => {
    renderPanel({ branchOfEpisodeId: "ep-1" });
    fireEvent.change(parentSelect(), { target: { value: "ep-3" } });
    expect(screen.queryByText(tf.becomesBranchWarning)).toBeNull();
  });
});

// The server's rules for where an option may lead, shown before Save.
describe("ForkPanel — where an option may lead", () => {
  it("on a fork, offers only ready branches of this episode not used by another option", () => {
    renderPanel();
    // Row 1 holds b-1; row 2 holds b-2 (not ready — its own value stays
    // selectable so it can be seen and replaced).
    const second = targetSelect(1);
    const enabled = [...second.options].filter((o) => !o.disabled).map((o) => o.value);
    expect(enabled).toEqual(["__none", "b-2", "b-3"]);
  });

  it("says why each of the others is not offered", () => {
    renderPanel();
    const second = targetSelect(1);
    expect(optionOf(second, "ep-1")).toHaveTextContent(tf.targetNotBranchOfThis);
    expect(optionOf(second, "b-1")).toHaveTextContent(tf.targetTaken);
    expect(optionOf(second, "b-1-1")).toHaveTextContent(tf.targetNotBranchOfThis);
    // A branch of this episode is marked as one.
    expect(optionOf(second, "b-3")).toHaveTextContent(tf.targetBranchOfThis);
    expect(optionOf(second, "b-3")).not.toHaveTextContent(tf.targetNotBranchOfThis);
  });

  it("with a single option, offers any ready episode — a silent transition may lead anywhere", () => {
    renderPanel({
      forkPromptEn: "",
      forkPromptEs: "",
      choices: [{ toEpisodeId: "ep-3", labelEn: "", labelEs: "", isDefault: false }],
    });
    const only = targetSelect(0);
    const disabled = [...only.options].filter((o) => o.disabled).map((o) => o.value);
    // Only the episode whose video is not ready.
    expect(disabled).toEqual(["b-2"]);
    expect(optionOf(only, "ep-1")).not.toHaveTextContent(tf.targetNotBranchOfThis);
  });

  it("tightens the list the moment a second option appears", () => {
    renderPanel({
      forkPromptEn: "",
      forkPromptEs: "",
      choices: [{ toEpisodeId: "b-1", labelEn: "", labelEs: "", isDefault: false }],
    });
    fireEvent.click(screen.getByRole("button", { name: tf.addChoice }));
    // An untouched second row is not an option yet: row 1 is still a
    // single transition…
    expect(optionOf(targetSelect(0), "ep-1")?.disabled).toBe(false);
    // …while the new row, once it leads somewhere, will make it a fork.
    expect(optionOf(targetSelect(1), "ep-1")?.disabled).toBe(true);

    fireEvent.change(targetSelect(1), { target: { value: "b-3" } });
    expect(optionOf(targetSelect(0), "ep-1")?.disabled).toBe(true);
  });
});

describe("ForkPanel — an episode with no branching", () => {
  const PLAIN: Partial<Values> = {
    forkPromptEn: "",
    forkPromptEs: "",
    choices: [],
  };

  it("shows one line and a button instead of the whole editor", () => {
    // Almost no episode branches; the editor used to be fully open on
    // every episode page.
    renderPanel(PLAIN);
    expect(screen.getByText(tf.collapsedHint)).toBeTruthy();
    expect(screen.queryByTestId("fork-preview")).toBeNull();
    expect(screen.queryByRole("button", { name: tf.save })).toBeNull();
  });

  it("opens the editor on request", () => {
    renderPanel(PLAIN);
    fireEvent.click(screen.getByRole("button", { name: tf.openPanel }));
    expect(preview()).toHaveTextContent(tf.previewLinear);
    expect(screen.getByRole("button", { name: tf.save })).toBeTruthy();
  });

  it.each([
    ["a branch", { ...PLAIN, branchOfEpisodeId: "ep-1" }],
    ["a silent transition", { ...PLAIN, choices: [{ toEpisodeId: "ep-3", labelEn: "", labelEs: "", isDefault: false }] }],
    ["a half-typed question", { ...PLAIN, forkPromptEn: "Kiss or hug?" }],
  ])("stays open for %s", (_label, values) => {
    renderPanel(values);
    expect(screen.queryByText(tf.collapsedHint)).toBeNull();
    expect(screen.getByRole("button", { name: tf.save })).toBeTruthy();
  });
});
