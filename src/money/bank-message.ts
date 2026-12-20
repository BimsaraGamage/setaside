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
import { readAmounts, type TellName } from "./plain-words";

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

const CURRENCY_OF: Record<string, string> = { rupee: "LKR", dollar: "USD" };

/** The tidied shop name: words with digits (card numbers, branch codes) dropped, Title Case. */
function tidyShop(raw: string): string | null {
  const words = raw
    .replace(/[*#]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !/\d/.test(w));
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

/** Minor units of a said amount; the messages carry plain decimals ("1,250.00"). */
function minorOf(digits: string, currency: string): number | null {
  const [whole = "", frac = ""] = digits.split(".");
  const places = minorDigits(currency);
  if (frac.length > places) return null;
  const n = Number(whole + frac.padEnd(places, "0"));
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** The spend this bank message most likely is, or null when it is not a spend. */
export function readBankMessage(message: string, from: string, names: BankNames): BankReading | null {
  const text = plainMessage(message);
  if (NOT_A_SPEND.test(text)) return null;
  if (!OUT.test(text)) return null;
  if (IN.test(text) && !/\b(?:debited|debit|purchased?|spent|paid)\b/i.test(text)) return null;

  const amount = readAmounts(text).find((a) => a.said && !BALANCE_BEFORE.test(text.slice(0, a.start)));
  if (!amount?.said || amount.power !== 0) return null;
  const currency = CURRENCY_OF[amount.said] ?? amount.said;
  const amountMinor = minorOf(amount.digits, currency);
  if (amountMinor === null) return null;

  const shopRaw = SHOP.exec(text)?.[1];
  const shop = shopRaw ? tidyShop(shopRaw) : null;
  const cardId = named(names.cards, from, text, currency);
  const placeId = cardId ? null : named(names.places, from, text, currency);
  return { amountMinor, currency, shop, title: shop ?? "Bank payment", placeId, cardId };
}
