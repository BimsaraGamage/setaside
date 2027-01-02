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

/** A pay back planned on money borrowed: `name` is the person. */
export interface TellPayback extends TellName {
  dueOn: Day;
  leftMinor: number;
}

/** A spend of this cycle; `name` is its note. */
export interface TellSpend extends TellName {
  amountMinor: number;
  on: Day;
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
  /** Money borrowed and not settled yet: who can be paid back (SAB-183). */
  owed?: TellName[];
  /** Their open pay backs of this cycle. */
  paybacks?: TellPayback[];
  /** This cycle's spends that have a note, newest first (SAB-184). */
  spends?: TellSpend[];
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
  "edit",
] as const;

interface Base {
  /** Minor units; null when not said (a spend to finish, or a payment to fill in). */
  amountMinor: number | null;
  currency: string;
  on: Day;
  /** The place it came from or went into; null for not said (the app's usual one is used). */
  placeId: string | null;
  /** "No place" was said (SAB-219): `placeId` is null and the usual one is not used. Left out when not said. */
  noPlace?: true;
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
      /** The time of day, "HH:MM", when a bank message (SAB-123) or the words (SAB-204) say it; else the save time. */
      at?: string | null;
      /** What the bank message says is left on the card, and when it was written (SAB-212). */
      bankLeftMinor?: number | null;
      bankLeftAt?: string | null;
    })
  | (Base & { kind: "payment"; commitmentId: string })
  | (Base & { kind: "income"; note: string | null })
  /** `dueOn`: the day it is to be given back, when said (SAB-183). */
  | (Base & { kind: "lent" | "borrowed"; personName: string; dueOn?: Day })
  | (Base & { kind: "gotBack"; personId: string })
  /** Move money (SAB-123, from a pasted ATM message): out of `placeId` into `toPlaceId`, same currency. */
  | (Base & { kind: "move"; toPlaceId: string | null })
  /**
   * A pot this cycle (SAB-127): "set aside 8000 for fuel" sets its amount, "add 2000 to fuel" adds to it.
   * `potId` null: a new pot named `potName`.
   */
  | (Base & { kind: "pot"; potId: string | null; potName: string; mode: "set" | "add" })
  /** Put in or take out of savings (SAB-127); `placeId` is where the money went into or came from. */
  | (Base & { kind: "savings"; direction: "put_in" | "take_out" })
  /** A spend's amount changed (SAB-184); `more`: how many other spends the words fit too. */
  | (Base & { kind: "edit"; spendId: string; more: number });

/** Things a sentence can't do yet (SAB-120): each has its own guided page. */
export type TellCant = "salary" | "savings" | "dollars" | "edit" | "payback";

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
// Never a part of a longer number: "3,000.00:[" is not 3 (SAB-196). A colon may follow cents only.
const AMOUNT = new RegExp(
  String.raw`(?<![\w.:,])(?:(${SYMBOL})\s?)?${NUMBER}${SCALE}${AFTER}(?!\w|[.:]\d|,\d{3}|(?<!\.\d\d):)`,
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

/** Every time of day in the text, in order, as "HH:MM": "14:15", "14:15:30", "02:15 PM" → "14:15". */
export function readTimes(text: string): { at: string; start: number; end: number }[] {
  const TIME = /(?<![\d:])([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?(?![\d:])(?:\s?([ap])\.?m\b)?/gi;
  return [...text.matchAll(TIME)].map((m) => {
    let hour = Number(m[1]);
    const half = m[3]?.toLowerCase();
    if (half === "p" && hour < 12) hour += 12;
    if (half === "a" && hour === 12) hour = 0;
    return { at: `${String(hour).padStart(2, "0")}:${m[2]}`, start: m.index, end: m.index + m[0].length };
  });
}

/** The text without its times, and the "at" before each. */
function cutTimes(text: string): string {
  let out = text;
  for (const t of readTimes(text).reverse())
    out = `${out.slice(0, t.start).replace(/(?:\bat|@)\s*$/i, "")} ${out.slice(t.end)}`;
  return out.trim();
}

/** A bank message rather than plain words: an account or card, and a bank's verb. */
const BANK_WORDS = /\b(?:a\/c|acc(?:oun)?t|card)\b/i;
const BANK_VERBS = /\b(?:debited|credited|withdraw(?:n|al)?|atm|purchase|approved|transaction|txn)\b/i;
export const isBankText = (text: string) => BANK_WORDS.test(text) && BANK_VERBS.test(text);
/** Words only the bank itself writes. */
const BANK_ONLY = /\b(?:debited|credited|approved|authori[sz]ed|purchase at)\b/i;
const MOVED = /\b(?:debited|credited)\b/gi;
/** "debited" or "credited" said twice or together: more than one movement. */
export const movedTwice = (text: string) => (text.match(MOVED)?.length ?? 0) > 1;
/** A bank message with more beside it (SAB-196): read whole or not at all, never line by line. */
const isBankPaste = (text: string, lines: string[]) =>
  (lines.length > 1 || movedTwice(text)) &&
  isBankText(text) &&
  readAmounts(text).some((a) => a.said) &&
  (BANK_ONLY.test(text) || lines.some(isBankText));
/** Money that did not move, or a code: never an entry (SAB-181). */
const NOT_DONE = /\b(?:otp|passcode|declined|unsuccessful|insufficient)\b/i;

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

/** "No place" said, in any of its ways (SAB-219); "no place like home" is a name, "no place to park" a reason. */
const NO_PLACE =
  /\b(?:(?:from|into|in|to|at|on|with)\s+)?no[\s-]+place\b(?!\s+(?:like|to\s+(?:park|sit|stay|sleep|eat|go|live|put))\b)|\bnot\s+(?:from|into|in|to)\s+(?:a|any)\s+place\b|\bwithout\s+(?:(?:a|any)\s+)?place\b/gi;
/** "From free money": out of no pot. */
const FREE_MONEY =
  /\b(?:(?:from|out\s+of|of|with|using|in|into|to)\s+)?(?:(?:the|my)\s+)?free[\s-]+money\b/gi;

/** The text without the words that say no place or no pot, and which were said. The user's own names win. */
export function takeNone(
  text: string,
  names: TellNames,
): { rest: string; noPlace: boolean; freeMoney: boolean } {
  const t = norm(text);
  const own = [names.pots, names.places, names.cards, names.people, names.bills, names.owed ?? []]
    .flat()
    .flatMap((x) => forms(x.name))
    .filter((form) => t.includes(` ${form} `));
  const take = (from: string, re: RegExp, core: RegExp) =>
    own.some((form) => core.test(form))
      ? from
      : from.replace(re, (m, at: number) => (/\bnot\s+$/i.test(from.slice(0, at)) ? m : " "));
  const placed = take(text, NO_PLACE, /\bplace\b/);
  const rest = take(placed, FREE_MONEY, /\bfree money\b/);
  return { rest, noPlace: placed !== text, freeMoney: rest !== placed };
}

/** Only the words that say no place or no pot. */
const onlyNone = (text: string, names: TellNames) => {
  const { rest, noPlace, freeMoney } = takeNone(text, names);
  return (noPlace || freeMoney) && !norm(rest).trim();
};

/** Words left out of a note: verbs, little words, days, money words. */
const FILLER = new Set(
  `paid pay paying spent spend spending bought buy buying got get received receive earned earn
  for by on at in into to from with the a an my of via using some and was were is it this that
  card credit debit cash bill today yesterday tonight morning day days ago before last
  one off oneoff add added please record rs lkr usd dollar dollars rupee rupees bucks k thousand lakh lakhs mn million
  sunday monday tuesday wednesday thursday friday saturday sun mon tue wed thu fri sat`.split(/\s+/),
);

const RE = {
  salary: / salary | pay ?check | payday /,
  savings: / (put|moved?|saved?|added?) .*(in|to|into) savings | (from|out of) savings | savings /,
  dollars: / (changed?|converted?|exchanged?|swapped?) /,
  edit: / (delete|remove|undo|edit|cancel|change|fix|correct) /,
  /** Changing the amount of a spend entered already (SAB-184). */
  newAmount: / (change|changed|fix|correct|edit|update|make) | should (be|have been) /,
  notNewAmount: / (delete|remove|undo|cancel|pot|budget|this month|this cycle|set ?aside) /,
  /** I gave back money I borrowed (SAB-183); "paid me back" is the other way round. */
  repaid:
    / (?:(?:paid|pay|gave|give|sent) (?:(?!for |on |at |the |me )[^ ]+ ){0,3}back|repaid|repay|returned) /,
  borrowed: / borrow(ed)? /,
  lent: / (lent|lend|loaned|loan to|gave) /,
  gotBack:
    / (paid me|pay me|gave me|returned|got [^ ]+ ?(back)?(?= from | back )| back from |paid back(?= ))/,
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
  /**
   * Asks the app to do something (SAB-195): short on purpose, so "show tickets" stays a spend.
   * "can you add lunch" writes a spend down, so it is no such request.
   */
  request:
    /^ (?:please )?(?:(?:turn|draw|make) (?:me|us|my|the|this|it|a) |(?:show|send) (?:me|us|my|the|this|it) |(?:i want|can you|could you) (?!(?:please |to |you to )*(?:add|record|note|put|log|save) ))/,
  /** With a "?" at the end: asks the app about what it did, or starts with a question word (SAB-199). */
  question: /^ (?:why|how much|what) | you (?:haven ?t|didn ?t|missed) | (?:did|have) you /,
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
  // Its first number may be an account's, so none is given to the form.
  if (isBankPaste(text, lines)) return { unread: true, amount: null };
  const entries: Told[] = [];
  for (const line of joinNone(lines, names)) {
    const r = readWhole(line, names);
    if ("cant" in r) return r;
    if (!("entries" in r)) return { unread: true, amount: first };
    entries.push(...r.entries);
  }
  return { entries };
}

/** "no place" on a line of its own goes with the line before it, or the next when it is the first. */
function joinNone(lines: string[], names: TellNames): string[] {
  const out: string[] = [];
  let held = "";
  for (const line of lines) {
    if (!onlyNone(line, names)) out.push(`${held} ${line}`.trim());
    else if (out.length) out.push(`${out.pop()} ${line}`);
    else {
      held = `${held} ${line}`.trim();
      continue;
    }
    held = "";
  }
  return held ? [held] : out;
}

type LineRead = { entry: Told } | { cant: TellCant } | { unread: true };

/** "... to setaside" at the end is the app itself, not a place or a pot (SAB-182). */
const TO_APP = /\s+(?:to|in|into|on)\s+(?:the\s+|my\s+)?set\s?aside(?:\s+app)?[\s.!]*$/i;

/** One line: an amount changed, one entry, or several said together (SAB-182). */
function readWhole(
  typed: string,
  names: TellNames,
): { entries: Told[] } | { cant: TellCant } | { unread: true } {
  if (NOT_DONE.test(typed)) return { unread: true };
  // The typed "?" is looked at, as norm drops it.
  if (/\?[\s?!]*$/.test(typed) && has(norm(typed), RE.question)) return { unread: true };
  const wrap = (r: LineRead) => ("entry" in r ? { entries: [r.entry] } : r);
  let line = typed.replace(TO_APP, "");
  if (line !== typed) {
    // Told to the app, "add" is "write down", unless a pot is what it is added to.
    const pot = named(norm(line), names.pots);
    if (!pot || !has(norm(line), new RegExp(` to (?:the |my )?${pot.form} `)))
      line = line.replace(/^\s*(?:please\s+)?(?:add|record|put|note)\s+/i, "");
  }

  const edit = readNewAmount(line, names);
  if (edit) return wrap(edit);

  // The day money is given back is read first, so its digits are not an amount.
  const t = norm(line);
  const loan = has(t, RE.borrowed) || (has(t, RE.lent) && !has(t, RE.repaid));
  const due = loan ? takeDue(line, names.today) : null;
  if (due) line = due.rest;

  const n = readAmounts(line).length;
  if (n <= 1) {
    const r = readLine(line, names);
    if (due && "entry" in r && (r.entry.kind === "lent" || r.entry.kind === "borrowed")) {
      if (due.dueOn) r.entry.dueOn = due.dueOn;
      else r.entry.unsure.push("dueOn");
    }
    return wrap(r);
  }
  // Several amounts: a bank's text (a balance) or a day to give back is not split.
  if (due || isBankText(line)) return { unread: true };
  return readSeveral(line, n, names);
}

/** Between two things said in one line. */
const JOIN = /\s*(?:[,&+]|\.(?=\s)|\b(?:and|then|plus)\b)\s*/gi;
/** Words that say what kind of thing a part is. */
const ownKind = (t: string) =>
  [
    RE.savings,
    RE.move,
    RE.gotBack,
    RE.repaid,
    RE.borrowed,
    RE.lent,
    RE.income,
    RE.got,
    RE.pay,
    RE.spendVerb,
  ].some((re) => has(t, re));

/** The line in parts of one amount each; null when it can't be cut so. */
function partsOf(line: string, n: number, names: TellNames): string[] | null {
  // Amounts are blanked, so the comma in "2,000" does not cut.
  let masked = line;
  for (const a of readAmounts(line))
    masked = masked.slice(0, a.start) + "#".repeat(a.end - a.start) + masked.slice(a.end);
  const cut: string[] = [];
  let from = 0;
  for (const m of masked.matchAll(JOIN)) {
    cut.push(line.slice(from, m.index));
    from = m.index + m[0].length;
  }
  cut.push(line.slice(from));

  // Words without an amount belong to the next part when the one before is closed by its amount
  // ("lunch 900, tea and cake 300"), else to the one before ("60 for bread and butter").
  const parts: string[] = [];
  let held = "";
  for (const [i, c] of cut.map((x) => x.trim()).entries()) {
    if (!c) continue;
    const amount = readAmounts(c)[0];
    const before = parts.at(-1);
    if (amount) {
      parts.push(`${held} ${c}`.trim());
      held = "";
    } else if (
      before !== undefined &&
      (!endsInAmount(before, names) ||
        !cut.slice(i + 1).some((x) => readAmounts(x)[0]) ||
        // "lunch 900, 13:05, tea 300": a time alone is the one before's, unless that has its own.
        (!norm(cutTimes(c)).trim() && !readTimes(before).length) ||
        onlyNone(c, names))
    )
      parts[parts.length - 1] = `${before} ${c}`;
    else held = `${held} ${c}`.trim();
  }
  return parts.length === n && parts.every((p) => readAmounts(p).length === 1) ? parts : null;
}

/** A part of one amount, and the words on each side of it. */
function sides(part: string) {
  const a = readAmounts(part)[0]!;
  return { a, head: part.slice(0, a.start).trim(), tail: part.slice(a.end).trim() };
}
/** A time after the amount closes a part too: "lunch 900 at 13:05, tea and cake 300". */
const endsInAmount = (part: string, names: TellNames) =>
  !cutTimes(takeNone(sides(part).tail, names).rest).trim();

/** Several things in one line (SAB-182): all of them read, or none. */
function readSeveral(
  line: string,
  n: number,
  names: TellNames,
): { entries: Told[] } | { cant: TellCant } | { unread: true } {
  const parts = partsOf(line, n, names);
  if (!parts) return { unread: true };

  // "2 buns and tea 300": a number that counts things is no amount.
  const counts = parts.map((p) => {
    const { a, head, tail } = sides(p);
    return (
      !head && !a.said && !a.power && /^\p{L}/u.test(tail) && !/^(?:for|on|to|from|at|in|by)\b/i.test(tail)
    );
  });
  if (counts.some((c, i) => c && (counts.includes(false) || Number(sides(parts[i]!).a.digits) < 10)))
    return { unread: true };

  const out: { entry: Told; day: boolean }[] = [];
  // The words before an amount that has its own words after it also lead the next ones:
  // "bus money 60 for north bus and 680 for hill bus".
  let lead = "";
  let leadKind: Told["kind"] | null = null;
  for (const [i, part] of parts.entries()) {
    const { head, tail } = sides(part);
    if (!norm(head + tail).trim()) return { unread: true };
    const follows = i > 0 && !head && lead !== "";
    // Its time is this one's alone.
    const more = !!tail && !onlyNone(tail, names);
    if (head) lead = more ? cutTimes(head) : "";
    const nextFollows = !!head && more && i + 1 < parts.length && !sides(parts[i + 1]!).head;
    // "No place" before them all is not for one that names its own.
    const led = named(norm(part), names.places) ? takeNone(lead, names).rest : lead;
    const r = readLine(follows ? `${led} ${part}` : part, names, follows || nextFollows ? tail : undefined);
    if (!("entry" in r)) return r;
    const { kind } = r.entry;
    if (follows ? kind !== leadKind : i > 0 && !ownKind(norm(part)) && !afterSpend(out.at(-1)!.entry))
      return { unread: true };
    if (!follows) leadKind = kind;
    out.push({ entry: r.entry, day: saidDay(norm(part), names.today) !== null });
  }
  shareSaid(out);
  return { entries: out.map((x) => x.entry) };
}

/** After one of these, words with no verb are a spend of their own. */
const afterSpend = (e: Told) => e.kind === "spend" || e.kind === "payment";

/** A day, place or card said once in the line goes to the others of its kind, to check. */
function shareSaid(all: { entry: Told; day: boolean }[]): void {
  const days = all.filter((x) => x.day);
  const paidFrom = all.filter(
    (x) => x.entry.placeId || x.entry.noPlace || ("cardId" in x.entry && x.entry.cardId),
  );
  for (const { entry: e, day } of all) {
    const from = days.length === 1 ? days[0]!.entry : null;
    if (from && !day && from.kind === e.kind) {
      e.on = from.on;
      e.unsure.push("on");
    }
    const src = paidFrom.length === 1 ? paidFrom[0]!.entry : null;
    if (!src || src === e || src.kind !== e.kind || src.currency !== e.currency) continue;
    if (src.kind === "spend" && e.kind === "spend" && src.cardId) {
      e.cardId = src.cardId;
      e.unsure.push("cardId");
    } else if (src.placeId || src.noPlace) {
      e.placeId = src.placeId;
      if (src.noPlace) e.noPlace = true;
      e.unsure.push("placeId");
    }
  }
}

// ── The day to give money back (SAB-183) ────────────────────────────────────────

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)`;
const WEEKDAY = String.raw`(?:sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs(?:day)?)?|fri(?:day)?|sat(?:urday)?)`;
const DAY_SAID = [
  String.raw`today|tonight|day after tomorrow|tomorrow`,
  String.raw`(?:next\s+|this\s+|coming\s+)?${WEEKDAY}`,
  String.raw`(?:\d{1,3}|a|one|two|three)\s+(?:days?|weeks?)`,
  String.raw`\d{4}-\d{2}-\d{2}`,
  String.raw`\d{1,2}[/.-]\d{1,2}(?:[/.-](?:\d{4}|\d{2}))?`,
  String.raw`\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?${MONTH}(?:\s+\d{4})?`,
  String.raw`${MONTH}\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?`,
  String.raw`\d{1,2}(?:st|nd|rd|th)`,
].join("|");
/** Sure words of giving back; "back", "by" and "before" only count with a day after them. */
const GIVE_BACK = String.raw`(?:deadline|due|pay\s?(?:it\s+|him\s+|her\s+|them\s+)?back|give\s+(?:it\s+)?back|return)`;
const LEAD_IN = String.raw`(?:\b(?:to|and|will|i|must|should|have|need|be)\s+)*`;
const DUE_THEN_DAY = new RegExp(
  String.raw`[,\s]*${LEAD_IN}\b(?:${GIVE_BACK}|back|by|before|until|till)\b(?:[\s:,-]+(?:is|date|day|it|to|him|her|them|on|by|before|in|within|the|at)\b)*[\s:,-]+(${DAY_SAID})(?![\w/])`,
  "i",
);
const DAY_THEN_DUE = new RegExp(
  String.raw`[,\s]*\b(${DAY_SAID})\s+(?:is\s+|as\s+)?(?:the\s+|my\s+|its\s+)?(?:deadline|due(?:\s+(?:date|day))?)\b`,
  "i",
);
const DUE_ONLY = new RegExp(
  String.raw`[,\s]*${LEAD_IN}\b${GIVE_BACK}\b(?:\s+(?!from\b|to\b|into\b)[\p{L}]+)?`,
  "iu",
);

/** Takes the day to give back out of the line; `dueOn` null when the words name no real day to come. */
function takeDue(line: string, today: Day): { rest: string; dueOn: Day | null } | null {
  const m = DAY_THEN_DUE.exec(line) ?? DUE_THEN_DAY.exec(line);
  const hit = m ?? DUE_ONLY.exec(line);
  if (!hit) return null;
  const rest = `${line.slice(0, hit.index)} ${line.slice(hit.index + hit[0].length)}`.trim();
  return { rest, dueOn: m?.[1] ? dayToCome(m[1].toLowerCase(), today) : null };
}

/** A real day on the calendar, or null ("31 feb"). */
function realDay(y: number, month: number, d: number): Day | null {
  const date = new Date(Date.UTC(y, month - 1, d));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === d ? date.toISOString().slice(0, 10) : null;
}

/** The next day the words name, today or later; null when there is none. */
function dayToCome(said: string, today: Day): Day | null {
  if (said === "today" || said === "tonight") return today;
  if (said === "tomorrow") return addDays(today, 1);
  if (said === "day after tomorrow") return addDays(today, 2);
  const [year = 0, month = 0] = today.split("-").map(Number);
  const later = (day: Day | null) => (day && day >= today ? day : null);

  const span = /^(\d+|a|one|two|three)\s+(day|week)/.exec(said);
  if (span) {
    const n = { a: 1, one: 1, two: 2, three: 3 }[span[1]!] ?? Number(span[1]);
    return addDays(today, span[2] === "week" ? n * 7 : n);
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(said);
  if (iso) return later(realDay(Number(iso[1]), Number(iso[2]), Number(iso[3])));

  const inYear = (mo: number, d: number, y: string | undefined) =>
    y
      ? later(realDay(Number(y.length === 2 ? `20${y}` : y), mo, d))
      : (later(realDay(year, mo, d)) ?? later(realDay(year + 1, mo, d)));
  const digits = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{4}|\d{2}))?$/.exec(said);
  if (digits) return inYear(Number(digits[2]), Number(digits[1]), digits[3]);
  const mo = MONTHS.findIndex((x) => new RegExp(`(?:^|[\\s\\d])${x}`).test(said)) + 1;
  const d = Number(/\d{1,2}(?!\d)/.exec(said)?.[0] ?? 0);
  if (mo) return inYear(mo, d, /\b\d{4}\b/.exec(said)?.[0]);
  if (d) {
    // "the 5th": this month's, else the next month that has it.
    for (let i = 0; i < 3; i++) {
      const at = month - 1 + i;
      const day = later(realDay(year + Math.floor(at / 12), (at % 12) + 1, d));
      if (day) return day;
    }
    return null;
  }
  const dow = WEEKDAYS.findIndex((w) =>
    said.replace(/^(?:next|this|coming)\s+/, "").startsWith(w.slice(0, 3)),
  );
  const now = new Date(`${today}T00:00:00Z`).getUTCDay();
  return dow < 0 ? null : addDays(today, (dow - now + 7) % 7 || 7);
}

// ── A new amount for a spend entered already (SAB-184) ──────────────────────────

const EDIT_WORDS = new Set(
  "change changed fix correct edit update make should be have been to amount price cost entry it its i".split(
    " ",
  ),
);

/** "change north bus to 70": the spend its words fit; null when this is not that. */
function readNewAmount(line: string, names: TellNames): LineRead | null {
  const amounts = readAmounts(line);
  if (!amounts.length || amounts.length > 2) return null;
  const [old, next] = amounts.length === 2 ? amounts : [null, amounts[0]];
  let rest = line;
  for (const a of [...amounts].reverse()) rest = `${rest.slice(0, a.start)} ${rest.slice(a.end)}`;
  const t = norm(rest);
  if (!has(t, RE.newAmount) || has(t, RE.notNewAmount)) return null;
  const words = t
    .trim()
    .split(" ")
    .filter((w) => w && !EDIT_WORDS.has(w) && !FILLER.has(w));
  const target = words.join(" ");
  if (!target && !old) return null;
  // A pot named and nothing more is the pot's own amount.
  if (names.pots.some((p) => forms(p.name).includes(target))) return null;

  const day = saidDay(t, names.today);
  const fits = (names.spends ?? []).filter((s) => {
    const note = norm(s.name);
    const cur = userCurrency(next!.said, names);
    return (
      (cur === null || cur === s.currency) &&
      (!day || s.on === day) &&
      (!old || toldMinor(old, s.currency) === s.amountMinor) &&
      words.every((w) => note.includes(` ${w} `))
    );
  });
  const spend = fits[0];
  if (!spend) {
    // Not a pot's amount by a word of the spend's name ("hill bus" is not the Bus pot).
    return has(t, RE.edit) && (old || named(t, names.pots)) ? { cant: "edit" } : null;
  }
  const amountMinor = toldMinor(next!, spend.currency);
  if (amountMinor === null) return { unread: true };
  return {
    entry: {
      kind: "edit",
      spendId: spend.id,
      amountMinor,
      currency: spend.currency,
      on: spend.on,
      placeId: null,
      more: fits.length - 1,
      unsure: fits.length > 1 ? ["spendId"] : [],
    },
  };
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

/** One thing with at most one amount. `noteFrom`: the words its note comes from, when not all of the line. */
function readLine(line: string, names: TellNames, noteFrom?: string): LineRead {
  const amounts = readAmounts(line);
  if (amounts.length > 1) return { unread: true };
  const amount = amounts[0] ?? null;
  // Words without the amount, so "3 days ago" and names are read from the rest.
  const typed = amount ? line.slice(0, amount.start) + " " + line.slice(amount.end) : line;
  if (!amount && onlyNone(typed, names)) return { unread: true };
  const { rest, noPlace, freeMoney } = takeNone(typed, names);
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
  const placeNamed = named(t, names.places);
  const place = noPlace ? null : placeNamed;
  const minorIn = (cur: string) => (amount ? toldMinor(amount, cur) : null);
  const plain = (cur: string) => ({ currency: cur, on, placeId: place?.item.id ?? null, unsure });
  // A place said as well: No place, to check.
  const both =
    noPlace && !!placeNamed && has(t, new RegExp(` (?:from|into|in|to|at|with) ${placeNamed.form} `));
  const base = (cur: string) => ({
    ...plain(cur),
    ...(noPlace ? { noPlace } : {}),
    ...(both ? { unsure: [...unsure, "placeId"] } : {}),
  });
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
          ...plain(cur),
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
        entry: { kind: "move", amountMinor, ...plain(cur), placeId: from.item.id, toPlaceId: to.item.id },
      };
    }
  }

  if (has(t, RE.edit)) return { cant: "edit" };

  // I paid back money I borrowed (SAB-183): a payment on the pay back planned for it, never a spend.
  const person = named(t, names.people);
  if (has(t, RE.repaid) && !has(t, RE.borrowed) && !named(t, names.bills) && !theyPaid(t, names)) {
    const who = named(t, names.owed ?? []);
    if (!who) return { unread: true };
    const due = (names.paybacks ?? [])
      .filter((p) => p.name === who.item.name && (!said || said === p.currency))
      .sort((a, b) => (a.dueOn < b.dueOn ? -1 : a.dueOn > b.dueOn ? 1 : 0))[0];
    if (!due) return { cant: "payback" };
    const amountMinor = amount ? minorIn(due.currency) : due.leftMinor;
    if (amountMinor === null) return { unread: true };
    if (!amount) unsure.push("amountMinor");
    return {
      entry: { kind: "payment", commitmentId: due.id, amountMinor, ...base(due.currency) },
    };
  }

  // People: borrowed, lent, got back.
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
    return { entry: { kind: "income", amountMinor, ...base(cur), note: noteOf(t, [placeNamed?.form]) } };
  }

  // A spend: the pot sets the currency; a card only in that currency.
  // With no place said "cash spend" is what it was, not where from: kept as one word, so its two stay.
  const noteText = (s: string) => {
    const words = norm(cutTimes(s));
    return noPlace ? words.replace(/ cash (spend|spending) /g, ` cash${JOINED}$1 `) : words;
  };
  const from = freeMoney ? null : pot;
  let potId = from?.item.id ?? null;
  let cur = from?.item.currency ?? said ?? names.spendingCurrency;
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
  if (!amount && !spendOrPay && !pot && !place && !card && has(t, RE.request)) return { unread: true };
  // Two times for one spend ("from 13:05 to 14:10"): which one is not clear, so none.
  const times = readTimes(rest);
  return {
    entry: {
      kind: "spend",
      amountMinor,
      ...(cardId ? plain(cur) : base(cur)),
      ...(times.length === 1 ? { at: times[0]!.at } : {}),
      placeId: cardId ? null : (place?.item.id ?? null),
      potId,
      cardId,
      note:
        noteFrom === undefined
          ? noteOf(noteText(rest), [from?.form, placeNamed?.form, card?.form])
          : noteOfPart(noteText(takeNone(noteFrom, names).rest), from?.form, [placeNamed?.form, card?.form]),
      oneOff: has(t, RE.oneOff),
    },
  };
}

/** Someone else paid back ("felix paid back 1000"): their name comes before the verb. */
function theyPaid(t: string, names: TellNames): boolean {
  const before = t.slice(0, (RE.repaid.exec(t)?.index ?? 0) + 1);
  return !!named(before, [...names.people, ...(names.owed ?? [])]);
}

/** A part's note: the pot's word stays when it is part of more ("North bus" from the Bus pot). */
function noteOfPart(t: string, pot: string | undefined, forms: (string | undefined)[]): string | null {
  return noteOf(t, [pot, ...forms]) && noteOf(t, forms);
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
    // "gave felix 1500" with no "to": the word after the verb.
    return null;
  }
  const first = m[1];
  if (FILLER.has(first.toLowerCase()) || /^(me|him|her|them)$/i.test(first)) return null;
  // The "i" flag lets a small letter through: "mother to purse" is Mother.
  const second = m[2] && /^\p{Lu}/u.test(m[2]) && !FILLER.has(m[2].toLowerCase()) ? m[2] : null;
  const nm = [first, second].filter(Boolean).join(" ");
  return nm.charAt(0).toUpperCase() + nm.slice(1);
}

/** Between words of a note that stay together, whatever each is alone. */
const JOINED = "_";

/** What is left once names, verbs and little words are out: "Lunch", "Logo job". */
function noteOf(t: string, forms: (string | undefined)[]): string | null {
  let s = t;
  for (const f of forms) if (f) s = s.replace(` ${f} `, " ");
  const words = s
    .trim()
    .split(/\s+/)
    .filter((w) => w && !FILLER.has(w) && !/^\d+$/.test(w));
  if (!words.length) return null;
  const note = words.join(" ").replaceAll(JOINED, " ").slice(0, 80);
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
  if (
    e.kind === "payment" &&
    ![...names.bills, ...(names.paybacks ?? [])].some((b) => b.id === e.commitmentId)
  )
    out.push("commitmentId");
  if (e.kind === "gotBack" && !names.people.some((p) => p.id === e.personId)) out.push("personId");
  if ((e.kind === "lent" || e.kind === "borrowed") && !e.personName.trim()) out.push("personName");
  if ((e.kind === "lent" || e.kind === "borrowed") && e.dueOn !== undefined)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(e.dueOn) || e.dueOn < names.cycleStartedOn) out.push("dueOn");
  if (e.kind === "edit" && !names.spends?.some((s) => s.id === e.spendId && s.currency === e.currency))
    out.push("spendId");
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
