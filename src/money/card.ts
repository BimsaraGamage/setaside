import { type Currencies, isUsersCurrency, type Minor } from "./amount";
import { type CommitmentEntry, coveredMinor, stillToPayMinor } from "./commitment";
import type { SpendEntry } from "./spend";

/** One `card` row (spec 9), with what it owed at the end of the cycles before this one. */
export interface CardEntry {
  id: string;
  currency: string;
  /** "Stop using this card": not offered on the spend sheet. */
  archived: boolean;
  /** Card spends less card bill payments of ended cycles (worked out by the server). */
  earlierMinor: Minor;
}

/** A commitment as the card rules need it: its kind and card. */
export type CardBillEntry = CommitmentEntry & { kind?: string; cardId?: string | null };

/**
 * A card bill (spec 9): its money is held, not set aside. The card spends it pays
 * for already came out of free money, so neither the bill nor its payments touch
 * free money, the gap or the leftover.
 */
export function isCardBill(c: { kind?: string }): boolean {
  return c.kind === "card_bill";
}

/**
 * Card balance (spec 9): what is owed on one card. Its card spends add to it,
 * payments on its card bills take it down; ended cycles' part is `earlierMinor`.
 * Below zero the card is in credit (a spend deleted after its bill was paid).
 */
export function cardBalanceMinor(
  card: Pick<CardEntry, "id" | "earlierMinor">,
  spends: (SpendEntry & { cardId?: string | null })[],
  commitments: CardBillEntry[],
): Minor {
  let total = card.earlierMinor;
  for (const s of spends) if (s.cardId === card.id) total += s.amountMinor;
  for (const c of commitments) if (isCardBill(c) && c.cardId === card.id) total -= coveredMinor(c);
  return total;
}

/**
 * Money held for card balances in one currency (spec 6): not part of free money
 * or the leftover; a card in credit holds nothing.
 */
export function heldForCardsMinor(
  cards: CardEntry[],
  spends: (SpendEntry & { cardId?: string | null })[],
  commitments: CardBillEntry[],
  currency: string,
): Minor {
  let total = 0;
  for (const card of cards) {
    if (card.currency === currency) total += Math.max(0, cardBalanceMinor(card, spends, commitments));
  }
  return total;
}

/**
 * A new card bill's amount (spec 9): filled from the card balance, less what the
 * card's other open bills still owe (a carried one already holds that part).
 */
export function cardBillFillMinor(balanceMinor: Minor, otherOpenBills: CommitmentEntry[]): Minor {
  let rest = balanceMinor;
  for (const c of otherOpenBills) if (c.state === "open") rest -= stillToPayMinor(c);
  return Math.max(0, rest);
}

/** What a card with a limit has left (SAB-211). Only to look at: it is the bank's money, so no money rule reads it. */
export interface CardCredit {
  /** Left to use, zero when at or over the limit; a card in credit has its limit and the credit. */
  leftMinor: Minor;
  /** How far the card balance is past the limit. */
  overMinor: Minor;
  /** The part of the limit that is used, 0 to 1. */
  used: number;
}

/** Credit left (spec 9): the limit less the card balance; null without a limit (also a copy saved before limits). */
export function cardCredit(limitMinor: Minor | null | undefined, balanceMinor: Minor): CardCredit | null {
  if (!limitMinor) return null;
  const left = limitMinor - balanceMinor;
  return {
    leftMinor: Math.max(0, left),
    overMinor: Math.max(0, -left),
    used: Math.min(1, Math.max(0, balanceMinor / limitMinor)),
  };
}

/** A card limit: above zero, in whole minor units of the card's currency; null for none. */
export function isCardLimit(minor: unknown): minor is Minor | null {
  return minor === null || (typeof minor === "number" && Number.isSafeInteger(minor) && minor > 0);
}

/**
 * The card shown big on Today (SAB-210): the one in use with the newest card spend, by its day and then by when
 * it was entered (one still waiting on the phone is the newest). No card spends: the first one added. `lastSpend`
 * is the newest spend of ended cycles as "<day> <when entered, ms>".
 */
export function cardInHand<K extends { id: string; archived: boolean; lastSpend?: string | null }>(
  cards: K[],
  spends: { spentOn: string; cardId?: string | null; createdAt?: number }[],
): K | null {
  const last = (k: K) =>
    spends.reduce((max, s) => {
      const key = `${s.spentOn} ${s.createdAt ?? "unsent"}`;
      return s.cardId === k.id && key > max ? key : max;
    }, k.lastSpend ?? "");
  let best: K | null = null;
  for (const k of cards) if (!k.archived && (!best || last(k) > last(best))) best = k;
  return best;
}

export interface CardInput {
  name: string;
  currency: string;
  limitMinor?: Minor | null;
}

export type CardProblem = "name" | "currency" | "limit";

export const CARD_NAME_MAX = 40;

/** Checks a new or changed card (spec 9). The phone shows the problems; the server refuses them. */
export function checkCard(input: CardInput, ctx: Currencies): CardProblem[] {
  const out: CardProblem[] = [];
  const name = input.name.trim();
  if (!name || name.length > CARD_NAME_MAX) out.push("name");
  if (!isUsersCurrency(input.currency, ctx)) out.push("currency");
  if (!isCardLimit(input.limitMinor ?? null)) out.push("limit");
  return out;
}
