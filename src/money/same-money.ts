import type { IncomeKind } from "./cycle";
import type { Told } from "./plain-words";
import { type InSpend, plainNote, sameSpend } from "./same-spend";
import { NOT_ENTERED_NOTE } from "./savings";

/** What is in already this cycle, as far as telling a double of any kind needs it (SAB-194). */
export interface InNow {
  spends: InSpend[];
  commitments: {
    id: string;
    name: string;
    payments: { id: string; amountMinor: number; currency: string; paidOn: string }[];
  }[];
  incomes: {
    id: string;
    kind: IncomeKind;
    amountMinor: number;
    currency: string;
    receivedOn: string;
    note: string | null;
    personDebtId: string | null;
  }[];
  people: {
    id: string;
    direction: "lent" | "borrowed";
    personName: string;
    amountMinor: number;
    currency: string;
    madeOn: string;
  }[];
  savings: { id: string; kind: string; amountMinor: number; currency: string; on: string }[];
  /** Move money (SAB-203): only there when asked for, `on` is the day it was entered. */
  moves?: MoveIn[];
}

export interface MoveIn {
  id: string;
  /** Out of this place, as on a card. */
  placeId: string;
  toPlaceId: string;
  amountMinor: number;
  currency: string;
  on: string;
}

type Of<K extends Told["kind"]> = Extract<Told, { kind: K }>;

/** Which money that came in a card may be: said as a loan, it may be in as extra income, and the other way. */
const CAME_IN: Record<"income" | "borrowed" | "gotBack", IncomeKind[]> = {
  income: ["extra", "loan", "borrowed", "paid_back", "salary"],
  borrowed: ["borrowed", "loan", "extra"],
  gotBack: ["paid_back", "extra"],
};

/** One names the other in whole words: "rent" and "House rent", "Felix" and "loan from Felix". */
function alike(a: string, b: string): boolean {
  return a !== "" && b !== "" && (` ${a} `.includes(` ${b} `) || ` ${b} `.includes(` ${a} `));
}

/**
 * The id of the entry that is in already and looks the same as this one (SAB-194), or null: the same amount,
 * currency and day, and the same bill, person or way. It only says so; the entry can still be saved.
 * `mine`: ids the cards of this reading save under, which are never each other's double. A pot has no entry
 * of its own to compare, and a changed amount saves the same twice.
 */
export function sameMoney(e: Told, all: InNow, today: string, mine: Set<string> = new Set()): string | null {
  if (!e.amountMinor) return null;
  const alikeMinor = (x: { id: string; amountMinor: number; currency: string }) =>
    !mine.has(x.id) && x.amountMinor === e.amountMinor && x.currency === e.currency;
  // Loans, money got back and savings are saved as today, whatever day was said.
  const day = (on: string) => on === e.on || on === today;
  switch (e.kind) {
    case "spend": {
      const spend = sameSpend(
        e,
        all.spends.filter((s) => !mine.has(s.id)),
      );
      return spend?.id ?? paidBill(e, all, alikeMinor);
    }
    case "payment":
      return (
        all.commitments
          .find((c) => c.id === e.commitmentId)
          ?.payments.find((p) => alikeMinor(p) && p.paidOn === e.on)?.id ?? null
      );
    case "income":
      return cameIn(e.kind, e.note, all, (i) => alikeMinor(i) && i.receivedOn === e.on);
    case "lent":
    case "borrowed": {
      const person = all.people.find(
        (p) =>
          p.direction === e.kind &&
          alikeMinor(p) &&
          day(p.madeOn) &&
          plainNote(p.personName) === plainNote(e.personName),
      );
      if (person) return person.id;
      if (e.kind === "lent") return null;
      return cameIn(e.kind, e.personName, all, (i) => alikeMinor(i) && day(i.receivedOn));
    }
    case "gotBack": {
      const who = all.people.find((p) => p.id === e.personId)?.personName ?? null;
      return cameIn(e.kind, who, all, (i) => alikeMinor(i) && day(i.receivedOn));
    }
    case "savings":
      return (
        all.savings.find(
          (l) =>
            l.kind === e.direction && day(l.on) && alikeMinor({ ...l, amountMinor: Math.abs(l.amountMinor) }),
        )?.id ?? null
      );
    case "move":
      // Dated by when it was entered, so one entered on any day since the day said may be it.
      return (
        all.moves?.find(
          (m) =>
            alikeMinor(m) &&
            m.placeId === e.placeId &&
            m.toPlaceId === e.toPlaceId &&
            m.on >= e.on &&
            m.on <= today,
        )?.id ?? null
      );
    default:
      return null;
  }
}

/** A bill paid already is no longer open, so "paid rent" said again reads as a spend named rent. */
function paidBill(
  e: Of<"spend">,
  all: InNow,
  fits: (p: InNow["commitments"][number]["payments"][number]) => boolean,
): string | null {
  for (const c of all.commitments) {
    if (!alike(plainNote(c.name), plainNote(e.note))) continue;
    const p = c.payments.find((x) => fits(x) && x.paidOn === e.on);
    if (p) return p.id;
  }
  return null;
}

/** Money that came in: from the same one, or with no name on one side. Two friends' equal shares are two. */
function cameIn(
  kind: keyof typeof CAME_IN,
  who: string | null,
  all: InNow,
  fits: (i: InNow["incomes"][number]) => boolean,
): string | null {
  const said = plainNote(who);
  let unnamed: string | null = null;
  for (const i of all.incomes) {
    // Money counted as not entered has its own question on the card (SAB-129).
    if (!CAME_IN[kind].includes(i.kind) || i.note === NOT_ENTERED_NOTE || !fits(i)) continue;
    const from = plainNote(i.note ?? all.people.find((p) => p.id === i.personDebtId)?.personName ?? null);
    if (alike(said, from)) return i.id;
    if (!said || !from) unnamed ??= i.id;
  }
  return unnamed;
}
