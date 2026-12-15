/**
 * A card bill being typed but not yet added (SAB-106, GitHub #170): leaving the card page used to drop a
 * changed due date, amount or Every cycle choice without a word. The draft is kept for this tab only
 * (sessionStorage), per card, and removed once the bill is added; closing the app forgets it.
 */
export interface CardBillDraft {
  dueOn: string;
  text: string;
  everyCycle: boolean;
}

const KEY = "setaside.cardBillDraft";

function readAll(): Record<string, CardBillDraft> {
  try {
    const raw = sessionStorage.getItem(KEY);
    const all: unknown = raw ? JSON.parse(raw) : {};
    return all && typeof all === "object" && !Array.isArray(all)
      ? (all as Record<string, CardBillDraft>)
      : {};
  } catch {
    // Unreadable or blocked storage: no draft.
    return {};
  }
}

function writeAll(all: Record<string, CardBillDraft>): void {
  try {
    if (Object.keys(all).length === 0) sessionStorage.removeItem(KEY);
    else sessionStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // Storage full or blocked: the draft is not kept.
  }
}

/** The kept draft for this card, or null; a due date before `earliest` (a new cycle began) drops it. */
export function readCardBillDraft(cardId: string, earliest: string): CardBillDraft | null {
  const d = readAll()[cardId];
  if (!d || typeof d.dueOn !== "string" || typeof d.text !== "string" || typeof d.everyCycle !== "boolean")
    return null;
  return d.dueOn >= earliest ? d : null;
}

export function saveCardBillDraft(cardId: string, draft: CardBillDraft): void {
  writeAll({ ...readAll(), [cardId]: draft });
}

export function clearCardBillDraft(cardId: string): void {
  const all = readAll();
  delete all[cardId];
  writeAll(all);
}
