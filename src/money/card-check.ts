import type { Minor } from "./amount";
import { type CardBillEntry, type CardEntry, cardBalanceMinor, isCardBill } from "./card";
import { addDays, type Day, daysBetween } from "./days";
import type { SpendEntry } from "./spend";

/**
 * What the bank said was left on a card (SAB-212), kept with the saved spend its message was about: the amount and
 * the message's own day and time, "2026-12-30 14:15" or only "2026-12-30". Nothing else of the message is kept.
 */
export interface BankLeft {
  bankLeftMinor?: Minor | null;
  bankLeftAt?: string | null;
}

/** A spend as the check needs it. */
export type CheckSpend = SpendEntry &
  BankLeft & {
    id: string;
    spentAt?: string | null;
    /** When it was entered; none while it is not sent yet. */
    createdAt?: number;
  };

/** A card as the check needs it, with the newest of each from the cycles before this one. */
export type CheckCard = Pick<CardEntry, "id" | "earlierMinor"> & {
  limitMinor?: Minor | null;
  /** The newest bank figure of ended cycles; undefined on a copy saved before this check. */
  bankBefore?: { minor: Minor; at: string } | null;
  /** The newest card bill payment of ended cycles: the bank may not have seen it yet. */
  paidBefore?: { minor: Minor; on: Day } | null;
};

/** Credit left against the bank's figure. It only says; no figure of his is changed by it. */
export type CardCheck =
  /** No bank figure was ever kept. */
  | { state: "never" }
  /** Too long ago to compare, or it differs and the cycle it belongs to has ended. `on`: the message's day. */
  | { state: "old"; on: Day }
  | { state: "same"; on: Day }
  /** The bank has `byMinor` more (below zero: less) left. `limitMinor`: the limit that would make them the same. */
  | { state: "differs"; on: Day; byMinor: Minor; limitMinor: Minor | null }
  /** No limit set: what he owed and what the bank had left come to this one. */
  | { state: "offer"; on: Day; limitMinor: Minor };

/** A bank figure older than this is not compared any more. */
export const BANK_LEFT_DAYS = 14;
/** A bill payment takes the bank a few days to take in. */
const PAYMENT_DAYS = 3;
/** Entries whose place before or after the message is not sure; more than these are left where they stand. */
const MAX_LOOSE = 12;

const BANK_LEFT_AT = /^\d{4}-\d{2}-\d{2}(?: (?:[01]\d|2[0-3]):[0-5]\d)?$/;

/** A bank figure fit to keep: an amount from zero and its day, with or without a time. */
export const isBankLeft = (minor: unknown, at: unknown): boolean =>
  typeof minor === "number" &&
  Number.isSafeInteger(minor) &&
  minor >= 0 &&
  typeof at === "string" &&
  BANK_LEFT_AT.test(at);

/** Can some of these add up to `want`? */
function addsUpTo(want: Minor, parts: Minor[]): boolean {
  let sums = new Set([0]);
  for (const p of parts.slice(0, MAX_LOOSE)) sums = new Set([...sums, ...[...sums].map((s) => s + p)]);
  return sums.has(want);
}

/**
 * Checks a card's credit left with the newest bank figure (spec 9). The figure is from the moment of its message,
 * so what was entered for after it is taken off first. Its own spend, and every other spend a bank figure came
 * with, count as before it. The newest is by the message's day and time: one with no time never beats one of that
 * day that has it.
 *
 * Some entries can't be placed for sure: a spend of that day typed in later, or with no time, and a bill payment
 * the bank may not have taken in. When placing those the other way makes both figures the same, they are the same.
 */
export function cardCheck(
  card: CheckCard,
  spends: CheckSpend[],
  commitments: CardBillEntry[],
  dates: { today: Day; cycleStartedOn: Day },
): CardCheck {
  const mine = spends.filter((s) => s.cardId === card.id);
  let bank = card.bankBefore ?? null;
  let own: CheckSpend | null = null;
  const entered = (s: CheckSpend | null) => s?.createdAt ?? Number.POSITIVE_INFINITY;
  for (const s of mine) {
    if (s.bankLeftMinor == null || !s.bankLeftAt) continue;
    if (bank && s.bankLeftAt < bank.at) continue;
    // Two of the same moment: the one entered last.
    if (own && s.bankLeftAt === bank?.at && entered(s) < entered(own)) continue;
    bank = { minor: s.bankLeftMinor, at: s.bankLeftAt };
    own = s;
  }
  if (!bank) return { state: "never" };
  const on = bank.at.slice(0, 10);
  const time = bank.at.slice(11) || null;
  // What ended cycles had after it is not known here, and they are locked.
  const ended = on < dates.cycleStartedOn;
  if (daysBetween(on, dates.today) > BANK_LEFT_DAYS) return { state: "old", on };

  let after = 0;
  // What the difference moves by when one unsure entry is placed the other way.
  const loose: Minor[] = [];
  const place = (minor: Minor, isAfter: boolean, sure: boolean) => {
    if (isAfter) after += minor;
    if (!sure) loose.push(isAfter ? minor : -minor);
  };
  for (const s of mine) {
    if (s.id === own?.id) continue;
    const told = s.bankLeftMinor != null && s.bankLeftAt;
    if (told) place(s.amountMinor, false, told !== on && told !== bank.at);
    else if (s.spentOn !== on) place(s.amountMinor, s.spentOn > on, true);
    else if (time && s.spentAt && s.spentAt <= time) place(s.amountMinor, false, true);
    else place(s.amountMinor, !!time && !!s.spentAt, false);
  }
  const paid = (minor: Minor, paidOn: Day) =>
    place(-minor, paidOn >= on, paidOn > on || paidOn < addDays(on, -PAYMENT_DAYS));
  for (const c of commitments) {
    if (!isCardBill(c) || c.cardId !== card.id) continue;
    for (const p of c.payments ?? [])
      paid(p.currency === c.currency ? p.amountMinor : (p.coversMinor ?? 0), p.paidOn);
  }
  if (card.paidBefore) {
    const { minor, on: paidOn } = card.paidBefore;
    // Already in the balance, so only its doubt counts.
    if (paidOn <= on && paidOn >= addDays(on, -PAYMENT_DAYS)) loose.push(minor);
  }

  // The limit both figures come to: what the bank has left now and what he owes now.
  const limitMinor = bank.minor - after + cardBalanceMinor(card, spends, commitments);
  if (!card.limitMinor)
    return limitMinor > 0 && !ended ? { state: "offer", on, limitMinor } : { state: "old", on };
  const byMinor = limitMinor - card.limitMinor;
  if (byMinor === 0 || (!ended && addsUpTo(-byMinor, loose))) return { state: "same", on };
  // Nothing he could enter would settle it. The next message checks again.
  if (ended) return { state: "old", on };
  return { state: "differs", on, byMinor, limitMinor: limitMinor > 0 ? limitMinor : null };
}
