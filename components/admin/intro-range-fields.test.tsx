/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

// The skip-intro pair of the episode form (#512): what it shows for saved
// markers, what it accepts, and on WHICH field the browser's validation
// bubble says what is wrong — the submit is blocked there, with our words.
vi.mock("@/lib/i18n/admin-client", async () => {
  const { ru } = await import("@/lib/i18n/admin-dictionaries");
  return { useAdminT: () => ru };
});

import { ru } from "@/lib/i18n/admin-dictionaries";
import { IntroRangeFields } from "./intro-range-fields";

const te = ru.episode;

afterEach(cleanup);

function renderFields(
  props: Partial<React.ComponentProps<typeof IntroRangeFields>> = {},
) {
  render(
    <form>
      <IntroRangeFields
        defaultStart={null}
        defaultEnd={null}
        durationSeconds={null}
        {...props}
      />
    </form>,
  );
  return {
    start: screen.getByLabelText(te.fieldStart) as HTMLInputElement,
    end: screen.getByLabelText(te.fieldEnd) as HTMLInputElement,
  };
}

function type(input: HTMLInputElement, value: string) {
  fireEvent.input(input, { target: { value } });
}

describe("IntroRangeFields", () => {
  it("shows saved markers as a clock — what an editor reads off a player", () => {
    const { start, end } = renderFields({ defaultStart: 5, defaultEnd: 90 });
    expect(start.value).toBe("0:05");
    expect(end.value).toBe("1:30");
  });

  it("starts empty when the episode has no markers", () => {
    const { start, end } = renderFields();
    expect(start.value).toBe("");
    expect(end.value).toBe("");
  });

  it("takes text, so a clock can be typed at all", () => {
    // type=number refused "1:30" outright.
    const { start, end } = renderFields();
    expect(start.type).toBe("text");
    expect(end.type).toBe("text");
  });

  it("submits under the names the action reads", () => {
    const { start, end } = renderFields();
    expect(start.name).toBe("introStartSeconds");
    expect(end.name).toBe("introEndSeconds");
  });

  it("accepts a clock and plain seconds", () => {
    const { start, end } = renderFields();
    type(start, "0:05");
    type(end, "90");
    expect(start.validationMessage).toBe("");
    expect(end.validationMessage).toBe("");
    expect(end.checkValidity()).toBe(true);
  });

  it("blocks a lone value on the EMPTY field, with a sentence that says what to do", () => {
    // The server used to save a lone value as "no markers" and answer ok.
    const { start, end } = renderFields();
    type(start, "5");

    expect(end.validationMessage).toBe(te.introIncomplete);
    expect(start.validationMessage).toBe("");
    expect(end.checkValidity()).toBe(false);
  });

  it("moves the message to the other field — and clears it — as the pair is completed", () => {
    const { start, end } = renderFields();
    type(end, "1:00");
    expect(start.validationMessage).toBe(te.introIncomplete);
    expect(end.validationMessage).toBe("");

    type(start, "0:05");
    expect(start.validationMessage).toBe("");
    expect(end.validationMessage).toBe("");
  });

  it("clears the block when both fields are emptied again", () => {
    const { start, end } = renderFields();
    type(start, "5");
    type(start, "");
    expect(end.validationMessage).toBe("");
    expect(start.validationMessage).toBe("");
  });

  it("blocks an end that is not after the start", () => {
    const { start, end } = renderFields();
    type(start, "1:00");
    type(end, "30");
    expect(end.validationMessage).toBe(te.introRangeError);
  });

  it("blocks something that is not a time, on the field it was typed into", () => {
    const { start, end } = renderFields();
    type(start, "soon");
    type(end, "60");
    expect(start.validationMessage).toBe(te.introNotATime);
    expect(end.validationMessage).toBe("");
  });

  describe("with the video's length known", () => {
    it("says how long the video is, next to the fields", () => {
      renderFields({ durationSeconds: 125 });
      expect(screen.getByText(te.introDurationNote("2:05"))).toBeTruthy();
    });

    it("blocks an end at or past the end of the video, naming the length", () => {
      // 900 typed for 90: "Skip intro" would skip the whole episode.
      const { start, end } = renderFields({ durationSeconds: 125 });
      type(start, "5");
      type(end, "900");
      expect(end.validationMessage).toBe(te.introPastDuration("2:05"));

      type(end, "2:04");
      expect(end.validationMessage).toBe("");
    });
  });

  it("flags markers that were saved earlier and no longer fit the video — on arrival, before anything is typed", () => {
    // A shorter video uploaded since. The server would refuse the whole
    // form with one general sentence; the field says exactly what is wrong.
    const { start, end } = renderFields({
      defaultStart: 5,
      defaultEnd: 300,
      durationSeconds: 125,
    });
    expect(end.validationMessage).toBe(te.introPastDuration("2:05"));
    expect(start.validationMessage).toBe("");
  });

  it("says nothing about the length while it is unknown", () => {
    const { start, end } = renderFields({ durationSeconds: null });
    type(start, "5");
    type(end, "900");
    expect(end.validationMessage).toBe("");
    expect(screen.queryByText(/2:05/)).toBeNull();
  });
});
