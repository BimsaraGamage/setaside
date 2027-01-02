import { useCallback, useEffect, useRef, useState } from "react";
import {
  type CardCheck,
  type CommitmentState,
  cardBalanceMinor,
  cardCheck,
  currentZoneName,
  currentZoneNames,
  type DayChoiceEntry,
  dayLabel,
  formatMoney,
  type IncomeKind,
  type PlaceKind,
  type ReminderSettings,
  type Speed,
  timeIn,
  todayIn,
  type Verdict,
} from "../money";
import { api } from "./api";

export {
  currentZoneName,
  dayLabel,
  entriesOf,
  inDaysLabel,
  lentNow,
  planExtras,
  potEntry,
  takenOut,
  usualDayWords,
} from "../money";

import { clearCopy, readCopy, saveCopy } from "./offline-copy";

export interface Current {
  settings: {
    salaryCurrency: string;
    spendingCurrency: string;
    homeTimeZone: string;
    usualPayDay: number;
    /** The phone's zone last asked about switching to (item 22); null: never asked. */
    askedTimeZone: string | null;
    /** The counting rate (spec 8); null with one currency or none set. */
    countingRate: string | null;
    /** Settings → Reminders (spec 12, item 25). */
    reminders: ReminderSettings;
    /** The turn-on banner above Today's reminders was dismissed. */
    reminderBannerDismissed: boolean;
  } | null;
  cycle: {
    id: string;
    startedOn: string;
    expectedSalaryOn: string;
    /** Rupee set-asides past the rupees are reserved from the dollars at it (spec 8); null: the counting rate. */
    reserveRate: string | null;
  } | null;
  incomes: {
    id: string;
    kind: IncomeKind;
    currency: string;
    amountMinor: number;
    toSavingsMinor: number;
    receivedOn: string;
    /** Who or what it came from (SAB-90). */
    note: string | null;
    /** The place it landed in (SAB-52). */
    placeId: string | null;
    /** Borrowed money and money paid back: their person entry (item 20). */
    personDebtId: string | null;
  }[];
  spends: Spend[];
  commitments: Commitment[];
  /**
   * The server's copies of entries the phone still has in its unsent queue (SAB-178): the server's own totals
   * (a place's balance, savings) count these, the screens show the phone's. Set on the phone only.
   */
  replaced?: { spends: Spend[]; payments: (Payment & { commitmentId: string })[] };
  /** Every pot, in use or not, with this cycle's amount (item 7). */
  pots: Pot[];
  /** Every card, in use or not, with what it owed before this cycle (item 18). */
  cards: Card[];
  /** Every instalment plan, oldest first, with what is paid so far (item 19). */
  plans: Plan[];
  /** Money lent to and borrowed from people, oldest first, with what is back so far (item 20). */
  people: Person[];
  /** Split bills, all cycles (SAB-100): "part of <what>" on their entries, and People's split view. */
  splits?: SplitRow[];
  /** Places money sits in, in list order, with the balance last typed (ticket SAB-50). */
  places: Place[];
  /** This cycle's conversions, newest first (item 16). */
  conversions: Conversion[];
  /** Last cycle's speeds, used in a cycle's first 3 days; null on the very first cycle (item 8). */
  lastCycle: { speed: Speed; pots: Record<string, Speed> } | null;
  /** This cycle's underspend answers (item 9). */
  dayChoices: DayChoiceEntry[];
  /** Every movement into and out of savings, all cycles, newest first (item 10). */
  savings: SavingsLine[];
  /** Prepayments from savings with their payback so far, oldest first (item 14). */
  prepayments: Prepayment[];
  /** Savings goals, oldest first, with what is moved toward each and their shares (SAB-68). */
  goals: Goal[];
  /** The "Every cycle" templates, paused ones too (item 11). */
  recurring: Recurring[];
  /** Undo salary day is allowed: nothing new entered since salary day started this cycle (item 13). */
  undoSalaryDay: boolean;
}

/** Dollars changed into rupees (item 16, spec 8), with what its rupees did when saved. */
export interface Conversion {
  id: string;
  givenMinor: number;
  receivedMinor: number;
  /** The rate actually got. */
  rate: string;
  /** Rupees that covered rupee set-asides not yet covered (bills first). */
  coveredMinor: number;
  /** The rate gain (to rupee savings) or, below zero, the loss (out of free money). */
  gainMinor: number;
  doneOn: string;
  /** The place the dollars came out of and the one the rupees went into (none moves no place). */
  fromPlaceId?: string | null;
  toPlaceId?: string | null;
}

/** A place money sits in (spec 6): a bank account or cash, in one currency. */
export interface Place {
  id: string;
  name: string;
  currency: string;
  /** Money for spending, or kept aside (free money is shared out to it last). */
  kind: PlaceKind;
  /** "Stop using this place": counted nowhere. */
  archived: boolean;
  /** The balance last typed; null while none was. */
  balanceMinor: number | null;
  /** When it was typed (ms since 1970). */
  checkedAt: number | null;
  /**
   * What the entries saved since it was typed moved (ticket SAB-51): spends and payments out of it,
   * Move money in and out. Below zero: money out. The balance now is `placeBalanceMinor`.
   */
  movedMinor?: number;
  /**
   * How far the balance last typed was from what the app had then (SAB-218): below zero, typed lower.
   * Null for the first one typed; missing from a copy an older version kept on the phone.
   */
  setByMinor?: number | null;
  /** Alert below this balance (SAB-102); null: no alert. */
  alertBelowMinor: number | null;
}

/** A credit card (item 18, spec 9). */
export interface Card {
  id: string;
  name: string;
  currency: string;
  /** "Stop using this card": not offered on the spend sheet. */
  archived: boolean;
  /** Card spends less card bill payments of ended cycles; this cycle's rows are added on the phone. */
  earlierMinor: number;
  /** The card limit (SAB-211); null or missing (a copy saved before limits): none set. */
  limitMinor?: number | null;
  /** The newest spend of ended cycles, "<day> <when entered, ms>": which card is big on Today. */
  lastSpend?: string | null;
  /** The newest bank figure and bill payment of ended cycles (SAB-212); missing on a copy saved before them. */
  bankBefore?: { minor: number; at: string } | null;
  paidBefore?: { minor: number; on: string } | null;
}

/** An instalment plan (item 19, spec 9) with what is paid so far, all cycles. */
export interface Plan {
  id: string;
  name: string;
  currency: string;
  priceMinor: number;
  paymentCount: number;
  paymentMinor: number;
  firstPaymentOn: string;
  /** The card it is on; null for a bank loan. */
  cardId: string | null;
  normalMonthlyMinor: number | null;
  /** Pay it all off was done on this day. */
  paidOffOn: string | null;
  /** What payments on its plan payments cover, all cycles. */
  paidMinor: number;
  /** Its plan payments finished with money paid. */
  paymentsMade: number;
  /** Pay extra and Pay it all off, all cycles. */
  extraMinor: number;
  extras: PlanExtra[];
}

/** Money lent to or borrowed from a person (item 20, spec 9), in its own currency. */
export interface Person {
  id: string;
  cycleId: string;
  personName: string;
  direction: "lent" | "borrowed";
  currency: string;
  amountMinor: number;
  madeOn: string;
  /** Settled on this day: closed, whatever is still owed. */
  settledOn: string | null;
  /** Lent: when it should be back (SAB-91); null for no date. */
  backBy: string | null;
  /** Lent: got back so far. Borrowed: what payments on its paybacks cover. All cycles. */
  backMinor: number;
  /** Lent: each Got it back (a `paid_back` income), oldest first. */
  gotBack: {
    id: string;
    cycleId: string;
    amountMinor: number;
    toSavingsMinor: number;
    on: string;
    /** Kept for a coming-up payback (SAB-100), so free money does not rise by it. */
    keptMinor?: number;
    keptForId?: string | null;
  }[];
  /** Borrowed: the income it came in as. */
  incomeId: string | null;
  /** The split bill it is part of (SAB-91); null when entered on its own. */
  splitId?: string | null;
  /** Lent: the place it came out of. Borrowed: where its income landed (SAB-122). */
  placeId?: string | null;
  /** Borrowed: the part of its income sent to savings (SAB-122). */
  toSavingsMinor?: number;
}

/** One split bill (SAB-100). */
export interface SplitRow {
  id: string;
  cycleId: string;
  what: string;
  madeOn: string;
  currency: string;
  /** The whole bill; null for a split made before totals were kept and with no one owing me. */
  totalMinor: number | null;
}

/** One Pay extra or Pay it all off (item 19). */
export interface PlanExtra {
  id: string;
  cycleId: string;
  amountMinor: number;
  paidFrom: "free" | "savings";
  paysOff: boolean;
  paidOn: string;
}

export interface Recurring {
  id: string;
  name: string;
  kind: "bill" | "savings" | "card_bill";
  currency: string;
  usualAmountMinor: number;
  usualDay: number;
  /** Off: paused, not filled in on salary day. */
  active: boolean;
  /** A card bill's card (item 18): salary day fills it from the card's balance. */
  cardId: string | null;
}

export interface Prepayment {
  id: string;
  name: string;
  currency: string;
  totalMinor: number;
  /** The usual payback each cycle. */
  paybackMinor: number;
  /** The normal monthly price and months covered, for the prepayment saving; null when not given. */
  normalMonthlyMinor: number | null;
  months: number | null;
  /** Moved back into savings so far, all cycles. */
  paidBackMinor: number;
  /** The day its money came out of savings. */
  startedOn: string;
}

/** A savings goal (SAB-68, spec 5): a target to save by a day; its shares are savings set-asides. */
export interface Goal {
  id: string;
  name: string;
  currency: string;
  targetMinor: number;
  byOn: string;
  /** "Already saved for it". */
  startMinor: number;
  stopped: boolean;
  /** What payments on its shares cover, all cycles. */
  movedMinor: number;
  shareCount: number;
  /** Every share, newest cycle first. */
  shares: GoalShare[];
  /** Each time it was lowered to what savings hold (SAB-133), newest first; none in a copy saved before it. */
  lowered?: { id: string; amountMinor: number; on: string }[];
}

export interface GoalShare {
  id: string;
  cycleId: string;
  /** Its cycle's first day. */
  startedOn: string;
  plannedMinor: number;
  state: CommitmentState;
  coveredMinor: number;
}

export interface SavingsLine {
  id: string;
  /** Put in, Take out, extra income to savings, a savings set-aside moved, a prepayment and its paybacks, Pay extra on a plan. */
  kind:
    | "put_in"
    | "take_out"
    | "from_free"
    | "income"
    | "leftover"
    | "set_aside"
    | "prepayment"
    | "payback"
    | "rate_gain"
    | "plan_extra"
    | "goal_spend"
    | "gone";
  cycleId: string;
  currency: string;
  /** Below zero: money out of savings. */
  amountMinor: number;
  on: string;
  /** The commitment's name for a set-aside or payback moved; the prepayment's name. */
  name: string | null;
  /** Take out "from a goal" (SAB-69): the savings goal it took from; a goal spend's goal (SAB-75); none: from no goal. */
  goalId?: string;
  /** What a goal spend bought ("Flights", SAB-75). */
  note?: string;
}

export interface Pot {
  id: string;
  name: string;
  currency: string;
  usualAmountMinor: number;
  /** "Stop using this pot". */
  archived: boolean;
  /** Set aside this cycle; null when it has no amount in this cycle. */
  amountMinor: number | null;
}

export interface Commitment {
  id: string;
  name: string;
  /** "bill", "savings" (a savings set-aside, item 10) or "savings_payback" (item 14); more with later items. */
  kind: string;
  currency: string;
  plannedMinor: number;
  dueOn: string;
  state: CommitmentState;
  /** Its "Every cycle" template, when the switch is on (item 11). */
  recurringId: string | null;
  /** Last cycle's commitment it carries on (item 11). */
  carriedFromId: string | null;
  /** The prepayment a payback to savings pays back (item 14). */
  prepaymentId: string | null;
  /** A card bill's card (item 18). */
  cardId: string | null;
  /** A plan payment's instalment plan (item 19). */
  planId: string | null;
  /** A payback to a person: the money borrowed (item 20). */
  personDebtId: string | null;
  /** A goal share: the savings goal it saves toward (SAB-68). */
  goalId?: string | null;
  /** Money got back and kept for it while it is coming up (SAB-100). */
  keptMinor?: number;
  /** Payments so far, oldest first (item 6). */
  payments: Payment[];
}

export interface Payment {
  id: string;
  amountMinor: number;
  currency: string;
  /** Paid in the other currency (item 17): what it covers of the commitment; null in its own. */
  coversMinor: number | null;
  paidOn: string;
  /** The place the money came out of (SAB-51); null or none moves no place. */
  placeId?: string | null;
  /** Made on this phone and not sent yet (item 24). */
  unsent?: boolean;
}

export interface Spend {
  id: string;
  spentOn: string;
  /** Time of day, "HH:MM" in the home time zone (SAB-109); none on older spends. */
  spentAt?: string | null;
  currency: string;
  amountMinor: number;
  note: string | null;
  /** The pot it came from; null means free money. */
  potId: string | null;
  /** Left out of the spending speed (item 8). */
  oneOff: boolean;
  /** The card it was paid with; null means cash (item 18). */
  cardId: string | null;
  /** The place the money came out of (SAB-51); null or none moves no place. */
  placeId?: string | null;
  /** A spend to finish (SAB-76): saved quickly, asked about until finished. */
  toFinish?: boolean;
  /** The split bill it is my share of (SAB-91). */
  splitId?: string | null;
  /** What the bank's message said was left on the card, and when (SAB-212). */
  bankLeftMinor?: number | null;
  bankLeftAt?: string | null;
  /** When it was entered (ms since 1970); none while it is not sent yet. */
  createdAt?: number;
  /** Made on this phone and not sent yet (item 24). */
  unsent?: boolean;
}

/** The current cycle's settings and cycle, once first use is done. */
export type Ready = Current & {
  settings: NonNullable<Current["settings"]>;
  cycle: NonNullable<Current["cycle"]>;
};

/** A card's balance now (spec 9): what it owed before this cycle, plus this cycle's card spends, less its bills' payments. */
export function cardBalance(data: Pick<Ready, "spends" | "commitments">, card: Card): number {
  return cardBalanceMinor(card, data.spends, data.commitments);
}

/**
 * A card in use against the bank's figure (SAB-212); null on a copy saved before this, which can't tell.
 * It changes no figure.
 */
export function bankCheck(
  data: Pick<Ready, "spends" | "commitments" | "cycle">,
  card: Card,
  today: string,
): CardCheck | null {
  if (card.archived || card.bankBefore === undefined) return null;
  return cardCheck(card, data.spends, data.commitments, { today, cycleStartedOn: data.cycle.startedOn });
}

/** The verdict chip's words (spec 7): "On track", "Runs out on Tue 24 Nov", "Used up", "Over by Rs 1,000". */
export function verdictLabel(v: Verdict, currency: string): string {
  switch (v.kind) {
    case "early":
      return "Too early to tell";
    case "on_track":
      return "On track";
    case "tight":
      return "Tight";
    case "runs_out":
      return `Runs out on ${dayLabel(v.on)}`;
    case "over":
      return `Over by ${formatMoney(v.overMinor, currency)}`;
    case "used_up":
      return "Used up";
  }
}

/** The numbers on screen are the ones kept on the phone, because the last load failed. */
export interface Stale {
  /** When they were loaded (ms since 1970). */
  since: number;
  /** The server couldn't be reached at all; false: it answered, but with an error. */
  offline: boolean;
}

/**
 * Settings, current cycle and its entries (GET /api/current). Each load is saved on the phone; when the server
 * can't be reached or answers with an error, the saved copy is shown and `stale` says from when and why
 * (item 23, spec 11). `onEnded`: the session ended while the app was open.
 */
export function useCurrent(userId: string, onEnded: () => void) {
  const [data, setData] = useState<Current | null>(null);
  const [error, setError] = useState(false);
  const [stale, setStale] = useState<Stale | null>(null);
  const ended = useRef(onEnded);
  ended.current = onEnded;
  /** The last good load, for a phone that couldn't save a copy. */
  const last = useRef<{ savedAt: number; data: Current } | null>(null);
  /** Loads are numbered as they start; one that ends after a later one has ended is dropped (SAB-142). */
  const started = useRef(0);
  const settled = useRef(0);
  const reload = useCallback(async () => {
    const n = ++started.current;
    let res: Response | null = null;
    let fresh: Current | null = null;
    try {
      res = await api.api.current.$get();
      if (res.ok) fresh = (await res.json()) as Current;
    } catch {
      // No connection (no answer), or an answer that can't be read.
    }
    if (n < settled.current) return;
    settled.current = n;
    if (fresh) {
      const now = Date.now();
      saveCopy(userId, fresh, now);
      last.current = { savedAt: now, data: fresh };
      setData(fresh);
      setStale(null);
      setError(false);
      return;
    }
    if (res?.status === 401 || res?.status === 403) {
      // Signed out or cut off on the server: what this phone holds is no longer this user's to see.
      clearCopy();
      const open = last.current !== null;
      last.current = null;
      setData(null);
      setStale(null);
      setError(true);
      // Only when it was open: a fresh start has just checked the sign-in.
      if (open) ended.current();
      return;
    }
    // The newer of the two: a phone with full storage still has an older copy.
    const copy = readCopy(userId);
    const kept = copy && copy.savedAt >= (last.current?.savedAt ?? 0) ? copy : last.current;
    // A copy from before first use was finished has no numbers to show.
    if (kept?.data.cycle) {
      setData(kept.data);
      setStale({ since: kept.savedAt, offline: res === null });
      setError(false);
    } else setError(true);
  }, [userId]);
  useEffect(() => {
    reload();
    const back = () => reload();
    // Opened again (a phone app kept in memory, a tab): what changed elsewhere meanwhile shows (SAB-95).
    const shown = () => document.visibilityState === "visible" && reload();
    window.addEventListener("online", back);
    document.addEventListener("visibilitychange", shown);
    return () => {
      window.removeEventListener("online", back);
      document.removeEventListener("visibilitychange", shown);
      // Loads still under way belong to a screen that is gone: they must not save a copy after sign out.
      settled.current = ++started.current;
    };
  }, [reload]);
  return { data, error, stale, reload };
}

/** Today's date in the home time zone; moves on at midnight there. */
export function useToday(timeZone: string): string {
  const [today, setToday] = useState(() => todayIn(timeZone, Date.now()));
  useEffect(() => {
    const tick = () => setToday(todayIn(timeZone, Date.now()));
    tick();
    const t = setInterval(tick, 30_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [timeZone]);
  return today;
}

/** The time of day in `timeZone`, "HH:MM", kept current like `useToday`. */
export function useTimeOfDay(timeZone: string): string {
  const [time, setTime] = useState(() => timeIn(timeZone, Date.now()));
  useEffect(() => {
    const tick = () => setTime(timeIn(timeZone, Date.now()));
    tick();
    const t = setInterval(tick, 30_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [timeZone]);
  return time;
}

/** The phone's own time zone, as a name the app lists. */
export function phoneTimeZone(): string {
  return currentZoneName(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
}

/** The zones to pick from, by current name; `current` (shown as its current name) is always in it. */
export function timeZones(current: string): string[] {
  const all = currentZoneNames(Intl.supportedValuesOf("timeZone"));
  const now = currentZoneName(current);
  return all.includes(now) ? all : [now, ...all];
}
