import type { Money } from "./amount";
import { addDays, type Day } from "./days";

/**
 * Day check (SAB-115, spec 10 › Past): every event of a day and whether it got recorded.
 *
 * Events come from outside the app, sent by an agent (`POST /api/agent/events`): a bank message
 * the agent read, a laptop session, a shared work item. An event with an amount and no status of
 * its own is recorded when a spend or money lent of the same amount and currency is in Setaside
 * that day; each entry answers one event, the one closest in time. An event the sender checked
 * itself carries its own status. His own mark wins over both. Entries no event names are listed
 * too, as recorded: they are events of the day that are in Setaside.
 */

export type EventStatus = "recorded" | "missing";
export type EventMark = "recorded" | "not_needed";
export type RowState = EventStatus | "not_needed";

export interface DayEvent {
  id: string;
  /** The sender's own label: "Bank message", "Laptop session", "Shared work". */
  kind: string;
  day: Day;
  /** "HH:MM" in the home time zone, if known. */
  at: string | null;
  title: string;
  amountMinor: number | null;
  currency: string | null;
  /** Set by the sender when it checked the record itself; null: matched against Setaside. */
  status: EventStatus | null;
  /** Where it got recorded, as the sender says ("ticket SAB-115"). */
  recordedIn: string | null;
  /** His own mark in the app. */
  mark: EventMark | null;
}

/** A Setaside entry of the day that an event can be matched to. */
export interface DayEntry {
  id: string;
  what: "spend" | "lent";
  day: Day;
  at: string | null;
  amountMinor: number;
  currency: string;
  /** The spend's note, or the person's name for money lent. */
  note: string | null;
}

export interface DayRow {
  kind: string;
  at: string | null;
  title: string;
  amount: Money | null;
  state: RowState;
  recordedIn: string | null;
  /** The event shown (null for a Setaside entry no event names). */
  eventId: string | null;
  /** The Setaside entry it was matched to, or the entry shown. */
  entryId: string | null;
  /** His own mark decides it (he can undo it). */
  marked: boolean;
}

export interface DayCheck {
  rows: DayRow[];
  recorded: number;
  missing: number;
}

const minutes = (at: string | null) => {
  const m = at ? /^(\d{2}):(\d{2})$/.exec(at) : null;
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/** Minutes apart; a pair where either has no time comes after every timed pair. */
const apart = (a: string | null, b: string | null) => {
  const x = minutes(a);
  const y = minutes(b);
  return x === null || y === null ? 24 * 60 : Math.abs(x - y);
};

const entryWords = (e: DayEntry) =>
  e.what === "lent" ? `lent to ${e.note ?? "someone"}` : (e.note ?? "spend");

/** One day's rows, by time (rows with no time last), with the recorded and missing counts. */
export function dayCheck(events: readonly DayEvent[], entries: readonly DayEntry[]): DayCheck {
  // Events that need a Setaside entry: an amount, no status of their own, no mark.
  const open = events.filter((e) => e.mark === null && e.status === null && e.amountMinor !== null);
  const pairs: { e: number; s: number; d: number }[] = [];
  open.forEach((ev, e) => {
    entries.forEach((en, s) => {
      if (en.amountMinor === ev.amountMinor && en.currency === ev.currency)
        pairs.push({ e, s, d: apart(ev.at, en.at) });
    });
  });
  pairs.sort((a, b) => a.d - b.d || a.e - b.e || a.s - b.s);
  const matched = new Map<string, DayEntry>();
  const used = new Set<number>();
  for (const p of pairs) {
    const ev = open[p.e] as DayEvent;
    if (matched.has(ev.id) || used.has(p.s)) continue;
    matched.set(ev.id, entries[p.s] as DayEntry);
    used.add(p.s);
  }

  const rows: DayRow[] = events.map((ev) => {
    const amount =
      ev.amountMinor !== null && ev.currency ? { minor: ev.amountMinor, currency: ev.currency } : null;
    const base = {
      kind: ev.kind,
      at: ev.at,
      title: ev.title,
      amount,
      eventId: ev.id,
      marked: ev.mark !== null,
    };
    if (ev.mark === "recorded")
      return { ...base, state: "recorded", recordedIn: "Marked by you", entryId: null };
    if (ev.mark === "not_needed") return { ...base, state: "not_needed", recordedIn: null, entryId: null };
    if (ev.status) return { ...base, state: ev.status, recordedIn: ev.recordedIn, entryId: null };
    const entry = matched.get(ev.id);
    if (entry)
      return { ...base, state: "recorded", recordedIn: `Setaside: ${entryWords(entry)}`, entryId: entry.id };
    return { ...base, state: "missing", recordedIn: null, entryId: null };
  });
  entries.forEach((en, s) => {
    if (used.has(s)) return;
    rows.push({
      kind: en.what === "lent" ? "Money lent" : "Spend",
      at: en.at,
      title: en.what === "lent" ? `Lent to ${en.note ?? "someone"}` : (en.note ?? "Spend"),
      amount: { minor: en.amountMinor, currency: en.currency },
      state: "recorded",
      recordedIn: "Setaside",
      eventId: null,
      entryId: en.id,
      marked: false,
    });
  });

  const order = rows.map((r, i) => ({ r, i, m: minutes(r.at) }));
  order.sort((a, b) => (a.m ?? 24 * 60) - (b.m ?? 24 * 60) || a.i - b.i);
  const sorted = order.map((o) => o.r);
  return {
    rows: sorted,
    recorded: sorted.filter((r) => r.state === "recorded").length,
    missing: sorted.filter((r) => r.state === "missing").length,
  };
}

export interface DaySummary {
  day: Day;
  recorded: number;
  missing: number;
}

/** Each day from `from` to `to`, newest first, with its counts (zero on a day with nothing). */
export function daySummaries(
  from: Day,
  to: Day,
  events: readonly DayEvent[],
  entries: readonly DayEntry[],
): DaySummary[] {
  const out: DaySummary[] = [];
  for (let day = to; day >= from; day = addDays(day, -1)) {
    const { recorded, missing } = dayCheck(
      events.filter((e) => e.day === day),
      entries.filter((e) => e.day === day),
    );
    out.push({ day, recorded, missing });
  }
  return out;
}
