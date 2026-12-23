import { type Minor, unitMinor } from "./amount";
import { type CommitmentEntry, setAsideMinor, stillToPayMinor } from "./commitment";
import { otherCurrency } from "./cycle";
import {
  appCountsMinor,
  type HeldEntries,
  notCountedMinor,
  type PlaceTotal,
  setAsideParts,
  setAsideTotal,
} from "./place";
import { atRate, minorAtLeast } from "./rate";

/**
 * One step of the working: `held` is the money there is; the rest is what it is
 * needed for (below zero). `otherShort`: the other currency's set-asides past its
 * own money; `otherCovers` (above zero): dollars that cover the rupees short.
 */
export type PutPart = "held" | "savings" | "cards" | "pots" | "bills" | "otherShort" | "otherCovers";

export interface PutToward {
  /** Still to move or pay on it. */
  stillMinor: Minor;
  /**
   * What can go toward it now with everything else still covered. Zero when that is
   * less than one whole unit and would not finish it: too small to be worth a move (SAB-141).
   */
  nowMinor: Minor;
  /** What stays for later. */
  staysMinor: Minor;
  /** How it was worked out, in its currency; they add up to what is spare for it. Empty steps left out. */
  steps: { part: PutPart; minor: Minor }[];
  /** `held` is what the places hold; else what the app counts. */
  fromPlaces: boolean;
  /**
   * Money the places hold past what the app counts that would let more of it go
   * now, once the user counts it (`notCountedMinor`): only what is needed.
   */
  countMinor: Minor;
  /** Rupees are short and there is no rate to tell how many dollars they need. */
  noRate: boolean;
}

/**
 * What can go toward a set-aside now (spec 5, SAB-129): the money held in its
 * currency, less everything else set aside in it, less the dollars the rupee
 * set-asides need past the rupees held (spec 8, at the reserve rate), at most
 * what is still to move. The money held is what the app counts, or what the
 * places hold when that is less and every place has a balance (`totals` of
 * `placesView`).
 */
export function putToward(held: HeldEntries, c: CommitmentEntry, totals: PlaceTotal[]): PutToward {
  const { entries } = held;
  const cur = c.currency;
  const spending = entries.spendingCurrency;
  const two = otherCurrency(entries);
  const rate = entries.reserveRate ?? entries.countingRate;
  /** What a currency's places hold; null while one has no balance, or with no place. */
  const inPlaces = (currency: string): Minor | null => {
    const t = totals.find((x) => x.currency === currency);
    return t && t.differenceMinor !== null ? t.totalMinor : null;
  };
  const counted = new Map<string, Minor>([[cur, appCountsMinor(held, cur)]]);
  if (two) {
    for (const x of [spending, two]) counted.set(x, appCountsMinor(held, x));
    // Dollars missing from their places may be the rupees the bills need, changed but not entered
    // (spec 6): they count as rupees, as far as the rupee places really hold them.
    const short = setAsideTotal(setAsideParts(held, spending)) - (counted.get(spending) ?? 0);
    const missing = (counted.get(two) ?? 0) - (inPlaces(two) ?? Number.POSITIVE_INFINITY);
    if (short > 0 && missing > 0 && rate && inPlaces(spending) !== null) {
      const need = minorAtLeast(short, rate, two, spending);
      const changed = Math.min(need, missing);
      counted.set(two, (counted.get(two) ?? 0) - changed);
      const rupees = changed === need ? short : atRate(changed, rate, two, spending);
      counted.set(spending, (counted.get(spending) ?? 0) + rupees);
    }
  }
  /** The money there is in one currency: never more than the app counts, nor than the places hold. */
  const heldIn = (currency: string): Minor =>
    Math.min(counted.get(currency) ?? 0, inPlaces(currency) ?? Number.POSITIVE_INFINITY);
  const spareIn = (currency: string) => heldIn(currency) - setAsideTotal(setAsideParts(held, currency));

  const parts = setAsideParts(held, cur);
  const own = setAsideMinor([c], entries.expectedSalaryOn, cur);
  const steps: PutToward["steps"] = [
    { part: "held", minor: heldIn(cur) },
    { part: "savings", minor: -parts.savingsMinor },
    { part: "cards", minor: -parts.cardsMinor },
    { part: "pots", minor: -parts.potsMinor },
    { part: "bills", minor: -(parts.billsMinor - own) },
  ];
  let noRate = false;
  if (two) {
    const rupeesShort = Math.max(0, -spareIn(spending));
    if (rupeesShort > 0 && !rate) noRate = cur === two;
    else if (rupeesShort > 0 && rate && cur === two) {
      steps.push({ part: "otherShort", minor: -minorAtLeast(rupeesShort, rate, two, spending) });
    } else if (rupeesShort > 0 && rate) {
      const covers = atRate(Math.max(0, spareIn(two)), rate, two, spending);
      steps.push({ part: "otherCovers", minor: Math.min(rupeesShort, covers) });
    }
  }
  const spare = steps.reduce((sum, s) => sum + s.minor, 0);
  const stillMinor = stillToPayMinor(c);
  const canMinor = noRate ? 0 : Math.min(stillMinor, Math.max(0, spare));
  const nowMinor = canMinor < unitMinor(cur) && canMinor < stillMinor ? 0 : canMinor;
  const placesHold = inPlaces(cur);
  const past = placesHold === null ? null : placesHold - (counted.get(cur) ?? 0);
  return {
    stillMinor,
    nowMinor,
    staysMinor: stillMinor - nowMinor,
    steps: steps.filter((s) => s.part === "held" || s.minor !== 0),
    fromPlaces: past !== null && past <= 0,
    countMinor: noRate ? 0 : Math.max(0, Math.min(notCountedMinor(totals, cur), stillMinor - spare)),
    noRate,
  };
}
