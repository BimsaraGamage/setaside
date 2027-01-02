/**
 * The laptop's cards (SAB-189, ADR 0009) as the entries Tell it already shows and saves (`Told`), and back:
 * cards the phone's own rules read go along when he says they are not right. Also what a correction changed.
 */
import type { TellNames, Told } from "./plain-words";

/** A card as the server keeps it (src/worker/helper-asks.ts). */
export interface HelperCard {
  /** What it saves under, so saving it twice saves it once; `otherId` where a form needs a second one. */
  id: string;
  otherId: string;
  kind:
    | "spend"
    | "payment"
    | "income"
    | "lent"
    | "borrowed"
    | "gotBack"
    | "paidBack"
    | "move"
    | "pot"
    | "savings"
    | "changeSpend";
  amountMinor: number | null;
  currency: string;
  on: string;
  dueOn: string | null;
  note: string | null;
  potId: string | null;
  placeId: string | null;
  toPlaceId: string | null;
  cardId: string | null;
  personId: string | null;
  personName: string | null;
  spendId: string | null;
  commitmentId: string | null;
  sameAs: string | null;
  unsure: string[];
  /** A pot: set its amount or add to it. Savings: put in or take out. */
  way: "set" | "add" | "putIn" | "takeOut" | null;
  /**
   * A move of another currency into the spending one (dollars changed): the amount got, in the spending
   * currency. Entered on Change money, never as a move. Missing on cards kept before SAB-197.
   */
  gotMinor: number | null;
  /** He said no place (SAB-219): the usual one is not used. Missing on cards kept before that. */
  noPlace: boolean;
}

/** Names, and which pay back is planned for a person's borrowed money. */
export type CardNames = Pick<TellNames, "pots"> & {
  paybackOf: (personId: string) => string | null;
  personOfPayback: (commitmentId: string) => string | null;
};

/** The entry a card stands for; null when it misses what that entry can't do without. */
export function toldOfCard(c: HelperCard, names: CardNames): Told | null {
  const { amountMinor, currency, on, placeId, unsure } = c;
  const plain = { amountMinor, currency, on, placeId, unsure };
  const base = { ...plain, ...(c.noPlace && !placeId ? { noPlace: true as const } : {}) };
  switch (c.kind) {
    case "spend":
      return {
        kind: "spend",
        ...(c.cardId ? plain : base),
        placeId: c.cardId ? null : placeId,
        potId: c.potId,
        cardId: c.cardId,
        note: c.note,
        oneOff: false,
      };
    case "payment":
    case "paidBack": {
      const commitmentId = c.commitmentId ?? (c.personId ? names.paybackOf(c.personId) : null);
      return commitmentId ? { kind: "payment", ...base, commitmentId } : null;
    }
    case "income":
      return { kind: "income", ...base, note: c.note };
    case "lent":
    case "borrowed":
      return c.personName
        ? { kind: c.kind, ...base, personName: c.personName, ...(c.dueOn ? { dueOn: c.dueOn } : {}) }
        : null;
    case "gotBack":
      return c.personId ? { kind: "gotBack", ...base, personId: c.personId } : null;
    case "move":
      return c.gotMinor ? null : { kind: "move", ...plain, toPlaceId: c.toPlaceId };
    case "pot": {
      const potName = c.potId ? names.pots.find((p) => p.id === c.potId)?.name : c.note?.trim();
      if (!potName) return null;
      const mode = c.potId && c.way === "add" ? "add" : "set";
      return { kind: "pot", ...plain, potId: c.potId, potName: potName.slice(0, 40), mode };
    }
    case "savings":
      if (c.way !== "putIn" && c.way !== "takeOut") return null;
      return { kind: "savings", ...base, direction: c.way === "putIn" ? "put_in" : "take_out" };
    case "changeSpend":
      return c.spendId && c.amountMinor !== null
        ? { kind: "edit", ...plain, spendId: c.spendId, more: 0 }
        : null;
  }
}

/** A card the phone's rules read, as the laptop gets it with "Not right?". */
export function cardOfTold(e: Told, ids: { id: string; otherId: string }, names: CardNames): HelperCard {
  const { amountMinor, currency, on, placeId } = e;
  const card: HelperCard = {
    ...ids,
    kind: "spend",
    // The laptop's cards have no zero amount.
    amountMinor: amountMinor || null,
    currency,
    on,
    dueOn: null,
    note: null,
    potId: null,
    placeId,
    toPlaceId: null,
    cardId: null,
    personId: null,
    personName: null,
    spendId: null,
    commitmentId: null,
    sameAs: null,
    way: null,
    gotMinor: null,
    noPlace: !!e.noPlace,
    unsure: e.unsure.slice(0, 12),
  };
  switch (e.kind) {
    case "spend":
      return { ...card, potId: e.potId, cardId: e.cardId, note: e.note };
    case "payment": {
      const personId = names.personOfPayback(e.commitmentId);
      const kind = personId ? "paidBack" : "payment";
      return { ...card, kind, commitmentId: e.commitmentId, personId };
    }
    case "income":
      return { ...card, kind: "income", note: e.note };
    case "lent":
    case "borrowed":
      return { ...card, kind: e.kind, personName: e.personName, dueOn: e.dueOn ?? null };
    case "gotBack":
      return { ...card, kind: "gotBack", personId: e.personId };
    case "move":
      return { ...card, kind: "move", toPlaceId: e.toPlaceId };
    case "pot":
      return { ...card, kind: "pot", potId: e.potId, note: e.potId ? null : e.potName, way: e.mode };
    case "savings":
      return { ...card, kind: "savings", way: e.direction === "put_in" ? "putIn" : "takeOut" };
    case "edit":
      return { ...card, kind: "changeSpend", spendId: e.spendId };
  }
}

/** What a correction did to a card: nothing, a new card, or the card it was before. */
export type CardChange = { state: "same" } | { state: "new" } | { state: "changed"; was: HelperCard };

const FIELDS = [
  "kind",
  "amountMinor",
  "currency",
  "on",
  "dueOn",
  "note",
  "potId",
  "placeId",
  "toPlaceId",
  "cardId",
  "personId",
  "personName",
  "spendId",
  "commitmentId",
  "way",
  "gotMinor",
  "noPlace",
] as const;
/** `noPlace` left out is the same as false. */
const text = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : v || null);
const same = (a: HelperCard, b: HelperCard, f: (typeof FIELDS)[number]) => text(a[f]) === text(b[f]);

/**
 * Each card against the ones he corrected. The laptop reads all of it afresh, so cards have new ids: the
 * nearest one before (most fields the same, the words and amount counting more) is the one it was.
 */
export function changesOf(now: HelperCard[], before: HelperCard[]): CardChange[] {
  const pairs = now
    .flatMap((n, i) =>
      before.map((b, j) => {
        let score = FIELDS.filter((f) => same(n, b, f)).length;
        if (n.note && same(n, b, "note")) score += 6;
        if (same(n, b, "amountMinor")) score += 4;
        if (n.kind === b.kind) score += 2;
        for (const f of ["potId", "personId", "personName", "spendId", "commitmentId"] as const)
          if (n[f] && same(n, b, f)) score += 3;
        return { i, j, score };
      }),
    )
    .sort((a, b) => b.score - a.score || a.i - b.i || a.j - b.j);
  const out: CardChange[] = now.map(() => ({ state: "new" }));
  const done = new Set<number>();
  const used = new Set<number>();
  const spare = now.length - before.length;
  for (const { i, j } of pairs) {
    if (done.has(i) || used.has(j)) continue;
    const n = now[i]!;
    const b = before[j]!;
    // With more cards than before some are new: one that shares neither its words nor its amount is one of them.
    if (spare > 0 && !same(n, b, "amountMinor") && !(n.note && same(n, b, "note")) && n.potId !== b.potId)
      continue;
    done.add(i);
    used.add(j);
    out[i] = FIELDS.every((f) => same(n, b, f)) ? { state: "same" } : { state: "changed", was: b };
  }
  return out;
}
