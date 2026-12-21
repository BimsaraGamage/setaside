/**
 * Tell it in plain words (SAB-120/121): "paid 1,250 for groceries by card" → an entry
 * to confirm. Plain rules, no AI: the amount, its currency, the day, and the user's own
 * names (pots, places, cards, people, open bills) pick the fields; verb words pick the kind.
 * What the rules can't read goes to the AI fallback (Worker route); every entry, from
 * either, is checked against the user's own ids by `checkTold` before it is shown.
 * Nothing here saves: the confirm card saves through the usual routes and checks.
 */
import { isCurrency, minorDigits } from "./amount";
import { addDays, type Day } from "./days";

/** One of the user's names: a pot, place, card or a person with money lent out. */
export interface TellName {
  id: string;
  name: string;
  currency: string;
}

/** What the rules (and the fallback's check) know of the user. */
export interface TellNames {
  today: Day;
  cycleStartedOn: Day;
  spendingCurrency: string;
  salaryCurrency?: string;
  /** In use only. */
  pots: TellName[];
  places: TellName[];
  cards: TellName[];
  /** Money lent and not settled yet: who can pay it back. */
  people: TellName[];
  /** Open commitments of this cycle; a card bill names its card. */
  bills: (TellName & { cardId: string | null })[];
}

/** The kinds a sentence may make (SAB-120 v1). */
export const TOLD_KINDS = [
  "spend",
  "payment",
  "income",
  "lent",
  "borrowed",
  "gotBack",
  "pot",
  "savings",
] as const;

interface Base {
  /** Minor units; null when not said (a spend to finish, or a payment to fill in). */
  amountMinor: number | null;
  currency: string;
  on: Day;
  /** The place it came from or went into; null for not said (the app's usual one is used). */
  placeId: string | null;
  /** Fields the reader guessed: shown with a "?" to check. */
  unsure: string[];
}

export type Told =
  | (Base & {
      kind: "spend";
      potId: string | null;
      cardId: string | null;
      note: string | null;
      oneOff: boolean;
      /** The time of day, "HH:MM", when a bank message says it (SAB-123); else the save time. */
      at?: string | null;
    })
  | (Base & { kind: "payment"; commitmentId: string })
  | (Base & { kind: "income"; note: string | null })
  | (Base & { kind: "lent" | "borrowed"; personName: string })
  | (Base & { kind: "gotBack"; personId: string })
  /** Move money (SAB-123, from a pasted ATM message): out of `placeId` into `toPlaceId`, same currency. */
  | (Base & { kind: "move"; toPlaceId: string | null })
  /**
   * A pot this cycle (SAB-127): "set aside 8000 for fuel" sets its amount, "add 2000 to fuel" adds to it.
   * `potId` null: a new pot named `potName`.
   */
  | (Base & { kind: "pot"; potId: string | null; potName: string; mode: "set" | "add" })
  /** Put in or take out of savings (SAB-127); `placeId` is where the money went into or came from. */
  | (Base & { kind: "savings"; direction: "put_in" | "take_out" });

/** Things a sentence can't do yet (SAB-120): each has its own guided page. */
export type TellCant = "salary" | "savings" | "dollars" | "edit";

export type TellReading =
  | { entries: Told[] }
  /** For the fallback; `amount` (as typed) is kept for the form when that fails too. */
  | { unread: true; amount: string | null }
  | { cant: TellCant };

// ── Amounts (shared with the bank message parser, SAB-118) ─────────────────────

/** An amount as said: its digits, a power of ten from "k" / "lakh" / "mn", and the currency named. */
export interface SaidAmount {
  /** "1250.50", "1.2": commas gone, as typed otherwise. */
  digits: string;
  /** 3 for "k"/"thousand", 5 for "lakh", 6 for "mn"/"million"; else 0. */
  power: number;
  /** An ISO code, "dollar" or "rupee" when the text names one; else null. */
  said: string | null;
  /** Where it sits in the text. */
  start: number;
  end: number;
}

const SYMBOL = String.raw`(?:(?:us)?\$|rs\.?|රු\.?|[a-z]{3}(?=\s?\d))`;
const NUMBER = String.raw`(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?`;
const SCALE = String.raw`(?:\s?(k|thousand|lakhs?|mn|million)\b)?`;
const AFTER = String.raw`(?:\s?(dollars?|bucks|rupees?|rs|lkr|usd|[a-z]{3})\b)?`;
const AMOUNT = new RegExp(
  String.raw`(?<![\w.:,])(?:(${SYMBOL})\s?)?${NUMBER}${SCALE}${AFTER}(?![\w:]|\.\d)`,
  "giu",
);
const POWERS: Record<string, number> = { k: 3, thousand: 3, lakh: 5, lakhs: 5, mn: 6, million: 6 };
/** Words a number before them makes it not money: "3 days ago", "the 3rd". */
const NOT_MONEY = /^\s*(?:days?|weeks?|hours?|mins?|minutes?|am|pm|st|nd|rd|th)\b/i;
/** "$", "Rs", "dollars", "LKR", "usd" → what it names; any other word → null. A code counts in capitals, or lkr/usd. */
function saidCurrency(word: string | undefined): string | null {
  if (!word) return null;
  const w = word.toLowerCase().replace(/\.$/, "");
  if (w === "$" || w === "us$" || w.startsWith("dollar") || w === "bucks") return "dollar";
  if (w === "rs" || w === "රු" || w.startsWith("rupee")) return "rupee";
  if (w === "lkr" || w === "usd") return w.toUpperCase();
  if (/^[A-Z]{3}$/.test(word) && isCurrency(word)) return word;
  return null;
}

/** Every amount in the text, in order. Times ("14:05"), ordinals and "3 days ago" are left out. */
export function readAmounts(text: string): SaidAmount[] {
  const out: SaidAmount[] = [];
  for (const m of text.matchAll(AMOUNT)) {
    const [all, before, whole = "", frac, scale, after] = m;
    const start = m.index ?? 0;
    const end = start + all.length;
    if (NOT_MONEY.test(text.slice(end - (after?.length ?? 0)))) continue;
    if (!after && NOT_MONEY.test(text.slice(end))) continue;
    const beforeSaid = saidCurrency(before);
    const afterSaid = saidCurrency(after);
    // A word around the number that names no currency ("for 20", "20 for") stays in the text.
    out.push({
      digits: whole.replace(/,/g, "") + (frac !== undefined ? `.${frac}` : ""),
      power: scale ? (POWERS[scale.toLowerCase()] ?? 0) : 0,
      said: beforeSaid ?? afterSaid,
      start: before && !beforeSaid ? start + all.indexOf(whole, before.length) : start,
      end: after && !afterSaid ? end - after.length : end,
    });
  }
  return out;
}

/** The amount in minor units of `currency`; null for zero, too many decimals or too big. */
export function toldMinor(a: Pick<SaidAmount, "digits" | "power">, currency: string): number | null {
  const [whole = "", frac = ""] = a.digits.split(".");
  const shift = a.power + minorDigits(currency) - frac.length;
  let text = whole + frac;
  if (shift < 0) {
    if (/[^0]/.test(text.slice(text.length + shift))) return null;
    text = text.slice(0, text.length + shift);
  } else text += "0".repeat(shift);
  const minor = Number(text || "0");
  return minor > 0 && Number.isSafeInteger(minor) && minor < 1e15 ? minor : null;
}

// ── Words ─────────────────────────────────────────────────────────────────

const norm = (s: string) =>
  ` ${s
    .toLowerCase()
    .replace(/[’']s\b/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()} `;

/** The forms a name may be said in: "Groceries" also as "grocery", "Fuel" as "fuels". */
function forms(name: string): string[] {
  const n = norm(name).trim();
  if (!n) return [];
  const out = new Set([n]);
  if (n.endsWith("ies")) out.add(`${n.slice(0, -3)}y`);
  else if (n.endsWith("es")) out.add(n.slice(0, -2));
  if (n.endsWith("s") && n.length > 3) out.add(n.slice(0, -1));
  else out.add(`${n}s`);
  return [...out];
}

/** The longest of `list` the (normalized) text names, with the form found; ties go to the first. */
function named<T extends { name: string }>(text: string, list: T[]): { item: T; form: string } | null {
  let best: { item: T; form: string } | null = null;
  for (const item of list)
    for (const form of forms(item.name))
      if (text.includes(` ${form} `) && (!best || form.length > best.form.length)) best = { item, form };
  return best;
}

const has = (text: string, re: RegExp) => re.test(text);
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** The day the text names (today, yesterday, a weekday, "N days ago"); null for none. */
function saidDay(text: string, today: Day): Day | null {
  if (has(text, / day before yesterday /)) return addDays(today, -2);
  if (has(text, / yesterday /)) return addDays(today, -1);
  if (has(text, / today | this morning | tonight /)) return today;
  const ago = / (\d{1,3}) days? ago /.exec(text);
  if (ago) return addDays(today, -Number(ago[1]));
  const todayDow = new Date(`${today}T00:00:00Z`).getUTCDay();
  for (const [i, w] of WEEKDAYS.entries())
    if (text.includes(` ${w} `) || text.includes(` ${w.slice(0, 3)} `))
      return addDays(today, -((todayDow - i + 7) % 7 || 7));
  return null;
}

/** Words left out of a note: verbs, little words, days, money words. */
const FILLER = new Set(
  `paid pay paying spent spend spending bought buy buying got get received receive earned earn
  for by on at in into to from with the a an my of via using some and was were is it this that
  card credit debit cash bill today yesterday tonight morning day days ago before last
  one off oneoff rs lkr usd dollar dollars rupee rupees bucks k thousand lakh lakhs mn million
  sunday monday tuesday wednesday thursday friday saturday sun mon tue wed thu fri sat`.split(/\s+/),
);

const RE = {
  salary: / salary | pay ?check | payday /,
  savings: / (put|moved?|saved?|added?) .*(in|to|into) savings | (from|out of) savings | savings /,
  dollars: / (changed?|converted?|exchanged?|swapped?) /,
  edit: / (delete|remove|undo|edit|cancel|change|fix) /,
  borrowed: / borrow(ed)? /,
  lent: / (lent|lend|loaned|loan to|gave) /,
  gotBack: / (paid me|pay me|gave me|returned|got [^ ]+ ?(back)?(?= from | back )| back from | paid back )/,
  income: / (received|earned|income|bonus|refund|sold) /,
  got: / got /,
  pay: / (paid|pay|settled) /,
  spendVerb: / (spent|bought|buy) /,
  card: / (card|credit) /,
  oneOff: / one ?off /,
  /** A pot named with one of these sets or adds to its amount (SAB-127). */
  potWord:
    / (set ?aside|setaside|put aside|keep aside|keep|reserve|reserved|allocate|allocated|budget|budgeted|pot|this month|this cycle|for the month|should be|top ?up|topped up|add|added|more|extra|increase|increased|raise|change|changed|set|make|update|updated) /,
  /** A pot not made yet only with these. */
  newPot: / (set ?aside|setaside|put aside|keep aside|reserve|allocate|budget|new pot|pot) /,
  potAdd: / (add|added|top ?up|topped up|more|extra|increase|increased|raise|another) /,
  move: / (moved?|transfer|transferred|withdrew|withdraw) /,
  savingsOut: / (out of|from) savings | (took|take|taken|withdrew|withdraw) /,
};

// ── Reading ──────────────────────────────────────────────────────────────

/** Reads what the user told: one entry a line, or unread (for the fallback), or a thing it can't do. */
export function readTold(text: string, names: TellNames): TellReading {
  const lines = text
    .split(/[\n;]+/)
    .map((l) => l.trim())
    .filter(Boolean);
  const first = readAmounts(text)[0]?.digits ?? null;
  if (!lines.length) return { unread: true, amount: first };
  const entries: Told[] = [];
  for (const line of lines) {
    const r = readLine(line, names);
    if ("cant" in r) return r;
    if (!("entry" in r)) return { unread: true, amount: first };
    entries.push(r.entry);
  }
  return { entries };
}

function userCurrency(said: string | null, names: TellNames): string | null | undefined {
  const mine = [names.spendingCurrency, ...(names.salaryCurrency ? [names.salaryCurrency] : [])];
  if (said === null) return null;
  if (said === "dollar") return mine.find((c) => /\$/.test(symbol(c)));
  if (said === "rupee") return mine.find((c) => /rs|₨|රු|₹/i.test(symbol(c)) || c === "LKR" || c === "INR");
  return mine.includes(said) ? said : undefined;
}

const symbol = (c: string) =>
  new Intl.NumberFormat("en", { style: "currency", currency: c, currencyDisplay: "narrowSymbol" })
    .formatToParts(0)
    .find((p) => p.type === "currency")?.value ?? c;

function readLine(line: string, names: TellNames): { entry: Told } | { cant: TellCant } | { unread: true } {
  const amounts = readAmounts(line);
  if (amounts.length > 1) return { unread: true };
  const amount = amounts[0] ?? null;
  // Words without the amount, so "3 days ago" and names are read from the rest.
  const rest = amount ? line.slice(0, amount.start) + " " + line.slice(amount.end) : line;
  const t = norm(rest);
  const said = userCurrency(amount?.said ?? null, names);
  if (said === undefined) return { unread: true };

  if (has(t, RE.salary)) return { cant: "salary" };
  if (has(t, RE.dollars) && (amount?.said === "dollar" || / dollars? | usd /.test(t)))
    return { cant: "dollars" };

  const unsure: string[] = [];
  let on = saidDay(t, names.today) ?? names.today;
  if (on < names.cycleStartedOn || on > names.today) {
    on = names.today;
    unsure.push("on");
  }
  const place = named(t, names.places);
  const minorIn = (cur: string) => (amount ? toldMinor(amount, cur) : null);
  const base = (cur: string) => ({ currency: cur, on, placeId: place?.item.id ?? null, unsure });
  const spendOrPay = has(t, RE.spendVerb) || has(t, RE.pay);

  // Savings: put in or take out (SAB-127).
  if (has(t, RE.savings)) {
    const cur = said ?? place?.item.currency ?? names.spendingCurrency;
    const amountMinor = minorIn(cur);
    if (amountMinor === null || (place && place.item.currency !== cur)) return { unread: true };
    const direction = has(t, RE.savingsOut) ? "take_out" : "put_in";
    return { entry: { kind: "savings", direction, amountMinor, ...base(cur) } };
  }

  // A pot this cycle: set its amount or add to it; a new one when it has no pot yet (SAB-127).
  const potNamed = named(t, names.pots);
  if (amount && !spendOrPay && has(t, potNamed ? RE.potWord : RE.newPot)) {
    const potName = potNamed?.item.name ?? potNameIn(t);
    if (potName) {
      const cur = potNamed?.item.currency ?? said ?? names.spendingCurrency;
      const amountMinor = minorIn(cur);
      if ((said && said !== cur) || amountMinor === null) return { unread: true };
      const mode = potNamed && has(t, RE.potAdd) ? "add" : "set";
      return {
        entry: {
          kind: "pot",
          potId: potNamed?.item.id ?? null,
          potName,
          mode,
          amountMinor,
          ...base(cur),
          placeId: null,
        },
      };
    }
    // "Set aside" with no pot to name: not a spend either.
    if (has(t, RE.newPot)) return { unread: true };
  }

  // Move money between two of the user's places (SAB-127).
  if (amount && has(t, RE.move)) {
    const two = placesIn(t, names.places);
    if (two.length >= 2) {
      const from = two.find((p) => t.includes(` from ${p.form} `)) ?? two[0]!;
      const to = two.find((p) => p.item.id !== from.item.id)!;
      const cur = from.item.currency;
      const amountMinor = minorIn(cur);
      if ((said && said !== cur) || to.item.currency !== cur || amountMinor === null) return { unread: true };
      return {
        entry: { kind: "move", amountMinor, ...base(cur), placeId: from.item.id, toPlaceId: to.item.id },
      };
    }
  }

  if (has(t, RE.edit)) return { cant: "edit" };

  // People: borrowed, lent, got back.
  const person = named(t, names.people);
  if (has(t, RE.gotBack) && !has(t, RE.borrowed)) {
    if (!person || !amount) return { unread: true };
    const cur = person.item.currency;
    if (said && said !== cur) return { unread: true };
    const amountMinor = minorIn(cur);
    if (amountMinor === null) return { unread: true };
    return { entry: { kind: "gotBack", personId: person.item.id, amountMinor, ...base(cur) } };
  }
  const borrowed = has(t, RE.borrowed);
  if (borrowed || has(t, RE.lent)) {
    const personName = person?.item.name ?? nameAfter(rest, borrowed ? /\bfrom\s+/i : /\b(?:to|gave)\s+/i);
    const cur = said ?? names.spendingCurrency;
    const amountMinor = minorIn(cur);
    if (!personName || amountMinor === null) return { unread: true };
    return { entry: { kind: borrowed ? "borrowed" : "lent", personName, amountMinor, ...base(cur) } };
  }

  // A bill payment: a bill named, or a card whose bill is open, and no spend-only verb.
  const card = named(t, names.cards);
  const bill = named(t, names.bills) ?? (card && has(t, RE.pay) ? billOf(card.item.id, names) : null);
  const pot = named(t, names.pots);
  if (bill && !has(t, RE.spendVerb) && !(pot && !has(t, RE.pay))) {
    const cur = bill.item.currency;
    if (said && said !== cur) return { unread: true };
    return {
      entry: { kind: "payment", commitmentId: bill.item.id, amountMinor: minorIn(cur), ...base(cur) },
    };
  }

  // Extra income. "got" alone may be a thing bought ("got coffee 500"): sure only with a place.
  const gotIn = has(t, RE.got) && !has(t, RE.income);
  if ((has(t, RE.income) || gotIn) && !has(t, RE.spendVerb) && !has(t, RE.pay)) {
    if (gotIn && !place) unsure.push("kind");
    const cur = said ?? place?.item.currency ?? names.spendingCurrency;
    const amountMinor = minorIn(cur);
    if (amountMinor === null) return { unread: true };
    return { entry: { kind: "income", amountMinor, ...base(cur), note: noteOf(t, [place?.form]) } };
  }

  // A spend: the pot sets the currency; a card only in that currency.
  let potId = pot?.item.id ?? null;
  let cur = pot?.item.currency ?? said ?? names.spendingCurrency;
  if (said && said !== cur) {
    potId = null;
    cur = said;
    unsure.push("potId");
  }
  let cardId: string | null = null;
  if (card && card.item.currency === cur) cardId = card.item.id;
  else if (has(t, RE.card)) {
    const mine = names.cards.filter((k) => k.currency === cur);
    cardId = mine[0]?.id ?? null;
    if (mine.length !== 1) unsure.push("cardId");
  }
  const amountMinor = minorIn(cur);
  if (amount && amountMinor === null) return { unread: true };
  return {
    entry: {
      kind: "spend",
      amountMinor,
      ...base(cur),
      placeId: cardId ? null : (place?.item.id ?? null),
      potId,
      cardId,
      note: noteOf(t, [pot?.form, place?.form, card?.form]),
      oneOff: has(t, RE.oneOff),
    },
  };
}

/** A new pot's name: the words after "for" or "pot", up to a little word ("for gym this month" → "Gym"). */
function potNameIn(t: string): string | null {
  const m = / (?:for|pot) ((?:[\p{L}][\p{L}'-]* ?){1,3})/u.exec(t);
  const words: string[] = [];
  for (const w of (m?.[1] ?? "").trim().split(" ")) {
    if (!w || FILLER.has(w) || RE.potWord.test(` ${w} `) || /^(me|him|her|them|next)$/.test(w)) break;
    words.push(w);
  }
  if (!words.length) return null;
  const nm = words.join(" ").slice(0, 40);
  return nm.charAt(0).toUpperCase() + nm.slice(1);
}

/** Every place the text names, in the order said, each with the form found. */
function placesIn(text: string, list: TellName[]) {
  const out: { item: TellName; form: string; at: number }[] = [];
  for (const item of list) {
    let best: { form: string; at: number } | null = null;
    for (const form of forms(item.name)) {
      const at = text.indexOf(` ${form} `);
      if (at >= 0 && (!best || form.length > best.form.length)) best = { form, at };
    }
    if (best) out.push({ item, ...best });
  }
  return out.sort((a, b) => a.at - b.at);
}

function billOf(cardId: string, names: TellNames) {
  const item = names.bills.find((b) => b.cardId === cardId);
  return item ? { item, form: "" } : null;
}

/** "lent 2000 to Nimal" → "Nimal"; up to two words, the second only when capitalised. */
function nameAfter(text: string, lead: RegExp): string | null {
  const m = new RegExp(`${lead.source}([\\p{L}][\\p{L}'-]*)(?:\\s+(\\p{Lu}[\\p{L}'-]*))?`, "iu").exec(text);
  if (!m?.[1]) {
    // "gave kasun 1500" with no "to": the word after the verb.
    return null;
  }
  const first = m[1];
  if (FILLER.has(first.toLowerCase()) || /^(me|him|her|them)$/i.test(first)) return null;
  const nm = [first, m[2]].filter(Boolean).join(" ");
  return nm.charAt(0).toUpperCase() + nm.slice(1);
}

/** What is left once names, verbs and little words are out: "Lunch", "Logo job". */
function noteOf(t: string, forms: (string | undefined)[]): string | null {
  let s = t;
  for (const f of forms) if (f) s = s.replace(` ${f} `, " ");
  const words = s
    .trim()
    .split(/\s+/)
    .filter((w) => w && !FILLER.has(w) && !/^\d+$/.test(w));
  if (!words.length) return null;
  const note = words.join(" ").slice(0, 80);
  return note.charAt(0).toUpperCase() + note.slice(1);
}

// ── The check every entry passes (rules or fallback) ───────────────────────────

/** Fields of an entry that are not right for this user: ids not theirs, bad amount, day or currency. */
export function checkTold(e: Told, names: TellNames): string[] {
  const out: string[] = [];
  const mine = [names.spendingCurrency, ...(names.salaryCurrency ? [names.salaryCurrency] : [])];
  const known = (list: TellName[], id: string | null) => id === null || list.some((x) => x.id === id);
  if (e.kind === "move") return checkMove(e, names);
  if (!(TOLD_KINDS as readonly string[]).includes(e.kind)) return ["kind"];
  if (!mine.includes(e.currency)) out.push("currency");
  const needsAmount = e.kind !== "spend" && e.kind !== "payment";
  if (
    e.amountMinor === null
      ? needsAmount
      : !Number.isSafeInteger(e.amountMinor) || e.amountMinor <= 0 || e.amountMinor >= 1e15
  )
    out.push("amountMinor");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(e.on) || e.on < names.cycleStartedOn || e.on > names.today) out.push("on");
  if (!known(names.places, e.placeId)) out.push("placeId");
  if (e.kind === "spend") {
    if (!known(names.pots, e.potId)) out.push("potId");
    if (!known(names.cards, e.cardId)) out.push("cardId");
  }
  if (e.kind === "payment" && !names.bills.some((b) => b.id === e.commitmentId)) out.push("commitmentId");
  if (e.kind === "gotBack" && !names.people.some((p) => p.id === e.personId)) out.push("personId");
  if ((e.kind === "lent" || e.kind === "borrowed") && !e.personName.trim()) out.push("personName");
  if (e.kind === "pot") {
    if (
      e.potId === null
        ? !e.potName.trim()
        : !names.pots.some((p) => p.id === e.potId && p.currency === e.currency)
    )
      out.push(e.potId === null ? "potName" : "potId");
    if (e.mode !== "set" && e.mode !== "add") out.push("mode");
  }
  if (e.kind === "savings" && e.direction !== "put_in" && e.direction !== "take_out") out.push("direction");
  return out;
}

/** A move: an amount between two different places of the user, both in its currency. */
function checkMove(e: Extract<Told, { kind: "move" }>, names: TellNames): string[] {
  const out: string[] = [];
  const ok = (id: string | null) => names.places.some((p) => p.id === id && p.currency === e.currency);
  if (
    e.amountMinor === null ||
    !Number.isSafeInteger(e.amountMinor) ||
    e.amountMinor <= 0 ||
    e.amountMinor >= 1e15
  )
    out.push("amountMinor");
  if (!ok(e.placeId)) out.push("placeId");
  if (!ok(e.toPlaceId) || e.toPlaceId === e.placeId) out.push("toPlaceId");
  return out;
}
