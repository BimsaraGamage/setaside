/**
 * Bank messages to add (SAB-119): a bank SMS the phone forwards is read here into the spend it
 * most likely is. Plain rules, no AI, nothing saved: the server keeps the reading as an event for
 * the Day check and asks him on the phone to add it as it is, change it, or skip it.
 *
 * Only money going out to a shop or a person is read. Money in, refunds, codes, declined
 * payments, statements and cash withdrawals (money moving between his own places) are not spends,
 * so they give null and nothing is asked.
 */
import { minorDigits } from "./amount";
import type { Day } from "./days";
import {
  isBankText,
  movedTwice,
  readAmounts,
  readTimes,
  type TellName,
  type TellNames,
  type Told,
  takeNone,
} from "./plain-words";

/** What the reader knows of the user: his places and cards in use. */
export interface BankNames {
  spendingCurrency: string;
  places: TellName[];
  cards: TellName[];
}

export interface BankReading {
  amountMinor: number;
  currency: string;
  /** The shop or payee as the message names it, tidied; never digits. Null when not said. */
  shop: string | null;
  /** A few plain words for the Day check: the shop, or "Bank payment". Never digits. */
  title: string;
  /** The place named in the sender or message (a debit card or account), when no card is. */
  placeId: string | null;
  /** The card named in the sender or message. */
  cardId: string | null;
  /** What the bank says is left on that card, and when (SAB-212); only with `cardId`. */
  bankLeftMinor?: number;
  bankLeftAt?: string;
}

/** Longest shop name kept. */
export const SHOP_MAX = 40;

/** The message with its spaces collapsed, as the laptop sender hashes it (SAB-117): one message, one event. */
export function plainMessage(text: string): string {
  return text.split(/\s+/u).filter(Boolean).join(" ");
}

/** Words of money going out. */
const OUT = /\b(?:debited|debit|purchases?|purchased|spent|paid|payment|transaction|txn|charged|pos)\b/i;
/** Words of money coming in: with no going-out word, not a spend. */
const IN = /\b(?:credited|deposit(?:ed)?|received|refund(?:ed)?|revers(?:ed|al)|cash ?back)\b/i;
/** Never a spend: codes, failed payments, statements and reminders, cash out of his own account. */
const NOT_A_SPEND =
  /\b(?:otp|one[- ]time|verification|passcode|declined|failed|unsuccessful|insufficient|rejected|statement|due|withdraw(?:n|al)?|atm|refund(?:ed)?|revers(?:ed|al))\b/i;
/** An amount right after one of these is a balance or limit, not the payment. */
const BALANCE_BEFORE = /\b(?:bal(?:ance)?|avl|available|limit)\b[\s.:\-a-z]{0,12}$/i;

/** "at GREEN LEAF STORES", "@ TEA HUT", "paid to CITY WATER BOARD": up to the next linking word or stop. */
const SHOP =
  /(?:\bat\b|@|\b(?:paid|payment|transfer(?:red)?)\s+to\b)\s+([^\s.,;:][^.,;:\n]*?)(?=\s+(?:on|for|via|using|with|from|at|dated|ref|by|was|has|is|of)\b|[.,;:\n]|\s*$)/i;

/**
 * "[EZ/MOBITEL RELOAD-0110000000]" → "MOBITEL RELOAD" (SAB-201): what a bank's own app paid for, without
 * the number after it. A transfer ("EZ/FT/…", "EZ/CEFTOUT-…") names no shop.
 */
const IN_BRACKETS = /\[EZ\/(?!(?:FT|CEFT\w*|TRANSFER)\b)([^/\]]*?)[\s-]*(?:\d[\d\s-]*)?\]/i;

const CURRENCY_OF: Record<string, string> = { rupee: "LKR", dollar: "USD" };

/** Real words ending in "lk", kept even after a word that starts the same: "SILVER SILK". */
const LK_WORD = /^(?:silk|milk|walk|talk|folk|bulk|chalk|stalk|yolk|elk)$/i;

/** The last word is the start of an earlier one glued to the country: "COLOMBO 05 COLK" (SAB-200). */
function isCutTown(words: string[]): boolean {
  const last = words.at(-1)?.toLowerCase() ?? "";
  if (!/.lk$/.test(last) || LK_WORD.test(last)) return false;
  const start = last.slice(0, -2);
  return words.slice(0, -1).some((w) => w.toLowerCase().startsWith(start));
}

/** The tidied shop name: words with digits (card numbers, branch codes) dropped, Title Case. */
function tidyShop(raw: string): string | null {
  const words = raw
    .replace(/[*#]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !/\d/.test(w));
  // Card networks end the shop with the country: "GREEN LEAF COLOMBO LK" (SAB-181).
  if (words.length > 1 && /^lka?$/i.test(words.at(-1) ?? "")) words.pop();
  else if (isCutTown(words)) words.pop();
  // The shop's own town, then the network's: "TEA HUT COLOMBO COLOMBO", not "PIZZA PIZZA" (SAB-200).
  if (words.length > 2 && words.at(-1)?.toLowerCase() === words.at(-2)?.toLowerCase()) words.pop();
  const name = words
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ")
    .slice(0, SHOP_MAX)
    .trim();
  return /[a-z]/i.test(name) ? name : null;
}

const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** One of his names that the sender or the message names, in the message's currency. */
function named(list: TellName[], from: string, text: string, currency: string): string | null {
  const sender = squash(from);
  const hits = list.filter((n) => {
    if (n.currency !== currency) return false;
    const key = squash(n.name);
    if (key.length < 2) return false;
    if (sender.includes(key)) return true;
    const words = n.name.trim().split(/\s+/).map(escape).join(String.raw`\s*`);
    return new RegExp(String.raw`(?<![\p{L}\p{N}])${words}(?![\p{L}\p{N}])`, "iu").test(text);
  });
  return hits.length === 1 ? (hits[0]?.id ?? null) : null;
}

/** Paid with a credit card, not money moved to one ("payment to your credit card"). */
const ON_CREDIT = /(?<!\bto\s(?:\w+\s){0,3})\bcredit\s*card\b/i;

/** Minor units of a said amount; the messages carry plain decimals ("1,250.00"). */
function minorOf(digits: string, currency: string): number | null {
  const [whole = "", frac = ""] = digits.split(".");
  const places = minorDigits(currency);
  if (frac.length > places) return null;
  const n = Number(whole + frac.padEnd(places, "0"));
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** "Card AVL BAL 90,000.00", "Avl Limit: LKR 9,000.00", "available balance is Rs 500": what is left, not "balance". */
const LEFT =
  /\b(?:avl|avail|available)\b\.?\s*(?:card\s+)?(?:credit\s+)?(?:(?:bal(?:ance)?|limit|credit)\b\.?)?\s*(?:is|of)?\s*(?:[:=]|-(?=\s))?\s*(?:(rs|lkr|usd|[a-z]{3})\b\.?|\$)?\s*(-?\d[\d,]*(?:\.\d+)?)/gi;

/**
 * What the bank says is left on the card (SAB-212). With no currency it is the purchase's own, which is the
 * card's. Only from a message about a card: an account's or a debit card's balance is his own money. Null when
 * it says none, or two.
 */
function cardLeft(text: string, currency: string): number | null {
  if (!/\bcard\b/i.test(text) || /\b(?:a\/c|acc(?:oun)?t|debit\s*card)\b/i.test(text)) return null;
  const all = [...text.matchAll(LEFT)];
  const [found] = all;
  if (!found?.[2] || all.length > 1) return null;
  const sign = found[0].includes("$") ? "USD" : found[1]?.toUpperCase();
  if (sign && (sign === "RS" ? "LKR" : sign) !== currency) return null;
  const digits = found[2].replaceAll(",", "");
  return /^0+(?:\.0+)?$/.test(digits) ? 0 : minorOf(digits, currency);
}

/** When a message was written: the day and time it says, else the forwarder's stamp. Null when neither tells the day. */
function saidAt(text: string, when: { today: Day; stamp?: string | null }): string | null {
  const day = dayIn(text, when.today);
  const stamp = when.stamp ?? null;
  if (!day) return stamp;
  if (day > when.today) return null;
  const time = timeIn(text);
  if (time) return `${day} ${time}`;
  return stamp?.startsWith(day) ? stamp : day;
}

/**
 * The spend this bank message most likely is, or null when it is not a spend. `when` also reads what is left on
 * the card; `stamp` is the phone's own "YYYY-MM-DD HH:MM" for a forwarded message.
 */
export function readBankMessage(
  message: string,
  from: string,
  names: BankNames,
  when?: { today: Day; stamp?: string | null },
): BankReading | null {
  const text = plainMessage(message);
  if (NOT_A_SPEND.test(text)) return null;
  if (!OUT.test(text)) return null;
  if (IN.test(text) && !/\b(?:debited|debit|purchased?|spent|paid)\b/i.test(text)) return null;

  const amount = readAmounts(text).find((a) => a.said && !BALANCE_BEFORE.test(text.slice(0, a.start)));
  if (!amount?.said || amount.power !== 0) return null;
  const currency = CURRENCY_OF[amount.said] ?? amount.said;
  const amountMinor = minorOf(amount.digits, currency);
  if (amountMinor === null) return null;

  const shop = tidyShop(SHOP.exec(text)?.[1] ?? "") ?? tidyShop(IN_BRACKETS.exec(text)?.[1] ?? "");
  let cardId = named(names.cards, from, text, currency);
  // A credit card his names don't tell (SAB-181): his only one, else none; never money from a place.
  const onCredit = ON_CREDIT.test(text);
  if (!cardId && onCredit) {
    const mine = names.cards.filter((k) => k.currency === currency);
    cardId = mine.length === 1 ? (mine[0]?.id ?? null) : null;
  }
  const placeId = cardId || onCredit ? null : named(names.places, from, text, currency);
  const left = cardId && when ? cardLeft(text, currency) : null;
  const leftAt = left !== null && when ? saidAt(text, when) : null;
  return {
    amountMinor,
    currency,
    shop,
    title: shop ?? "Bank payment",
    placeId,
    cardId,
    ...(left !== null && leftAt ? { bankLeftMinor: left, bankLeftAt: leftAt } : {}),
  };
}

// ── Pasted into Tell it (SAB-123) ──────────────────────────────────────────────

export interface CashOut {
  amountMinor: number;
  currency: string;
  /** The bank place the message names; null when it names none of his. */
  fromPlaceId: string | null;
  /** The day and time the message says, when it says them. */
  on: Day | null;
  at: string | null;
}

/** Cash out of an ATM: money moving from a bank place to cash, not a spend. */
const CASH_OUT = /\b(?:atm|cash\s*withdraw(?:n|al)?|withdraw(?:n|al))\b/i;
/** Not money gone after all, or not a withdrawal. */
const NOT_CASH_OUT =
  /\b(?:otp|one[- ]time|verification|passcode|declined|failed|unsuccessful|insufficient|rejected|refund(?:ed)?|revers(?:ed|al)|purchase|pos)\b/i;
/** Names a place that holds cash. */
const CASH_PLACE = /\b(?:cash|purse|wallet)\b/i;

/** The day, or null when there is no such one (31 February). */
function realDay(y: number, mo: number, d: number): Day | null {
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
  return date.toISOString().slice(0, 10);
}

/** "19-12 10:20:00": a day and month with no year, right before a time (SAB-201). */
const NO_YEAR = /(?<![\w/.,-])(\d{1,2})[/-](\d{1,2})\s+(?=(?:[01]?\d|2[0-3]):[0-5]\d(?!\d))/;

/**
 * "20/12/2026", "20-12-26": day first, as Sri Lankan banks write it. With no year, the latest such
 * day not after today.
 */
function dayIn(text: string, today: Day): Day | null {
  const m = /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b/.exec(text);
  if (m) return realDay(Number(m[3]!.length === 2 ? `20${m[3]}` : m[3]), Number(m[2]), Number(m[1]));
  const short = NO_YEAR.exec(text);
  if (!short) return null;
  const thisYear = Number(today.slice(0, 4));
  // 29 February can be up to eight years back.
  for (let y = thisYear; y >= thisYear - 8; y--) {
    const day = realDay(y, Number(short[2]), Number(short[1]));
    if (day && day <= today) return day;
  }
  return null;
}

/** The first time the message says, "HH:MM". */
const timeIn = (text: string): string | null => readTimes(text)[0]?.at ?? null;

/** The amount the message moves: the first with a currency that is not a balance or limit. */
function amountIn(text: string): { amountMinor: number; currency: string } | null {
  const amount = readAmounts(text).find((a) => a.said && !BALANCE_BEFORE.test(text.slice(0, a.start)));
  if (!amount?.said || amount.power !== 0) return null;
  const currency = CURRENCY_OF[amount.said] ?? amount.said;
  const amountMinor = minorOf(amount.digits, currency);
  return amountMinor === null ? null : { amountMinor, currency };
}

/** The ATM withdrawal this bank message is, or null. */
export function readCashOut(
  message: string,
  from: string,
  names: BankNames & { today: Day },
): CashOut | null {
  const text = plainMessage(message);
  if (!CASH_OUT.test(text) || NOT_CASH_OUT.test(text)) return null;
  if (IN.test(text) && !/\b(?:debited|withdrawn|withdrawal)\b/i.test(text)) return null;
  const amount = amountIn(text);
  if (!amount) return null;
  return {
    ...amount,
    fromPlaceId: named(names.places, from, text, amount.currency),
    on: dayIn(text, names.today),
    at: timeIn(text),
  };
}

/** Rupee ATMs pay out in hundreds: the rupees over the last hundred are the bank's fee. */
const NOTES_OF: Record<string, number> = { LKR: 100 };

// One message about one movement, or the paste is not read here (SAB-196).

/** A balance, limit or fee said before an amount, looser than BALANCE_BEFORE: it moves nothing itself. */
const NO_MOVEMENT_BEFORE =
  /\b(?:bal(?:ance)?|avl|available|limit|fees?|charges?|commission)\b[\s.:\-a-z]{0,40}$/i;

const movedAmounts = (text: string) =>
  readAmounts(text).filter((a) => a.said && !NO_MOVEMENT_BEFORE.test(text.slice(0, a.start)));

/** Two or more movements: "debited" or "credited" said twice, or two amounts that moved. */
const severalMovements = (text: string) => movedTwice(text) || movedAmounts(text).length > 1;

/** Lines a bank writes around the movement itself. */
const BANK_LINES = [
  // Capitals, digits and signs only: a shop, a date, a reference.
  /^[\p{Lu}\p{N}\p{P}\p{S}\p{Z}]+$/u,
  /^\W*(?:dear|yo?u?r\s+(?:a\/c|acc(?:oun)?t|card)|purchase\s+(?:at|of)|transaction\s+(?:at|of))\b/i,
  /^\W*(?:date|time|ref(?:erence)?|merchant|card|a\/c|account|amount|auth|txn|transaction|location|type|status)(?:\s?(?:no|id|number|code))?\s*[:.#]/i,
  /^\W*(?:(?:has|have|is|was)\s+(?:been\s+)?)?(?:approved|authori[sz]ed|successful|processed|completed)\b/i,
  /^\W*(?:thank\s?you\W*$|thank(?:s|\s?you)\s+for\s+(?:banking|using)|(?:call|hotline|enquiries|inquiries)\W*\d|if\s+(?:this\s+(?:is|was)\s+)?not\s+(?:you|done)|for\s+(?:any\s+)?(?:queries|enquiries|inquiries)\b.*\d)/i,
  /^\W*(?:atm\W*\d|on\s+\d|(?:fees?|charges?)\W+[a-z]{2,3}\W*\d)/i,
  /^\W*(?:at|for|to|from|via)\s+\p{Lu}{2,}/u,
  /^\W*from\s+(?:your\s+)?(?:\p{Lu}\w*\s+){0,3}(?:[Bb]ank|A\/C|a\/c|account)\b/u,
  /^\W*(?:\p{Lu}\w*\s+){0,3}Bank\W*$/u,
];
const BALANCE_LINE =
  /^\W*(?:(?:as|of|at|yo?u?r|new|current|total|the|a\/c|account|remaining|credit)\s+)*(?:bal(?:ance)?|avl|available|limit)\b/i;
/** A currency right before a number, also after a colon ("bal :Rs. 20,000.00"), which readAmounts leaves out. */
const MONEY = /(?:\b(?:[Rr][Ss]\.?|[A-Z]{3})|\$)\s?\d/;
/** The message goes on in the next line: "... debited with Rs.560.00 at". */
const GOES_ON = /\b(?:at|to|on|of|from|by|for|with|via|your|has|been|is|the|and|ending)\W*$/i;

/** A line beside the message that no bank would write: his own words. */
function hasOwnLine(text: string): boolean {
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  // The message is the fewest lines together that say an account, a bank's word and the amount.
  let from = 0;
  let to = lines.length;
  for (let i = 0; i < lines.length; i++)
    for (let j = i + 1; j <= lines.length && j - i < to - from; j++) {
      const part = lines.slice(i, j).join(" ");
      if (isBankText(part) && movedAmounts(part).length) [from, to] = [i, j];
    }
  return lines.some((line, i) => {
    if (i >= from && i < to) return false;
    if (i >= to && GOES_ON.test(lines[i - 1] ?? "")) return false;
    if (BALANCE_LINE.test(line) && (MONEY.test(line) || !/\d/.test(line))) return false;
    return !BANK_LINES.some((re) => re.test(line));
  });
}

/**
 * One bank message pasted into Tell it (SAB-123): an ATM withdrawal → Move money from the bank into
 * the cash place (and its fee as a spend); a spend message → a spend. Null for plain words, or a
 * bank message that is neither, so the plain-words reader goes on. Null too for several messages,
 * or his own words beside one (SAB-196): a part is never read alone.
 */
function readOneBank(text: string, names: TellNames): Told[] | null {
  if (!isBankText(text)) return null;
  if (severalMovements(plainMessage(text)) || hasOwnLine(text)) return null;
  const mine = [names.spendingCurrency, ...(names.salaryCurrency ? [names.salaryCurrency] : [])];
  const dayOf = (on: Day | null, unsure: string[]): Day => {
    if (on && on >= names.cycleStartedOn && on <= names.today) return on;
    if (on) unsure.push("on");
    return names.today;
  };

  const cash = readCashOut(text, "", names);
  if (cash) {
    if (!mine.includes(cash.currency)) return null;
    const unsure: string[] = [];
    const on = dayOf(cash.on, unsure);
    const cashPlaces = names.places.filter(
      (p) => p.currency === cash.currency && p.id !== cash.fromPlaceId && CASH_PLACE.test(p.name),
    );
    const toPlaceId = cashPlaces.length === 1 ? (cashPlaces[0]?.id ?? null) : null;
    if (!cash.fromPlaceId) unsure.push("placeId");
    if (!toPlaceId) unsure.push("toPlaceId");
    const notes = NOTES_OF[cash.currency];
    const unit = notes ? notes * 10 ** minorDigits(cash.currency) : 0;
    const fee = unit ? cash.amountMinor % unit : 0;
    const moved = cash.amountMinor - fee;
    if (moved <= 0) return null;
    const out: Told[] = [
      {
        kind: "move",
        amountMinor: moved,
        currency: cash.currency,
        on,
        placeId: cash.fromPlaceId,
        toPlaceId,
        unsure,
      },
    ];
    if (fee > 0)
      out.push({
        kind: "spend",
        amountMinor: fee,
        currency: cash.currency,
        on,
        at: on === cash.on ? cash.at : null,
        placeId: cash.fromPlaceId,
        potId: null,
        cardId: null,
        note: "ATM fee",
        oneOff: true,
        unsure: ["amountMinor"],
      });
    return out;
  }

  const spend = readBankMessage(text, "", names, { today: names.today });
  if (!spend || !mine.includes(spend.currency)) return null;
  const plain = plainMessage(text);
  const said = dayIn(plain, names.today);
  const unsure: string[] = [];
  const on = dayOf(said, unsure);
  let { cardId } = spend;
  if (!cardId && ON_CREDIT.test(plain)) {
    // Several cards, none named: the first, to check. None: where it came from is to check.
    cardId = names.cards.find((k) => k.currency === spend.currency)?.id ?? null;
    unsure.push(cardId ? "cardId" : "placeId");
  }
  return [
    {
      kind: "spend",
      amountMinor: spend.amountMinor,
      currency: spend.currency,
      on,
      at: on === said ? timeIn(plain) : null,
      placeId: spend.placeId,
      potId: null,
      cardId,
      note: spend.shop,
      oneOff: false,
      unsure,
      ...(spend.bankLeftAt ? { bankLeftMinor: spend.bankLeftMinor, bankLeftAt: spend.bankLeftAt } : {}),
    },
  ];
}

/** "Dear Cardholder," on a line of its own: the message starts in the next one. */
const GREETING = /^\W*dear\b[^\d]{0,40}$/i;

/**
 * The messages of a block with no blank line in it: each on one line, a greeting before and its
 * balance after it allowed. Null when a line could belong to either neighbour, or to none.
 */
function messagesIn(block: string[]): string[] | null {
  const out: string[] = [];
  let greeting = "";
  for (const line of block) {
    if (isBankText(line) && movedAmounts(line).length === 1) {
      out.push(greeting + line);
      greeting = "";
    } else if (!greeting && GREETING.test(line)) greeting = `${line}\n`;
    else if (!greeting && out.length && BALANCE_LINE.test(line) && MONEY.test(line))
      out.push(`${out.pop()}\n${line}`);
    else return null;
  }
  return greeting ? null : out;
}

/**
 * Several bank messages pasted together (SAB-213), one reading each. Only when every one of them
 * reads alone as a purchase that names its shop or as a withdrawal: a transfer, money in, a charge
 * or his own words may belong with the message beside it, and the same message twice may be one
 * payment, so then the whole paste is left.
 */
function readSeveralBank(text: string, names: TellNames): Told[] | null {
  const blocks = text
    .split(/\n\s*\n/)
    .map((b) =>
      b
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean),
    )
    .filter((b) => b.length);
  const messages: string[] = [];
  for (const block of blocks) {
    const whole = block.join("\n");
    const found = severalMovements(plainMessage(whole)) ? messagesIn(block) : [whole];
    if (!found) return null;
    messages.push(...found);
  }
  if (messages.length < 2 || new Set(messages.map(plainMessage)).size < messages.length) return null;
  const out: Told[] = [];
  for (const message of messages) {
    const told = readOneBank(message, names);
    const first = told?.[0];
    if (!told || !first || (first.kind === "spend" && !first.note)) return null;
    out.push(...told);
  }
  return out;
}

/**
 * Bank messages pasted into Tell it: one (SAB-123), or several that each read alone (SAB-213). "No place"
 * said beside them puts the spends on none (SAB-219): its bank is known, but he says its balance has it.
 */
export function readToldBank(text: string, names: TellNames): Told[] | null {
  const { rest, noPlace } = takeNone(text, names);
  const told = readOneBank(rest, names) ?? readSeveralBank(rest, names);
  // A withdrawal is a move between two places: with its fee it stays as the message says.
  if (!told || !noPlace || told.some((e) => e.kind === "move")) return told;
  return told.map((e) =>
    e.kind === "spend" && !e.cardId
      ? { ...e, placeId: null, noPlace: true, unsure: e.unsure.filter((f) => f !== "placeId") }
      : e,
  );
}
