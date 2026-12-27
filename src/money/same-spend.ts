import type { Told } from "./plain-words";
import type { SpendEntry } from "./spend";

/** A spend in already, as far as telling a double needs it. */
export type InSpend = Pick<SpendEntry, "spentOn" | "currency" | "amountMinor" | "cardId"> & {
  id: string;
  spentAt?: string | null;
  note: string | null;
  placeId?: string | null;
};

/** A bank message to add (SAB-119) as the entry its Add saves, for `sameSpend`: on Today and on the server. */
export function askAsTold(
  s: {
    spentOn: string;
    spentAt: string | null;
    amountMinor: number;
    note: string | null;
    placeId: string | null;
    cardId: string | null;
  },
  currency: string,
): Told {
  return {
    kind: "spend",
    amountMinor: s.amountMinor,
    currency,
    on: s.spentOn,
    at: s.spentAt,
    note: s.note,
    placeId: s.placeId,
    cardId: s.cardId,
    potId: null,
    oneOff: false,
    unsure: [],
  };
}

/** One typed in while still at the shop has the clock's time, a little after the bank's. */
const NEAR_MINUTES = 10;

const minutesOf = (at: string) => Number(at.slice(0, 2)) * 60 + Number(at.slice(3, 5));
/** Only letters and digits count: "Corner shop." is "corner  Shop". Marks too, or Sinhala vowels go. */
export const plainNote = (note: string | null) =>
  (note ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();

/** Paid the same way, as far as both say: a card or place missing on one side is no difference. */
function samePayer(e: { cardId: string | null; placeId: string | null }, s: InSpend): boolean {
  const from = e.cardId ?? e.placeId;
  const was = s.cardId ?? s.placeId;
  return !from || !was || from === was;
}

/**
 * The spend that is in already and looks the same as this entry (SAB-191), or null: the same amount,
 * currency and day, and either the same note, or paid the same way at about the same time. A pasted bank
 * message and his own words for it share no note, so the time tells. Two equal bus fares in a day are
 * real: this only says so, the entry can still be saved. With several, the nearest in time.
 */
export function sameSpend<S extends InSpend>(e: Told, spends: S[]): S | null {
  if (e.kind !== "spend" || !e.amountMinor) return null;
  const note = plainNote(e.note);
  const at = e.at ? minutesOf(e.at) : null;
  let best: { spend: S; apart: number } | null = null;
  for (const s of spends) {
    if (s.amountMinor !== e.amountMinor || s.currency !== e.currency || s.spentOn !== e.on) continue;
    const apart = at !== null && s.spentAt ? Math.abs(minutesOf(s.spentAt) - at) : Number.POSITIVE_INFINITY;
    const fits = (note !== "" && plainNote(s.note) === note) || (apart <= NEAR_MINUTES && samePayer(e, s));
    if (fits && (!best || apart < best.apart)) best = { spend: s, apart };
  }
  return best?.spend ?? null;
}
