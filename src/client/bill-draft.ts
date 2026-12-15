/**
 * A card bill not added yet (ticket SAB-106, GitHub #170): the due date and the Every cycle choice the
 * user set on a card page, kept on this phone until Add the bill is pressed, so leaving the page does not
 * drop them without a word. Only card ids, a date and a yes/no are stored: no amount (it is filled from the
 * balance again each time).
 */
const KEY = "setaside.billDraft";

export type BillDraft = { dueOn: string; everyCycle: boolean };

function readAll(): Record<string, BillDraft> {
  try {
    const raw = localStorage.getItem(KEY);
    const all: unknown = raw ? JSON.parse(raw) : {};
    return all && typeof all === "object" && !Array.isArray(all) ? (all as Record<string, BillDraft>) : {};
  } catch {
    // Unreadable or blocked storage: nothing kept.
    return {};
  }
}

function writeAll(all: Record<string, BillDraft>): void {
  try {
    if (Object.keys(all).length === 0) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // Storage full or blocked: not kept.
  }
}

/** The draft kept for the card, or null; a due date before `earliest` (the cycle's start) is dropped. */
export function billDraft(cardId: string, earliest: string): BillDraft | null {
  const d = readAll()[cardId];
  if (!d || typeof d.dueOn !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d.dueOn) || d.dueOn < earliest)
    return null;
  return { dueOn: d.dueOn, everyCycle: d.everyCycle !== false };
}

export function keepBillDraft(cardId: string, draft: BillDraft): void {
  writeAll({ ...readAll(), [cardId]: { dueOn: draft.dueOn, everyCycle: draft.everyCycle } });
}

export function dropBillDraft(cardId: string): void {
  const all = readAll();
  if (!(cardId in all)) return;
  delete all[cardId];
  writeAll(all);
}
