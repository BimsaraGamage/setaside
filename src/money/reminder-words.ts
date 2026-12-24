import { formatMoney, type Minor } from "./amount";
import type { CommitmentEntry } from "./commitment";
import type { ConversionEntry } from "./conversion";
import type { CycleEntries, DayChoiceEntry, IncomeEntry } from "./cycle";
import type { Day } from "./days";
import { type PlaceOut, placeBalanceMinor } from "./place";
import { type LowBalancePlace, type Reminder, type ReminderSettings, reminders } from "./reminders";
import type { Speed } from "./speed";
import type { SpendEntry } from "./spend";

/**
 * The reminders in words and the cycle's entries from what GET /api/current gives
 * (spec 12). The phone's list on Today and the cron's phone notifications (item 26)
 * both use these, so they say the same thing.
 */

const longDay = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
const shortDay = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** "Mon 30 Nov" from a plain day. */
export function dayLabel(day: string, weekday = true): string {
  const d = new Date(`${day}T00:00:00Z`);
  return (weekday ? longDay : shortDay).format(d).replace(",", "");
}

/** What follows a day of the month: "st" for the 1st, "th" for the 12th. */
export function dayEnding(day: number): string {
  if (day >= 11 && day <= 13) return "th";
  return { 1: "st", 2: "nd", 3: "rd" }[day % 10] ?? "th";
}

/**
 * The day an Every cycle commitment comes back on (spec 3): "on the 15th"; past
 * the 28th, a shorter month's last day (SAB-107).
 */
export function usualDayWords(day: number): string {
  if (!Number.isInteger(day) || day < 1 || day > 31) return "on its day of the month";
  const short = day > 28 ? ", or the month's last day when it is shorter" : "";
  return `on the ${day}${dayEnding(day)} of each month${short}`;
}

/** "today", "in 3 days", "2 days late". */
export function inDaysLabel(n: number): string {
  if (n === 0) return "today";
  if (n < 0) return `${-n} day${n === -1 ? "" : "s"} late`;
  return `in ${n} day${n === 1 ? "" : "s"}`;
}

/** "1 spend to finish", "2 spends to finish" (SAB-76). */
export function toFinishLabel(n: number): string {
  return `${n} spend${n === 1 ? "" : "s"} to finish`;
}

/** One reminder in words, as the list and the morning summary say it (spec 12). */
export function reminderText(r: Reminder): string {
  switch (r.kind) {
    case "due_today":
      return `${r.name} ${r.lateDays === 0 ? "due today" : inDaysLabel(-r.lateDays)} · ${formatMoney(r.stillMinor, r.currency)}`;
    case "back_late":
      return `${r.personName} owes ${formatMoney(r.owedMinor, r.currency)} · ${r.lateDays === 0 ? "back by today" : `back by ${dayLabel(r.backBy, false)}, ${inDaysLabel(-r.lateDays)}`}`;
    case "due_soon":
      return `${r.name} ${inDaysLabel(r.inDays)} · ${formatMoney(r.stillMinor, r.currency)}`;
    case "running_out": {
      const who = r.name ?? "Free money";
      const v = r.verdict;
      if (v.kind === "tight") return `${who}: tight`;
      if (v.kind === "runs_out") return `${who}: runs out on ${dayLabel(v.on)}`;
      if (v.kind === "used_up") return `${who}: used up`;
      return `${who}: over by ${formatMoney(v.overMinor, r.currency)}`;
    }
    case "salary_late":
      return `Salary late: expected ${dayLabel(r.expectedOn)}, ${r.lateDays} day${r.lateDays === 1 ? "" : "s"} ago`;
    case "questions": {
      const parts: string[] = [];
      if (r.unspentDays > 0) {
        const when = r.unspentDays === 1 ? "yesterday" : `in the last ${r.unspentDays} days`;
        parts.push(
          `${formatMoney(r.unspentMinor, r.currency)} not spent ${when}: spread it or add to today?`,
        );
      }
      const asks: string[] = [];
      if (r.unpaid > 0) asks.push(`${r.unpaid} unpaid bill${r.unpaid === 1 ? "" : "s"}`);
      if (r.overMinor > 0) asks.push(`an overspend of ${formatMoney(r.overMinor, r.currency)}`);
      if (asks.length > 0) parts.push(`Salary day will ask about ${asks.join(" and ")}`);
      return parts.join(" · ");
    }
    case "low_balance":
      return `${r.name} is low: ${formatMoney(r.balanceMinor, r.currency)} · alert below ${formatMoney(r.alertBelowMinor, r.currency)}`;
    case "spend_nudge": {
      const ask = "Any spends today? Add them on Today";
      if (r.toFinish === 0) return ask;
      const finish = toFinishLabel(r.toFinish);
      return r.spentToday ? finish : `${ask} · ${finish}`;
    }
  }
}

/** A reminder's subject, for "send once" (spec 12): the commitment, the pot or free money, the place, or none. */
export function reminderSubject(r: Reminder): string | null {
  if (r.kind === "low_balance") return r.placeId;
  if (r.kind === "due_today" || r.kind === "due_soon" || r.kind === "back_late") return r.id;
  if (r.kind === "running_out") return r.potId ?? "free";
  return null;
}

/** The current cycle as GET /api/current gives it: what the reminders need. */
export interface CurrentData {
  settings: {
    spendingCurrency: string;
    salaryCurrency: string;
    countingRate: string | null;
    reminders: ReminderSettings;
  };
  cycle: { id: string; startedOn: Day; expectedSalaryOn: Day; reserveRate: string | null };
  conversions: ConversionEntry[];
  lastCycle: { speed: Speed; pots: Record<string, Speed> } | null;
  dayChoices: DayChoiceEntry[];
  incomes: IncomeEntry[];
  spends: SpendEntry[];
  commitments: (CommitmentEntry & { id: string; name: string })[];
  pots: { id: string; name: string; currency: string; amountMinor: number | null; archived: boolean }[];
  savings: { kind: string; cycleId: string; currency: string; amountMinor: Minor; on: Day }[];
  plans: {
    currency: string;
    extras: { cycleId: string; amountMinor: Minor; paidFrom: "free" | "savings" }[];
  }[];
  people: {
    id: string;
    personName: string;
    direction: "lent" | "borrowed";
    cycleId: string;
    currency: string;
    amountMinor: Minor;
    backMinor: Minor;
    settledOn: Day | null;
    backBy: Day | null;
  }[];
  /** Places with the balance last typed and what entries moved since (SAB-50, SAB-51); the level of SAB-102. */
  places?: PlaceRow[];
}

/** A place row of Today's read, as the low balance reminder needs it. */
export interface PlaceRow {
  id: string;
  name: string;
  currency: string;
  archived: boolean;
  balanceMinor: Minor | null;
  movedMinor?: Minor | null;
  alertBelowMinor?: Minor | null;
}

/** The places with their balance now (spec 6), less this phone's unsent entries out of them (SAB-102). */
export function lowBalancePlaces(places: PlaceRow[], unsent: PlaceOut[] = []): LowBalancePlace[] {
  return places.map((p) => ({
    id: p.id,
    name: p.name,
    currency: p.currency,
    archived: p.archived,
    balanceMinor: placeBalanceMinor(p, unsent),
    alertBelowMinor: p.alertBelowMinor ?? null,
  }));
}

/** A pot as the money rules need it. */
export function potEntry(p: CurrentData["pots"][number]) {
  return { id: p.id, currency: p.currency, amountMinor: p.amountMinor ?? 0, archived: p.archived };
}

/** Money lent to people this cycle (item 20): out of free money at once. */
export function lentNow(data: Pick<CurrentData, "people" | "cycle">) {
  return data.people
    .filter((p) => p.direction === "lent" && p.cycleId === data.cycle.id)
    .map((p) => ({ currency: p.currency, amountMinor: p.amountMinor }));
}

/** This cycle's Pay extra from free money (item 19): out of free money at once. */
export function planExtras(data: Pick<CurrentData, "plans" | "cycle">) {
  return data.plans.flatMap((p) =>
    p.extras
      .filter((x) => x.paidFrom === "free" && x.cycleId === data.cycle.id)
      .map((x) => ({ currency: p.currency, amountMinor: x.amountMinor })),
  );
}

/**
 * This cycle's take-outs from savings, as the money rules need them (they are free
 * money), and free money sent to savings (SAB-128): the same the other way, below zero.
 */
export function takenOut(data: Pick<CurrentData, "savings" | "cycle">) {
  return data.savings
    .filter((l) => (l.kind === "take_out" || l.kind === "from_free") && l.cycleId === data.cycle.id)
    .map((l) => ({ currency: l.currency, amountMinor: -l.amountMinor, movedOn: l.on }));
}

/** The money rules' entries for the current cycle. */
export function entriesOf(data: CurrentData) {
  return {
    spendingCurrency: data.settings.spendingCurrency,
    salaryCurrency: data.settings.salaryCurrency,
    countingRate: data.settings.countingRate,
    reserveRate: data.cycle.reserveRate,
    conversions: data.conversions,
    startedOn: data.cycle.startedOn,
    expectedSalaryOn: data.cycle.expectedSalaryOn,
    lastSpeed: data.lastCycle?.speed ?? null,
    dayChoices: data.dayChoices,
    incomes: data.incomes,
    spends: data.spends,
    commitments: data.commitments,
    pots: data.pots.map(potEntry),
    takenOut: takenOut(data),
    planExtras: planExtras(data),
    lent: lentNow(data),
  } satisfies CycleEntries;
}

/**
 * Today's reminders from the current cycle (spec 12): the list on Today and the cron use this.
 * `unsent`: entries out of a place this phone has not sent yet (the cron has none).
 */
export function remindersOfCurrent(
  data: CurrentData,
  today: Day,
  time: string,
  unsent: PlaceOut[] = [],
): Reminder[] {
  return reminders({
    entries: entriesOf(data),
    commitments: data.commitments,
    pots: data.pots.map((p) => ({ ...potEntry(p), name: p.name })),
    potLastSpeeds: data.lastCycle?.pots,
    today,
    time,
    settings: data.settings.reminders,
    people: data.people,
    places: lowBalancePlaces(data.places ?? [], unsent),
  });
}
