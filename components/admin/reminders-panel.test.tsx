/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The "Episode reminders" panel (#512). One press can put an email in
// thousands of inboxes and cannot be taken back, so what is pinned is what
// the admin is shown BEFORE that press — the show, the episode, the number
// — and what they are told after it: how many went out, how many the mail
// service refused, and a waiting count that does not drift. The real Base
// UI dialog is driven, as in confirm-delete-button.test.tsx.
vi.mock("@/lib/i18n/admin-client", async () => {
  const { ru } = await import("@/lib/i18n/admin-dictionaries");
  return { useAdminT: () => ru };
});

import { ru } from "@/lib/i18n/admin-dictionaries";
import type { SendRemindersState } from "@/app/admin/reminder-actions";
import { RemindersPanel } from "./reminders-panel";

const tr = ru.reminders;
type Action = (prev: SendRemindersState, fd: FormData) => Promise<SendRemindersState>;

const EPISODES = [
  { id: "ep-s2e3", label: "S2 · E3 — Test finale" },
  { id: "ep-s2e2", label: "S2 · E2 — Test middle" },
  { id: "ep-s1e1", label: "S1 · E1 — Test pilot" },
];

afterEach(cleanup);

function panel(
  props: Partial<React.ComponentProps<typeof RemindersPanel>> = {},
  action: Action = async () => ({ status: "ok", sent: 0, rejected: 0 }),
) {
  return (
    <RemindersPanel
      action={action}
      showId="show-1"
      showTitle="Test Show"
      isPublished
      configured
      pendingCount={30}
      sentCount={0}
      episodes={EPISODES}
      {...props}
    />
  );
}

const sendButton = () => screen.getByRole("button", { name: tr.sendCta });
async function openDialog() {
  await act(async () => {
    fireEvent.click(sendButton());
  });
  return screen.findByRole("alertdialog");
}
async function confirmSend() {
  await openDialog();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: tr.confirmCta }));
  });
}

describe("RemindersPanel — before sending", () => {
  it("names the episode in a labelled picker and sums up what will happen", () => {
    render(panel());

    const picker = screen.getByLabelText(tr.episodeLabel) as HTMLSelectElement;
    // The newest ready episode is the default.
    expect(picker.value).toBe("ep-s2e3");
    expect(
      screen.getByText(tr.summary({ count: 30, episode: "S2 · E3 — Test finale" })),
    ).toBeInTheDocument();
    // The control that sends has a name of its own, and submits nothing
    // until the dialog is confirmed.
    expect(sendButton()).toHaveAttribute("type", "button");
  });

  it("asks first — with the show, the episode, the number, and that it cannot be undone", async () => {
    const action = vi.fn<Action>(async () => ({ status: "ok", sent: 30, rejected: 0 }));
    render(panel({}, action));

    const dialog = await openDialog();

    expect(dialog).toHaveAccessibleName(tr.confirmTitle);
    expect(dialog).toHaveTextContent("Test Show");
    expect(dialog).toHaveTextContent("S2 · E3 — Test finale");
    expect(dialog).toHaveTextContent("30 адресам");
    expect(dialog).toHaveTextContent("Отменить отправку нельзя");
    expect(action).not.toHaveBeenCalled();
  });

  it("names the episode the admin PICKED, not the default", async () => {
    render(panel());
    fireEvent.change(screen.getByLabelText(tr.episodeLabel), {
      target: { value: "ep-s1e1" },
    });

    expect(
      screen.getByText(tr.summary({ count: 30, episode: "S1 · E1 — Test pilot" })),
    ).toBeInTheDocument();
    const dialog = await openDialog();
    expect(dialog).toHaveTextContent("S1 · E1 — Test pilot");
    expect(dialog).not.toHaveTextContent("Test finale");
  });

  it("sends nothing when the admin cancels", async () => {
    const action = vi.fn<Action>(async () => ({ status: "ok", sent: 30, rejected: 0 }));
    render(panel({}, action));

    await openDialog();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: ru.confirm.cancel }));
    });

    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(action).not.toHaveBeenCalled();
  });

  it("on confirm, sends the show and the picked episode — once", async () => {
    const action = vi.fn<Action>(async () => ({ status: "ok", sent: 30, rejected: 0 }));
    render(panel({}, action));
    fireEvent.change(screen.getByLabelText(tr.episodeLabel), {
      target: { value: "ep-s2e2" },
    });

    await confirmSend();

    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(Object.fromEntries(action.mock.calls[0][1].entries())).toEqual({
      showId: "show-1",
      episodeId: "ep-s2e2",
    });
  });

  it("says when one send will not reach everyone: at most 5,000 go, the rest wait", async () => {
    render(panel({ pendingCount: 6000 }));

    expect(
      screen.getByText(
        (_, el) =>
          el?.tagName === "P" &&
          el.textContent ===
            `${tr.summary({ count: 5000, episode: "S2 · E3 — Test finale" })} ${tr.capNote(5000, 1000)}`,
      ),
    ).toBeInTheDocument();
    const dialog = await openDialog();
    expect(dialog).toHaveTextContent("5000 адресам");
  });

  it("is busy and cannot be pressed again while the send runs", async () => {
    let release!: (state: SendRemindersState) => void;
    render(
      panel(
        {},
        () =>
          new Promise<SendRemindersState>((resolve) => {
            release = resolve;
          }),
      ),
    );

    await confirmSend();

    const busy = await screen.findByRole("button", { name: tr.sendPending });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute("aria-busy", "true");
    expect(screen.getByLabelText(tr.episodeLabel)).toBeDisabled();

    // Let the send finish: React entangles pending async actions, so one
    // left hanging here would hold back every later test's transition.
    await act(async () => {
      release({ status: "ok", sent: 30, rejected: 0 });
    });
    expect(sendButton()).not.toBeDisabled();
  });
});

describe("RemindersPanel — when there is nothing to send", () => {
  it.each([
    ["the mail service is not connected", { configured: false }, tr.notConfigured],
    ["the show is not published", { isPublished: false }, tr.publishFirst],
    ["no episode is ready", { episodes: [] }, tr.noEpisodes],
    ["nobody is waiting", { pendingCount: 0 }, tr.noPending],
  ])("says why and offers no send button when %s", (_, props, copy) => {
    render(panel(props));
    expect(screen.getByText(copy)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: tr.sendCta })).toBeNull();
  });
});

describe("RemindersPanel — after sending", () => {
  it("does not subtract what was just sent from the fresh waiting count", async () => {
    // 100 were waiting; 70 went out. The revalidated page arrives with the
    // result and already says 30 — the panel used to show 30 − 70 → 0.
    const action = vi.fn<Action>(async () => ({ status: "ok", sent: 70, rejected: 0 }));
    const { rerender } = render(panel({ pendingCount: 100 }, action));

    await confirmSend();
    await screen.findByText(tr.sentOk(70));
    rerender(panel({ pendingCount: 30, sentCount: 70 }, action));

    expect(
      screen.getByText(tr.summary({ count: 30, episode: "S2 · E3 — Test finale" })),
    ).toBeInTheDocument();
    expect(sendButton()).toBeInTheDocument();
    expect(screen.getByText(tr.sentSoFar(70))).toBeInTheDocument();
  });

  it("hides the form once the queue is empty, and says everyone was handled", async () => {
    const action = vi.fn<Action>(async () => ({ status: "ok", sent: 30, rejected: 0 }));
    const { rerender } = render(panel({ pendingCount: 30 }, action));

    await confirmSend();
    await screen.findByText(tr.sentOk(30));
    rerender(panel({ pendingCount: 0, sentCount: 30 }, action));

    // No "send to 0 addresses" on offer.
    expect(screen.queryByRole("button", { name: tr.sendCta })).toBeNull();
    expect(screen.getByText(tr.allSent)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(tr.sentOk(30));
  });

  it("reports the addresses the mail service rejected as a number", async () => {
    render(panel({}, async () => ({ status: "ok", sent: 28, rejected: 2 })));

    await confirmSend();

    const result = await screen.findByRole("status");
    expect(result).toHaveTextContent(tr.sentOk(28));
    expect(result).toHaveTextContent(tr.rejected(2));
  });

  it("says nothing about rejections when there were none", async () => {
    render(panel({}, async () => ({ status: "ok", sent: 30, rejected: 0 })));
    await confirmSend();
    const result = await screen.findByRole("status");
    expect(result).toHaveTextContent(tr.sentOk(30));
    expect(result.textContent).toBe(tr.sentOk(30));
  });

  it("a failure half-way says what DID go out and what was rejected", async () => {
    render(
      panel({}, async () => ({
        status: "error",
        code: "send_failed",
        sent: 200,
        rejected: 3,
      })),
    );

    await confirmSend();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(tr.errorSendFailed);
    expect(alert).toHaveTextContent(tr.sentOk(200));
    expect(alert).toHaveTextContent(tr.rejected(3));
  });

  it.each([
    ["episode_invalid", tr.errorEpisodeInvalid],
    ["no_pending", tr.errorNoPending],
    ["not_configured", tr.notConfigured],
    ["unknown", tr.errorUnknown],
  ] as const)("says %s in the admin's words, with no numbers when nothing went", async (code, copy) => {
    render(panel({}, async () => ({ status: "error", code, sent: 0, rejected: 0 })));
    await confirmSend();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(copy);
  });

  it("falls back to the newest episode if the picked one is gone after a refresh", () => {
    const { rerender } = render(panel());
    fireEvent.change(screen.getByLabelText(tr.episodeLabel), {
      target: { value: "ep-s1e1" },
    });
    rerender(panel({ episodes: EPISODES.slice(0, 2) }));
    expect((screen.getByLabelText(tr.episodeLabel) as HTMLSelectElement).value).toBe("ep-s2e3");
  });
});

describe("reminders copy", () => {
  it("declines the count in Russian", () => {
    const say = (count: number) => tr.confirmSend({ count, episode: "E", show: "S" });
    expect(say(1)).toContain("1 адресу");
    expect(say(3)).toContain("3 адресам");
    expect(say(5)).toContain("5 адресам");
    expect(tr.rejected(1)).toContain("1 адрес отклонён");
    expect(tr.rejected(2)).toContain("2 адреса отклонены");
    expect(tr.rejected(5)).toContain("5 адресов отклонено");
    expect(tr.summary({ count: 21, episode: "E" })).toContain("21 адрес получит");
  });
});
