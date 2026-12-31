import type { HelperCard } from "./helper-card";
import type { Told } from "./plain-words";

interface Id {
  id: string;
}

/** What is in now, as far as knowing a Tell it card was entered needs it (SAB-205). */
export interface AllIn {
  spends: {
    id: string;
    amountMinor: number;
    note: string | null;
    spentOn: string;
    spentAt?: string | null;
    potId: string | null;
    cardId: string | null;
    placeId?: string | null;
    oneOff: boolean;
    splitId?: string | null;
  }[];
  commitments: { id: string; payments: Id[] }[];
  incomes: Id[];
  people: { id: string; gotBack: Id[] }[];
  pots: { id: string; name: string; usualAmountMinor: number; amountMinor: number | null }[];
  conversions: Id[];
  savings: Id[];
  places: { id: string; balanceMinor: number | null; movedMinor?: number }[];
}

/** Ids of everything entered, to know a card saved from another place (its form, another phone). */
export const entryIds = (data: AllIn): Set<string> =>
  new Set([
    ...data.spends.map((s) => s.id),
    ...data.commitments.flatMap((c) => c.payments.map((p) => p.id)),
    ...data.incomes.map((i) => i.id),
    ...data.people.map((p) => p.id),
    ...data.pots.map((p) => p.id),
    ...data.conversions.map((c) => c.id),
  ]);

/** What `enteredSince` needs of a card (a `ToldItem`). */
interface Item {
  id: string;
  told: Told | null;
  card?: HelperCard;
}

/** Is it still in? False once Undo took it out again. */
export type StillIn = (now: AllIn) => boolean;

/** The ids a card's own page can add to, by kind; null for a kind known another way. */
function idsFor(e: Told): ((d: AllIn) => string[]) | null {
  switch (e.kind) {
    case "payment":
      return (d) => d.commitments.find((c) => c.id === e.commitmentId)?.payments.map((p) => p.id) ?? [];
    case "income":
      return (d) => d.incomes.map((i) => i.id);
    case "lent":
    case "borrowed":
      return (d) => d.people.map((p) => p.id);
    case "gotBack":
      return (d) => d.people.find((p) => p.id === e.personId)?.gotBack.map((g) => g.id) ?? [];
    case "savings":
      return (d) => d.savings.map((l) => l.id);
    default:
      return null;
  }
}

/** The parts of a pot or a spend its form can change, as one text to compare. */
const potsAs = (d: AllIn, id: string | null) =>
  JSON.stringify(
    d.pots
      .filter((p) => id === null || p.id === id)
      .map((p) => [p.id, p.name, p.usualAmountMinor, p.amountMinor]),
  );
const spendsAs = (d: AllIn, ids: Set<string>) =>
  JSON.stringify(
    d.spends
      .filter((s) => ids.has(s.id))
      .map((s) => [s.id, s.amountMinor, s.note, s.spentOn, s.spentAt, s.potId, s.cardId, s.placeId, s.oneOff])
      .sort(),
  );

/**
 * Whether a Tell it card was entered on the form Change opened (SAB-205), by what is in now and was not
 * before: "no", "unsure" when the data can't say, or how to see that it is still in.
 * The forms save under ids of their own, so only a spend and dollars changed are known by the card's id.
 */
export function enteredSince(item: Item, before: AllIn, now: AllIn): "no" | "unsure" | StillIn {
  if (entryIds(now).has(item.id)) return (d) => entryIds(d).has(item.id);
  const e = item.told;
  if (!e) return item.card?.gotMinor ? "no" : "unsure";
  if (e.kind === "spend") {
    // Split with others, from its form: his share is a spend of the split's own.
    const share = now.spends.find((s) => s.splitId && !before.spends.some((b) => b.id === s.id));
    return share ? (d) => d.spends.some((s) => s.id === share.id) : "no";
  }
  const ids = idsFor(e);
  if (ids) {
    const had = new Set(ids(before));
    const added = ids(now).find((id) => !had.has(id));
    return added === undefined ? "no" : (d) => ids(d).includes(added);
  }
  if (e.kind === "pot") {
    const was = potsAs(before, e.potId);
    return potsAs(now, e.potId) === was ? "no" : (d) => potsAs(d, e.potId) !== was;
  }
  if (e.kind === "edit") {
    // Several fit: any spend that was in may be the one he changed.
    const which = new Set(e.more === 0 ? [e.spendId] : before.spends.map((s) => s.id));
    const was = spendsAs(before, which);
    return spendsAs(now, which) === was ? "no" : (d) => spendsAs(d, which) !== was;
  }
  if (e.kind === "move") {
    // Out of one place and the same into another; a balance typed anew moves only one of them.
    const moved = now.places.flatMap((p) => {
      const old = before.places.find((b) => b.id === p.id);
      const by = (p.movedMinor ?? 0) - (old?.movedMinor ?? 0);
      return old && by !== 0 ? [{ id: p.id, was: old.movedMinor ?? 0, by }] : [];
    });
    const [a, b] = moved;
    if (a && b && moved.length === 2 && a.by + b.by === 0)
      return (d) => moved.some((m) => (d.places.find((p) => p.id === m.id)?.movedMinor ?? 0) !== m.was);
    // A place whose balance was never typed keeps no count of what moved.
    const counted = (id: string | null) => before.places.some((p) => p.id === id && p.balanceMinor !== null);
    return moved.length === 0 && counted(e.placeId) && counted(e.toPlaceId) ? "no" : "unsure";
  }
  return "unsure";
}
