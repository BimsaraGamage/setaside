import { type Currencies, isUsersCurrency, type Minor } from "./amount";
import { type CardEntry, heldForCardsMinor } from "./card";
import { setAsideMinor } from "./commitment";
import { type CycleEntries, countedMinor, freeIn, otherCurrency } from "./cycle";
import { potView } from "./pot";
import { atRate, minorAtLeast } from "./rate";
import { type SavingsMove, savingsTotal } from "./savings";

/**
 * A place's kind (spec 6): money for spending (in hand, the everyday bank
 * account), or money kept aside (free money is shared out to it last).
 */
export const PLACE_KINDS = ["spending", "kept"] as const;
export type PlaceKind = (typeof PLACE_KINDS)[number];

/** One `place` row with its newest `place_check`, as the money rules need it. */
export interface PlaceEntry {
  id: string;
  currency: string;
  kind: PlaceKind;
  /** "Stop using this place": left out of the totals and of Can spend. */
  archived: boolean;
  /** The balance now (`placeBalanceMinor`); null while none was typed. */
  balanceMinor: Minor | null;
}

export interface PlaceInput {
  name: string;
  currency: string;
  kind: string;
}

export type PlaceProblem = "name" | "currency" | "kind";

export const PLACE_NAME_MAX = 40;
/** The most places one user keeps: a short list, read whole with Today. */
export const PLACES_MAX = 20;

/** Checks a new or changed place (spec 6). The phone shows the problems; the server refuses them. */
export function checkPlace(input: PlaceInput, ctx: Currencies): PlaceProblem[] {
  const out: PlaceProblem[] = [];
  const name = input.name.trim();
  if (!name || name.length > PLACE_NAME_MAX) out.push("name");
  // Either of the user's currencies (spec 8); fixed once made.
  if (!isUsersCurrency(input.currency, ctx)) out.push("currency");
  if (!(PLACE_KINDS as readonly string[]).includes(input.kind)) out.push("kind");
  return out;
}

/** A typed balance (Set balance): zero or more, whole minor units. */
export function isPlaceBalance(minor: unknown): minor is Minor {
  return typeof minor === "number" && Number.isSafeInteger(minor) && minor >= 0;
}

/** A place's Alert below level (SAB-102): above zero, in whole minor units; null for no alert. */
export function isAlertBelow(minor: unknown): minor is Minor | null {
  return minor === null || (typeof minor === "number" && Number.isSafeInteger(minor) && minor > 0);
}

/** A place as the check of an entry that moves it needs it. */
export type PlaceRef = Pick<PlaceEntry, "id" | "currency" | "archived">;

/**
 * Can an entry in `currency` move this place (spec 6)? The place is the user's,
 * holds that currency and is in use; a changed entry may keep the stopped place
 * it already has.
 */
export function placeUsable(
  placeId: string,
  currency: string,
  places: PlaceRef[] | undefined,
  keepPlaceId?: string | null,
): boolean {
  const place = places?.find((p) => p.id === placeId);
  return !!place && place.currency === currency && (!place.archived || place.id === keepPlaceId);
}

/** Move money (spec 6): from one place to another of the same currency (cash from an ATM). */
export interface PlaceMoveInput {
  fromPlaceId: string;
  toPlaceId: string;
  amountMinor: number;
}

export type PlaceMoveProblem = "amount" | "from" | "to";

/** Checks a Move money. Both places are in use and hold one currency; the amount is above zero. */
export function checkPlaceMove(input: PlaceMoveInput, places: PlaceRef[]): PlaceMoveProblem[] {
  const out: PlaceMoveProblem[] = [];
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) out.push("amount");
  const from = places.find((p) => p.id === input.fromPlaceId);
  if (!from || from.archived) out.push("from");
  const to = places.find((p) => p.id === input.toPlaceId);
  if (!to || to.archived || to.id === from?.id || (from && to.currency !== from.currency)) out.push("to");
  return out;
}

/** Money out of a place (a spend, a payment) that the server has not added up yet: made offline, not sent. */
export interface PlaceOut {
  placeId?: string | null;
  amountMinor: Minor;
}

/**
 * A place's balance now (spec 6): the balance last typed, moved by every entry
 * saved since it was typed (`movedMinor`, added up by Today's read: below zero
 * is money out), less the unsent entries out of it. Null while no balance was
 * typed: entries move nothing then. It can go below zero when entries take more
 * than the typed balance held.
 */
export function placeBalanceMinor(
  place: { id: string; balanceMinor: Minor | null; movedMinor?: Minor | null },
  unsent: PlaceOut[] = [],
): Minor | null {
  if (place.balanceMinor === null) return null;
  let balance = place.balanceMinor + (place.movedMinor ?? 0);
  for (const u of unsent) if (u.placeId === place.id) balance -= u.amountMinor;
  return balance;
}

/** What the app knows about the money held: the current cycle, savings of every cycle, the cards. */
export interface HeldEntries {
  entries: CycleEntries;
  savings: SavingsMove[];
  cards: CardEntry[];
}

/**
 * What the app counts as held in one currency (spec 6): free money + still set
 * aside for commitments + what is left in the pots in use + savings + money
 * held for card balances. It is what the places should add up to. Each currency
 * apart (spec 8): rupees short are counted as short; `placesView` then moves the
 * reserved dollars the dollar places miss over to rupees.
 */
export function appCountsMinor(held: HeldEntries, currency: string): Minor {
  return freeIn(held.entries, currency) + setAsideTotal(setAsideParts(held, currency));
}

/** What is set aside in one currency, part by part (spec 6, SAB-113): everything the app counts but free money. */
export interface SetAsideParts {
  /** Still to pay on this cycle's open commitments (bills, savings set-asides, paybacks). */
  billsMinor: Minor;
  /** What is left in the pots in use. */
  potsMinor: Minor;
  /** Money held for card balances. */
  cardsMinor: Minor;
  /** Savings. */
  savingsMinor: Minor;
}

export function setAsideParts({ entries, savings, cards }: HeldEntries, currency: string): SetAsideParts {
  let potsMinor = 0;
  for (const p of entries.pots ?? []) {
    if (p.currency === currency && !p.archived) potsMinor += potView(p, entries.spends).leftMinor;
  }
  return {
    billsMinor: setAsideMinor(entries.commitments ?? [], entries.expectedSalaryOn, currency),
    potsMinor,
    cardsMinor: heldForCardsMinor(cards, entries.spends, entries.commitments ?? [], currency),
    savingsMinor: savingsTotal(savings, currency),
  };
}

export function setAsideTotal(p: SetAsideParts): Minor {
  return p.billsMinor + p.potsMinor + p.cardsMinor + p.savingsMinor;
}

/**
 * The part of free money held in one currency (spec 6, 8): what can be spent
 * out of that currency's places. With one currency it is free money. With two,
 * each currency's own free money, less the dollars reserved for rupee set-asides
 * past the rupees held (bills first, at the reserve rate), as `freeMoney` counts.
 */
export function freeHeldMinor(entries: CycleEntries, currency: string): Minor {
  const cur = entries.spendingCurrency;
  const other = otherCurrency(entries);
  const own = freeIn(entries, cur);
  if (!other) return currency === cur ? own : 0;
  if (currency !== cur && currency !== other) return 0;
  const dollars = freeIn(entries, other);
  const r = reservedForRupees(entries);
  if (!r) return currency === other ? dollars : own;
  return currency === other ? dollars - r.dollarsMinor : own + r.rupeesMinor;
}

/** The free dollars reserved for rupees short, and the rupees they cover (spec 8). */
interface Reserved {
  rate: string;
  dollarsMinor: Minor;
  rupeesMinor: Minor;
}

/**
 * With two currencies and the rupees held below zero (spec 8): that much is
 * reserved from the free dollars at the reserve rate, rounded up to the cent,
 * as far as they go. Null when nothing is reserved.
 */
function reservedForRupees(entries: CycleEntries): Reserved | null {
  const cur = entries.spendingCurrency;
  const other = otherCurrency(entries);
  if (!other) return null;
  const own = freeIn(entries, cur);
  const dollars = freeIn(entries, other);
  const rate = entries.reserveRate ?? entries.countingRate;
  if (own >= 0 || dollars <= 0 || !rate || !entries.countingRate) return null;
  const reserved = minorAtLeast(-own, rate, other, cur);
  if (dollars >= reserved) return { rate, dollarsMinor: reserved, rupeesMinor: -own };
  // Not dollars enough: every dollar is reserved, the rest of the rupees are short.
  return { rate, dollarsMinor: dollars, rupeesMinor: atRate(dollars, rate, other, cur) };
}

/**
 * The difference with rupees short (spec 6, 8): the reserved dollars may still
 * be dollars, or already changed into rupees and not entered. Dollars missing
 * from the dollar places, up to the reserved dollars, count as changed into
 * rupees at the reserve rate: what the app counts moves from dollars to rupees.
 * Nothing moves while a dollar place has no balance.
 */
function moveReserved(totals: PlaceTotal[], entries: CycleEntries): void {
  const r = reservedForRupees(entries);
  const other = otherCurrency(entries);
  const rupees = totals.find((t) => t.currency === entries.spendingCurrency);
  const dollars = totals.find((t) => t.currency === other);
  if (!r || !other || !rupees || !dollars || dollars.differenceMinor === null) return;
  const changed = Math.min(r.dollarsMinor, Math.max(0, -dollars.differenceMinor));
  if (changed === 0) return;
  const into =
    changed === r.dollarsMinor ? r.rupeesMinor : atRate(changed, r.rate, other, entries.spendingCurrency);
  dollars.appMinor -= changed;
  dollars.differenceMinor += changed;
  rupees.appMinor += into;
  if (rupees.differenceMinor !== null) rupees.differenceMinor -= into;
}

/**
 * Money one currency's places hold past what the app counts (spec 5, SAB-129):
 * income that may not be entered yet. Zero while any place in use, of either
 * currency, has no balance, or while the other currency's places hold less than
 * counted: that money may be dollars changed into rupees and not entered.
 */
export function notCountedMinor(totals: PlaceTotal[], currency: string): Minor {
  if (totals.some((t) => t.differenceMinor === null || t.differenceMinor < 0)) return 0;
  return totals.find((t) => t.currency === currency)?.differenceMinor ?? 0;
}

/**
 * Savings the places do not hold (spec 5, 6, SAB-136), in one currency. What is
 * missing from the places comes off free money first (spends not entered); only
 * past that is it savings that are gone. An overspend the app knows of is not
 * missing. The other currency's spare money counts at the counting rate: it can
 * cover this one, or is this one changed and not entered. Zero while any place in
 * use, of either currency, has no balance, or the spare money has no rate.
 */
export function savingsNotInPlacesMinor(
  totals: PlaceTotal[],
  currency: string,
  entries: CycleEntries,
): Minor {
  const mine = totals.find((t) => t.currency === currency);
  if (!mine || mine.differenceMinor === null || mine.afterMinor === null) return 0;
  if (totals.some((t) => t.differenceMinor === null)) return 0;
  const cur = entries.spendingCurrency;
  const salary = otherCurrency(entries);
  const other = currency === cur ? salary : cur;
  let spareMinor = 0;
  let extraMinor = 0;
  if (salary && other) {
    const theirs = totals.find((t) => t.currency === other);
    // With no place in the other currency, its free money is taken as the app counts it.
    const spare = Math.max(0, theirs ? (theirs.afterMinor ?? 0) : freeIn(entries, other));
    const extra = Math.max(0, theirs?.differenceMinor ?? 0);
    const rate = entries.countingRate;
    if (!rate) {
      if (spare > 0 || extra > 0) return 0;
    } else if (other === salary) {
      spareMinor = atRate(spare, rate, salary, cur);
      extraMinor = atRate(extra, rate, salary, cur);
    } else {
      spareMinor = minorAtLeast(spare, rate, salary, cur);
      extraMinor = minorAtLeast(extra, rate, salary, cur);
    }
  }
  const missing = Math.min(-mine.afterMinor - spareMinor, -mine.differenceMinor - extraMinor);
  return Math.max(0, Math.min(mine.setAside.savingsMinor, missing));
}

/** What every screen says about one currency's places (spec 6, SAB-151). */
export interface PlacesSay {
  currency: string;
  /** A place in use, of either currency, has no balance yet: every amount is zero and `leftMinor` null. */
  unset: boolean;
  /** To find: what the app counts past what the places hold. The one amount that leads. */
  gapMinor: Minor;
  /** What the places hold past what the app counts: income not entered. */
  moreMinor: Minor;
  /** The part of the gap that is savings (`savingsNotInPlacesMinor`): never more than the gap. */
  savingsMinor: Minor;
  /** What the places hold past everything set aside and `keptMinor`, zero when short. */
  leftMinor: Minor | null;
  /** Dollars the places hold that are kept for rupees short (spec 8): not left over. Zero for the spending currency. */
  keptMinor: Minor;
  /** How much of what is set aside the places do not hold. */
  shortMinor: Minor;
  /** Short with no gap, and dollars kept for it cover it all (spec 8): how many. Null otherwise. */
  dollarsMinor: Minor | null;
  /**
   * Short with no gap, and the dollars kept for it cover only a part (spec 8, SAB-218): how many, the part they
   * cover, and the rest, which is really over (what Today says it is over by). Null otherwise.
   */
  partly: { dollarsMinor: Minor; coversMinor: Minor; overMinor: Minor } | null;
  /** Dollars missing while the rupee places hold more: likely changed and not entered. */
  likelyChanged: boolean;
}

/**
 * The one gap (spec 6, SAB-151): Today, Savings and Where my money is all say this, so their amounts agree.
 * It adds no rule: the difference leads, the savings missing are a part of it, and money short without a gap
 * is an overspend the app knows of (or rupees still to come from the dollars). `totals` from `placesView`.
 */
export function placesSay(totals: PlaceTotal[], entries: CycleEntries): PlacesSay[] {
  const unset = totals.some((t) => t.differenceMinor === null);
  const reserved = reservedForRupees(entries);
  return totals.map((t) => {
    const difference = unset ? 0 : (t.differenceMinor ?? 0);
    const after = unset ? null : t.afterMinor;
    const gapMinor = Math.max(0, -difference);
    const shortMinor = Math.max(0, -(after ?? 0));
    const others = totals.filter((o) => o !== t);
    const keptMinor =
      t.currency !== entries.spendingCurrency && others.some((o) => (o.afterMinor ?? 0) < 0)
        ? Math.min(Math.max(0, after ?? 0), reserved?.dollarsMinor ?? 0)
        : 0;
    const covered =
      t.currency === entries.spendingCurrency &&
      gapMinor === 0 &&
      shortMinor > 0 &&
      reserved !== null &&
      reserved.rupeesMinor >= shortMinor &&
      others.every((o) => (o.afterMinor ?? 0) >= reserved.dollarsMinor);
    return {
      currency: t.currency,
      unset,
      gapMinor,
      moreMinor: Math.max(0, difference),
      savingsMinor: savingsNotInPlacesMinor(totals, t.currency, entries),
      leftMinor: after === null ? null : Math.max(0, after - keptMinor),
      keptMinor,
      shortMinor,
      dollarsMinor: covered ? reserved.dollarsMinor : null,
      partly:
        t.currency === entries.spendingCurrency && gapMinor === 0 && shortMinor > 0 && !covered
          ? partlyCovered(shortMinor, others, entries)
          : null,
      likelyChanged:
        t.currency !== entries.spendingCurrency &&
        gapMinor > 0 &&
        others.some((o) => (o.differenceMinor ?? 0) > 0),
    };
  });
}

/** What the kept dollars the places still hold cover of the rupees short, when that is only a part of them. */
function partlyCovered(shortMinor: Minor, others: PlaceTotal[], entries: CycleEntries): PlacesSay["partly"] {
  const r = reservedForRupees(entries);
  const other = otherCurrency(entries);
  if (!r || !other) return null;
  // Dollars already changed are rupees in the places by now: only those still held cover anything.
  const dollarsMinor = Math.min(r.dollarsMinor, ...others.map((o) => Math.max(0, o.afterMinor ?? 0)));
  const coversMinor = atRate(dollarsMinor, r.rate, other, entries.spendingCurrency);
  const overMinor = shortMinor - coversMinor;
  return coversMinor > 0 && overMinor > 0 ? { dollarsMinor, coversMinor, overMinor } : null;
}

/** A place with its last typed balance, as `gapFrom` needs it. */
export interface PlaceSet {
  currency: string;
  archived: boolean;
  /** When it was typed; null while none was. */
  checkedAt: number | null;
  /** That balance less what the app had then: below zero, typed lower. Null or missing: nothing to hold it against. */
  setByMinor?: Minor | null;
}

/** Where a gap came from. */
export interface GapFrom<P> {
  /** The typed balances that made it, the newest first; none when they say nothing. */
  sets: { place: P; byMinor: Minor }[];
  /** The part of the gap they do not explain. */
  restMinor: Minor;
}

/**
 * The typed balances that explain the gap of one currency (spec 6, SAB-218). Each place's last typed balance,
 * newest first, moved the gap by how far it was from what the app had: lower makes it, higher closes it. As
 * few of them as explain the whole gap are named; when they never do, the ones that explain the most. A
 * place's first balance has nothing to be held against, and no gap was said before it: nothing older counts.
 */
export function gapFrom<P extends PlaceSet>(places: P[], currency: string, gapMinor: Minor): GapFrom<P> {
  const newest = places
    .filter((p) => !p.archived && p.currency === currency && p.checkedAt !== null)
    .sort((a, b) => (b.checkedAt ?? 0) - (a.checkedAt ?? 0));
  const seen: GapFrom<P>["sets"] = [];
  let best: GapFrom<P> = { sets: [], restMinor: gapMinor };
  let left = gapMinor;
  for (const place of newest) {
    if (left <= 0 || place.setByMinor == null) break;
    if (place.setByMinor === 0) continue;
    seen.push({ place, byMinor: place.setByMinor });
    left += place.setByMinor;
    if (left < best.restMinor) best = { sets: [...seen], restMinor: Math.max(0, left) };
  }
  return best;
}

/** One place in use, as Where my money is shows it (spec 6). */
export interface PlaceLine<P> {
  place: P;
  /** The balance now; null: none typed yet. */
  balanceMinor: Minor | null;
  /** A salary-currency place's balance in the spending currency, at the counting rate, rounded down; null otherwise. */
  countedMinor: Minor | null;
  /** Can spend: the part of its balance that is free money, in its own currency. */
  canSpendMinor: Minor;
  /** Can spend of a salary-currency place in the spending currency; null otherwise. */
  canSpendCountedMinor: Minor | null;
}

/** One currency's places against what the app counts (spec 6). */
export interface PlaceTotal {
  currency: string;
  /** The balances of the places in use. */
  totalMinor: Minor;
  /** What the app counts as held in this currency (`appCountsMinor`). */
  appMinor: Minor;
  /**
   * Places less what the app counts: below zero, spends not entered; above,
   * income not entered. Null while a place in use has no balance yet.
   */
  differenceMinor: Minor | null;
  /** What is set aside in this currency, part by part (SAB-113). */
  setAside: SetAsideParts;
  /**
   * The places less everything set aside (SAB-113): what would be left if it
   * were all paid now; below zero, short. Null while a place in use has no balance yet.
   */
  afterMinor: Minor | null;
}

/**
 * Salary day step 3 (spec 6): what "actually have in hand" starts on, from the
 * places. The leftover moved by the difference between the places and what the
 * app counts (less in the places: spends never entered; more: money never
 * entered). Below zero it is really an overspend, by that much, whichever the app
 * counted (SAB-167, SAB-169). Null (the leftover stands) when they match, or when
 * the currency has no place or a place with no balance yet.
 */
export function inHandFromPlaces(leftoverMinor: Minor, total: PlaceTotal | undefined): Minor | null {
  if (!total || total.differenceMinor === null || total.differenceMinor === 0) return null;
  return leftoverMinor + total.differenceMinor;
}

/**
 * Salary day step 3, an overspend ignored (SAB-167): how much more the new cycle
 * will count than the places hold (below zero: less). Ignoring brings nothing
 * in, though the money is gone from the places. Null when they can't tell.
 */
export function ignoredGapMinor(leftoverMinor: Minor, total: PlaceTotal | undefined): Minor | null {
  if (!total || total.differenceMinor === null) return null;
  // Not `-(…)`: that would make a zero gap -0.
  return 0 - (leftoverMinor + total.differenceMinor);
}

export interface PlacesView<P> {
  /** The places in use, in list order. */
  lines: PlaceLine<P>[];
  /** Places no longer in use: listed, counted nowhere. */
  notInUse: P[];
  /** Per currency that has a place in use, the spending currency first. */
  totals: PlaceTotal[];
  /** Every place in use in the spending currency: the other currency's at the counting rate, rounded down. */
  totalCountedMinor: Minor;
}

/**
 * Where my money is (spec 6): each place with its balance and Can spend, the
 * totals, and the difference against what the app counts. Can spend shares each
 * currency's free money out to its places: For spending places first, in list
 * order, each up to its balance, then the Kept aside places; nothing while free
 * money is at zero or below. `places` come in list order.
 */
export function placesView<P extends PlaceEntry>(places: P[], held: HeldEntries): PlacesView<P> {
  const { entries } = held;
  const cur = entries.spendingCurrency;
  const other = otherCurrency(entries);
  const inUse = places.filter((p) => !p.archived);
  const counted = (p: P, minor: Minor) =>
    other && p.currency === other && entries.countingRate
      ? atRate(minor, entries.countingRate, other, cur)
      : null;

  const can = new Map<string, Minor>();
  const totals: PlaceTotal[] = [];
  for (const currency of other ? [cur, other] : [cur]) {
    const mine = inUse.filter((p) => p.currency === currency);
    if (mine.length === 0) continue;
    let left = Math.max(0, freeHeldMinor(entries, currency));
    for (const kind of PLACE_KINDS) {
      for (const p of mine) {
        if (p.kind !== kind) continue;
        // A balance below zero (entries took more than was typed) has nothing to spend.
        const share = Math.min(Math.max(0, p.balanceMinor ?? 0), left);
        can.set(p.id, share);
        left -= share;
      }
    }
    const totalMinor = mine.reduce((sum, p) => sum + (p.balanceMinor ?? 0), 0);
    const appMinor = appCountsMinor(held, currency);
    const setAside = setAsideParts(held, currency);
    const all = mine.every((p) => p.balanceMinor !== null);
    totals.push({
      currency,
      totalMinor,
      appMinor,
      differenceMinor: all ? totalMinor - appMinor : null,
      setAside,
      afterMinor: all ? totalMinor - setAsideTotal(setAside) : null,
    });
  }
  moveReserved(totals, entries);

  const totalOf = (currency: string) => totals.find((t) => t.currency === currency)?.totalMinor ?? 0;
  return {
    lines: inUse.map((p) => {
      const canSpendMinor = can.get(p.id) ?? 0;
      return {
        place: p,
        balanceMinor: p.balanceMinor,
        countedMinor: p.balanceMinor === null ? null : counted(p, p.balanceMinor),
        canSpendMinor,
        canSpendCountedMinor: counted(p, canSpendMinor),
      };
    }),
    notInUse: places.filter((p) => p.archived),
    totals,
    totalCountedMinor: totalOf(cur) + (other ? countedMinor(entries, totalOf(other)) : 0),
  };
}
