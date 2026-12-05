import { describe, expect, it } from "vitest";

import {
  REMINDER_BATCH_SIZE,
  REMINDER_MAX_BATCHES,
  REMINDER_MAX_PER_SEND,
  planReminderSend,
} from "./reminder-dispatch";

// How many emails one "send" dispatches. The numbers themselves are an
// owner decision (100 a batch, 50 batches); this pins that the panel's
// confirmation and the action read the same ones.

describe("reminder dispatch limits", () => {
  it("one send is at most 50 batches of 100 — 5,000 emails", () => {
    expect(REMINDER_BATCH_SIZE).toBe(100);
    expect(REMINDER_MAX_BATCHES).toBe(50);
    expect(REMINDER_MAX_PER_SEND).toBe(5000);
  });
});

describe("planReminderSend", () => {
  it("sends the whole backlog while it fits in one send", () => {
    expect(planReminderSend(0)).toEqual({ sending: 0, left: 0 });
    expect(planReminderSend(1)).toEqual({ sending: 1, left: 0 });
    expect(planReminderSend(5000)).toEqual({ sending: 5000, left: 0 });
  });

  it("caps at 5,000 and says how many stay waiting", () => {
    expect(planReminderSend(5001)).toEqual({ sending: 5000, left: 1 });
    expect(planReminderSend(12345)).toEqual({ sending: 5000, left: 7345 });
  });

  it("treats a nonsense count as an empty backlog, never a negative send", () => {
    expect(planReminderSend(-3)).toEqual({ sending: 0, left: 0 });
    expect(planReminderSend(2.9)).toEqual({ sending: 2, left: 0 });
  });
});
