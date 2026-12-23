import { api } from "./api";
import type { Commitment, Payment } from "./data";
import { type KeepAsk, keepGoals, raise } from "./GoalsKept";
import { newId } from "./id";
import type { Toaster } from "./toast";
import type { Outbox, PaymentDraft, UnsentItem } from "./unsent";

export type { PaymentDraft } from "./unsent";

/** Kinds made on the commitment page: a bill, or a savings set-aside (item 10). */
export type CommitmentKind = "bill" | "savings";

export interface CommitmentDraft {
  /** A card bill is made from its card's page (item 18). */
  kind: CommitmentKind | "card_bill";
  /** A card bill's card. */
  cardId?: string;
  name: string;
  plannedMinor: number;
  dueOn: string;
  /** The "Every cycle" switch (item 11). */
  everyCycle: boolean;
  /** Either currency (spec 8), only when it is made; none: the spending currency. */
  currency?: string;
}

type State = "open" | "finished";

const ok = async (res: Promise<Response | { ok: boolean }>) => (await res.catch(() => null))?.ok ?? false;

/** `recurringId`: the template "Every cycle" makes (a new id, or the old one when putting it back). */
const add = (id: string, { everyCycle, ...d }: CommitmentDraft, recurringId?: string | null) =>
  ok(
    api.api.commitments.$post({
      json: { id, ...d, recurringId: everyCycle ? (recurringId ?? newId()) : undefined },
    }),
  );
/** What PATCH takes: the kind only between a bill and savings; never the card or currency. */
type CommitmentChangeBody = Partial<Omit<CommitmentDraft, "kind" | "cardId" | "currency">> & {
  kind?: CommitmentKind;
  state?: State;
  recurringId?: string;
};
/** A change or a delete may take a savings move with it, so it may ask first (SAB-135). */
const change = (id: string, d: CommitmentChangeBody, ask: KeepAsk) =>
  keepGoals(ask, (lower) => api.api.commitments[":id"].$patch({ param: { id }, json: { ...d, lower } }));
const setState = (id: string, state: State) =>
  ok(api.api.commitments[":id"].$patch({ param: { id }, json: { state } }));
const remove = (id: string, ask: KeepAsk) =>
  keepGoals(ask, (lower) => api.api.commitments[":id"].$delete({ param: { id }, json: { lower } }));

const addPayment = (commitmentId: string, id: string, d: PaymentDraft, finish = false) =>
  ok(api.api.commitments[":id"].payments.$post({ param: { id: commitmentId }, json: { id, ...d, finish } }));
const changePayment = (id: string, d: Partial<PaymentDraft>, ask: KeepAsk) =>
  keepGoals(ask, (lower) => api.api.payments[":id"].$patch({ param: { id }, json: { ...d, lower } }));
const removePayment = (id: string, ask: KeepAsk) =>
  keepGoals(ask, (lower) => api.api.payments[":id"].$delete({ param: { id }, json: { lower } }));

const undoOf = (what: string): KeepAsk => ({ title: `Undo ${what}?`, yes: "Undo" });
const SAVE: KeepAsk = { title: "Save this change?", yes: "Save" };

const draftOf = (c: Commitment): CommitmentDraft => ({
  kind: c.kind === "savings" || c.kind === "card_bill" ? c.kind : "bill",
  ...(c.kind === "card_bill" && c.cardId ? { cardId: c.cardId } : {}),
  name: c.name,
  plannedMinor: c.plannedMinor,
  dueOn: c.dueOn,
  everyCycle: c.recurringId !== null,
  currency: c.currency,
});
/**
 * What the commitment page changes: a payback to savings keeps its kind and never
 * repeats (item 14); a card bill keeps its kind and card (item 18).
 */
export type CommitmentChange = Pick<CommitmentDraft, "name" | "plannedMinor" | "dueOn"> &
  Partial<{ kind: CommitmentKind; everyCycle: boolean }>;
const changeOf = (c: Commitment): CommitmentChange => {
  const base = { name: c.name, plannedMinor: c.plannedMinor, dueOn: c.dueOn };
  if (c.kind === "savings_payback" || c.kind === "plan_payment" || c.kind === "person_payback") return base;
  if (c.kind === "card_bill") return { ...base, everyCycle: c.recurringId !== null };
  return { ...base, kind: c.kind === "savings" ? "savings" : "bill", everyCycle: c.recurringId !== null };
};
/** Puts a commitment's fields and its "Every cycle" switch back (the template keeps its id). */
const changeBack = (old: Commitment) =>
  change(old.id, { ...changeOf(old), recurringId: old.recurringId ?? undefined }, undoOf("this change"));
const paymentBack = (old: Payment) => changePayment(old.id, paymentDraftOf(old), undoOf("this change"));
const paymentDraftOf = (p: Payment): PaymentDraft => ({
  amountMinor: p.amountMinor,
  paidOn: p.paidOn,
  currency: p.currency,
  placeId: p.placeId ?? null,
});

/** Steps in order; stops at the first that fails. */
async function all(steps: (() => Promise<boolean>)[]): Promise<boolean> {
  for (const step of steps) if (!(await step())) return false;
  return true;
}

/** Puts a deleted commitment back as it was: the row, its payments, then its state. */
const restore = (old: Commitment) =>
  all([
    () => add(old.id, draftOf(old), old.recurringId),
    ...old.payments.map((p) => () => addPayment(old.id, p.id, paymentDraftOf(p))),
    ...(old.state === "finished" ? [() => setState(old.id, "finished")] : []),
  ]);

type UnsentPayment = Extract<UnsentItem, { kind: "payment" }>;

/**
 * Add, change, pay, finish and delete commitments; each success shows a toast with Undo. A payment goes
 * through the unsent queue (item 24, spec 11): saved on the phone, then sent; with no connection it waits
 * there. An unsent payment is changed or removed on the phone; a saved one only with a connection.
 */
export function commitmentActions({ done }: Toaster, box: Outbox) {
  const queue = async (item: UnsentPayment) => {
    box.add(item);
    await box.flush();
    return !box.has(item.id);
  };
  const unsentPayment = (id: string) => {
    const i = box.find(id);
    return i?.kind === "payment" ? i : undefined;
  };
  return {
    add: (id: string, d: CommitmentDraft) =>
      add(id, d).then((ok) =>
        done(ok, {
          text: "Commitment saved",
          undo: async () => (await remove(id, undoOf(`adding ${d.name}`))).ok,
        }),
      ),
    change: (old: Commitment, d: CommitmentChange) =>
      change(
        old.id,
        { ...d, recurringId: d.everyCycle && !old.recurringId ? newId() : undefined },
        SAVE,
      ).then(({ ok, lowered }) =>
        done(ok, {
          text: "Commitment changed",
          undo: async () => (await changeBack(old)).ok && raise(lowered),
        }),
      ),
    remove: (old: Commitment) =>
      remove(old.id, { title: `Delete ${old.name}?`, yes: "Delete" }).then(({ ok, lowered }) =>
        done(ok, {
          text: "Commitment deleted",
          undo: async () => (await restore(old)) && raise(lowered),
        }),
      ),
    /** A payment, in full or in part; `finish` also marks the commitment finished. */
    pay: async (c: Commitment, id: string, d: PaymentDraft, finish: boolean) => {
      const sent = await queue({
        kind: "payment",
        id,
        commitmentId: c.id,
        commitmentName: c.name,
        commitmentCurrency: c.currency,
        draft: d,
        finish,
        queuedAt: Date.now(),
      });
      const saving = c.kind === "savings" || c.kind === "savings_payback";
      const look = box.get().look.some((i) => i.id === id);
      const text = !sent
        ? look
          ? "Payment not saved · needs a look"
          : "Payment saved on this phone · sends when back online"
        : finish
          ? `${c.name} ${saving ? "moved" : "paid"} · finished`
          : saving
            ? "Moved to savings"
            : "Payment saved";
      return done(true, {
        text,
        // The server opens a finished one again with it (SAB-57), so "Keep it" leaves nothing half undone.
        undo: async () =>
          box.remove(id) || (await removePayment(id, undoOf(saving ? "this move" : "this payment"))).ok,
      });
    },
    changePayment: async (old: Payment, d: PaymentDraft) => {
      const unsent = unsentPayment(old.id);
      if (unsent) {
        box.change(old.id, () => ({ ...unsent, draft: d }));
        await box.flush();
        return done(true, {
          text: "Payment changed",
          undo: async () => {
            if (box.has(old.id)) box.change(old.id, () => unsent);
            else await paymentBack(old);
            return true;
          },
        });
      }
      const { ok, lowered } = await changePayment(old.id, d, SAVE);
      return done(ok, {
        text: "Payment changed",
        undo: async () => (await paymentBack(old)).ok && raise(lowered),
      });
    },
    removePayment: async (c: Commitment, old: Payment) => {
      const unsent = unsentPayment(old.id);
      if (unsent) {
        box.remove(old.id);
        return done(true, { text: "Payment deleted", undo: () => queue(unsent).then(() => true) });
      }
      const saving = c.kind === "savings" || c.kind === "savings_payback";
      const what = saving ? "Delete this move?" : "Delete this payment?";
      const { ok, lowered } = await removePayment(old.id, { title: what, yes: "Delete" });
      const finished = c.state === "finished";
      return done(ok, {
        // The server reopens a finished one, so it is set aside again (SAB-57).
        text: finished ? `Payment deleted · ${c.name} open again` : "Payment deleted",
        // Undo: add it back, and finish it again in the same write.
        undo: async () => (await addPayment(c.id, old.id, paymentDraftOf(old), finished)) && raise(lowered),
      });
    },
    /** Sends a payment that needs a look to an open commitment instead (item 24). */
    payInstead: async (item: UnsentPayment, c: Commitment, paidOn: string) => {
      box.remove(item.id);
      const moved = {
        ...item,
        commitmentId: c.id,
        commitmentName: c.name,
        commitmentCurrency: c.currency,
        draft: { ...item.draft, paidOn, currency: item.draft.currency ?? item.commitmentCurrency },
        finish: false,
      };
      const sent = await queue(moved);
      return done(true, { text: sent ? `Payment saved to ${c.name}` : "Payment saved on this phone" });
    },
    finish: (c: Commitment) =>
      setState(c.id, "finished").then((ok) =>
        done(ok, { text: `${c.name} finished`, undo: () => setState(c.id, "open") }),
      ),
    reopen: (c: Commitment) =>
      setState(c.id, "open").then((ok) =>
        done(ok, { text: `${c.name} reopened`, undo: () => setState(c.id, "finished") }),
      ),
  };
}

export type CommitmentActions = ReturnType<typeof commitmentActions>;
