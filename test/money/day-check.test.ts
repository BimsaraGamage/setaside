import { describe, expect, it } from "vitest";
import { type DayEntry, type DayEvent, dayCheck, daySummaries } from "../../src/money";

// SAB-115 · Day check (spec 10, Past): every event of a day with whether it got recorded.

const ev = (over: Partial<DayEvent> & { id: string }): DayEvent => ({
  kind: "Bank message",
  day: "2026-12-02",
  at: null,
  title: "Card used",
  amountMinor: null,
  currency: null,
  status: null,
  recordedIn: null,
  mark: null,
  ...over,
});

const spend = (over: Partial<DayEntry> & { id: string }): DayEntry => ({
  what: "spend",
  day: "2026-12-02",
  at: null,
  amountMinor: 1_000_00,
  currency: "LKR",
  note: null,
  ...over,
});

describe("dayCheck", () => {
  it("a bank message with a spend of the same amount that day is recorded", () => {
    const out = dayCheck(
      [ev({ id: "e1", amountMinor: 1_000_00, currency: "LKR", at: "09:10" })],
      [spend({ id: "s1", note: "Lunch", at: "09:12" })],
    );
    expect(out.rows).toEqual([
      expect.objectContaining({
        eventId: "e1",
        state: "recorded",
        recordedIn: "Setaside: Lunch",
        entryId: "s1",
      }),
    ]);
    expect(out).toMatchObject({ recorded: 1, missing: 0 });
  });

  it("one without a matching spend is missing; a spend no message names is still listed as recorded", () => {
    const out = dayCheck(
      [ev({ id: "e1", amountMinor: 450_00, currency: "LKR", at: "10:00" })],
      [spend({ id: "s1", at: "08:00", note: "Bus" })],
    );
    expect(out.rows.map((r) => [r.kind, r.state, r.entryId ?? r.eventId])).toEqual([
      ["Spend", "recorded", "s1"],
      ["Bank message", "missing", "e1"],
    ]);
    expect(out).toMatchObject({ recorded: 1, missing: 1 });
  });

  it("each spend answers one message only: two messages, one spend, one is missing", () => {
    const out = dayCheck(
      [
        ev({ id: "e1", amountMinor: 1_000_00, currency: "LKR", at: "09:00" }),
        ev({ id: "e2", amountMinor: 1_000_00, currency: "LKR", at: "18:00" }),
      ],
      [spend({ id: "s1", at: "18:05" })],
    );
    // The spend goes to the message closest in time.
    expect(out.rows.map((r) => [r.eventId, r.state])).toEqual([
      ["e1", "missing"],
      ["e2", "recorded"],
    ]);
  });

  it("matches currency too, and money lent counts as recorded", () => {
    const out = dayCheck(
      [
        ev({ id: "e1", amountMinor: 1_000_00, currency: "USD" }),
        ev({ id: "e2", amountMinor: 300_00, currency: "LKR" }),
      ],
      [
        spend({ id: "s1" }),
        {
          id: "p1",
          what: "lent",
          day: "2026-12-02",
          at: null,
          amountMinor: 300_00,
          currency: "LKR",
          note: "Dilka",
        },
      ],
    );
    const by = Object.fromEntries(out.rows.map((r) => [r.eventId ?? r.entryId, r]));
    expect(by.e1?.state).toBe("missing");
    expect(by.e2).toMatchObject({ state: "recorded", recordedIn: "Setaside: lent to Dilka" });
    expect(by.s1?.state).toBe("recorded");
  });

  it("an event the sender already checked keeps its own status and where", () => {
    const out = dayCheck(
      [
        ev({ id: "e1", kind: "Laptop session", status: "recorded", recordedIn: "ticket SAB-115" }),
        ev({ id: "e2", kind: "Shared work", status: "missing" }),
      ],
      [],
    );
    expect(out.rows.map((r) => [r.state, r.recordedIn])).toEqual([
      ["recorded", "ticket SAB-115"],
      ["missing", null],
    ]);
  });

  it("his own mark wins: recorded by hand, or not needed (left out of both counts)", () => {
    const out = dayCheck(
      [
        ev({ id: "e1", status: "missing", mark: "recorded" }),
        ev({ id: "e2", amountMinor: 5_00, currency: "LKR", mark: "not_needed" }),
      ],
      [spend({ id: "s1", amountMinor: 5_00 })],
    );
    expect(out.rows.map((r) => [r.eventId ?? r.entryId, r.state, r.recordedIn])).toEqual([
      ["e1", "recorded", "Marked by you"],
      ["e2", "not_needed", null],
      // A not-needed message takes no spend.
      ["s1", "recorded", "Setaside"],
    ]);
    expect(out).toMatchObject({ recorded: 2, missing: 0 });
  });

  it("rows run by time; rows with no time go last", () => {
    const out = dayCheck(
      [ev({ id: "e1", status: "missing" }), ev({ id: "e2", status: "missing", at: "23:00" })],
      [spend({ id: "s1", at: "07:30" })],
    );
    expect(out.rows.map((r) => r.eventId ?? r.entryId)).toEqual(["s1", "e2", "e1"]);
  });
});

describe("daySummaries", () => {
  it("counts each day from `from` to `to`, newest first, days with nothing at zero", () => {
    const out = daySummaries(
      "2026-12-01",
      "2026-12-03",
      [ev({ id: "e1", day: "2026-12-03", amountMinor: 1_00, currency: "LKR" })],
      [spend({ id: "s1", day: "2026-12-01" })],
    );
    expect(out).toEqual([
      { day: "2026-12-03", recorded: 0, missing: 1 },
      { day: "2026-12-02", recorded: 0, missing: 0 },
      { day: "2026-12-01", recorded: 1, missing: 0 },
    ]);
  });
});
