import { useState } from "react";
import {
  formatMoney,
  paymentCovers,
  readTold,
  stillToPayMinor,
  type TellCant,
  type TellNames,
  type Told,
  timeIn,
} from "../money";
import { api } from "./api";
import type { CommitmentActions } from "./commitment-actions";
import type { Ready } from "./data";
import { newId } from "./id";
import { lastPlace } from "./last-place";
import type { PeopleActions } from "./People";
import type { SavingsActions } from "./Savings";
import { dayName, toText } from "./SpendSheet";
import type { SpendActions, SpendDraft } from "./spend-actions";

/** What a spend card's Change opens: the spend sheet with the entry filled in. */
export type SpendPrefill = Partial<
  Pick<SpendDraft, "spentOn" | "note" | "potId" | "cardId" | "placeId" | "oneOff">
> & {
  /** The amount as typed (the form reads it in the spend's currency). */
  amountText?: string;
};

/** The user's own names, as the rules and the fallback's check read them (SAB-121). */
export function namesOf(data: Ready, today: string): TellNames {
  const own = <T extends { id: string; name: string; currency: string; archived: boolean }>(l: T[]) =>
    l.filter((x) => !x.archived).map(({ id, name, currency }) => ({ id, name, currency }));
  return {
    today,
    cycleStartedOn: data.cycle.startedOn,
    spendingCurrency: data.settings.spendingCurrency,
    salaryCurrency: data.settings.salaryCurrency,
    pots: own(data.pots),
    places: own(data.places),
    cards: own(data.cards),
    people: data.people
      .filter((p) => p.direction === "lent" && p.settledOn === null)
      .map((p) => ({ id: p.id, name: p.personName, currency: p.currency })),
    bills: data.commitments
      .filter((c) => c.state === "open" && ["bill", "card_bill", "plan_payment"].includes(c.kind))
      .map((c) => ({ id: c.id, name: c.name, currency: c.currency, cardId: c.cardId })),
  };
}

/** Things a sentence can't do yet (SAB-120): where each is done instead. */
const CANT: Record<TellCant, { text: string; href: string; link: string }> = {
  salary: { text: "Salary goes in on its own page.", href: "#SalaryDay", link: "Open Salary day" },
  savings: {
    text: "Moving money to or from savings has its own page.",
    href: "#SavingsMove",
    link: "Open Move savings",
  },
  dollars: { text: "Changing money has its own page.", href: "#ChangeDollars", link: "Open Change money" },
  edit: { text: "To change or delete an entry, tap it in its list.", href: "#Spends", link: "Open Spends" },
};

type Read =
  | { state: "idle" }
  | { state: "reading" }
  | { state: "cards"; entries: Told[]; from: "rules" | "ai" }
  | { state: "cant"; cant: TellCant }
  | { state: "unread"; why: "offline" | "limit" | "no_ai" | "unread"; amount: string | null };

const UNREAD: Record<Extract<Read, { state: "unread" }>["why"], string> = {
  offline: "I couldn't read that, and the backup reader needs a connection.",
  limit: "I couldn't read that, and today's free backup reading is used up.",
  no_ai: "I couldn't read that.",
  unread: "I couldn't read that.",
};

/**
 * Tell it (SAB-120/121): one or two lines in plain words become entries to confirm.
 * The rules read it on the phone; what they can't read goes to the backup reader on
 * the server (a small model, free daily limit). Each entry shows as a card: Save,
 * or Change to open its usual form. Nothing is saved before Save.
 */
export function TellIt({
  data,
  today,
  offline,
  spends,
  commitments,
  savings,
  people,
  onSpendForm,
  onClose,
}: {
  data: Ready;
  today: string;
  offline: boolean;
  spends: SpendActions;
  commitments: CommitmentActions;
  savings: SavingsActions;
  people: PeopleActions;
  /** Opens the spend sheet with these fields (Change, or the form when nothing could be read). */
  onSpendForm: (p: SpendPrefill) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [read, setRead] = useState<Read>({ state: "idle" });
  const [saved, setSaved] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const names = namesOf(data, today);
  const nameOf = (list: { id: string; name: string }[], id: string | null) =>
    list.find((x) => x.id === id)?.name;

  const readIt = async () => {
    setSaved(new Set());
    const r = readTold(text, names);
    if ("entries" in r) return setRead({ state: "cards", entries: r.entries, from: "rules" });
    if ("cant" in r) return setRead({ state: "cant", cant: r.cant });
    if (offline) return setRead({ state: "unread", why: "offline", amount: r.amount });
    setRead({ state: "reading" });
    const res = await api.api["tell-it"]
      .$post({ json: { text: text.trim().slice(0, 300) } })
      .catch(() => null);
    if (res?.ok) {
      const body = (await res.json()) as { entries: Told[] };
      return setRead({ state: "cards", entries: body.entries, from: "ai" });
    }
    const err = res ? ((await res.json().catch(() => null)) as { error?: string } | null)?.error : null;
    const why = err === "limit" || err === "no_ai" ? err : "unread";
    setRead({ state: "unread", why, amount: r.amount });
  };

  /** Saves one entry through the same actions as its own form; true when it saved. */
  const save = async (e: Told): Promise<boolean> => {
    const minor = e.amountMinor ?? 0;
    switch (e.kind) {
      case "spend": {
        const cardId = e.cardId;
        const placeId = cardId ? null : (e.placeId ?? lastPlace(data.places, e.currency));
        return spends.add(newId(), e.currency, {
          spentOn: e.on,
          spentAt: e.on === today ? timeIn(data.settings.homeTimeZone, Date.now()) : null,
          amountMinor: minor,
          note: e.note,
          potId: e.potId,
          cardId,
          placeId,
          oneOff: e.oneOff,
          toFinish: e.amountMinor === null,
        });
      }
      case "payment": {
        const c = data.commitments.find((x) => x.id === e.commitmentId);
        if (!c || e.amountMinor === null) return false;
        const covers = paymentCovers(minor, e.currency, c.currency, {
          spendingCurrency: data.settings.spendingCurrency,
          countingRate: data.settings.countingRate,
        });
        const placeId = e.placeId ?? (c.cardId ? lastPlace(data.places, e.currency) : null);
        return commitments.pay(
          c,
          newId(),
          { amountMinor: minor, paidOn: e.on, currency: e.currency, placeId },
          covers >= stillToPayMinor(c),
        );
      }
      case "income":
        return savings.addIncome(
          "extra",
          minor,
          0,
          e.currency,
          e.placeId ?? lastPlace(data.places, e.currency, "in"),
          e.note,
          e.on,
        );
      case "lent":
      case "borrowed":
        return people.add({
          direction: e.kind,
          personName: e.personName,
          currency: e.currency,
          amountMinor: minor,
          toSavingsMinor: 0,
          payback: null,
          placeId: e.placeId ?? lastPlace(data.places, e.currency, e.kind === "lent" ? "out" : "in"),
        });
      case "gotBack": {
        const p = data.people.find((x) => x.id === e.personId);
        if (!p) return false;
        return people.gotBack(p, minor, 0, e.placeId ?? lastPlace(data.places, e.currency, "in"));
      }
    }
  };

  const saveAt = async (indexes: number[]) => {
    if (read.state !== "cards") return;
    setBusy(true);
    const done = new Set(saved);
    for (const i of indexes) {
      const e = read.entries[i];
      if (e && !done.has(i) && (await save(e))) done.add(i);
    }
    setSaved(done);
    setBusy(false);
    if (done.size === read.entries.length) onClose();
  };

  /** Change: the entry's own form, filled in where the form can take it. */
  const change = (e: Told) => {
    if (e.kind === "spend")
      return onSpendForm({
        spentOn: e.on,
        amountText: e.amountMinor === null ? undefined : toText(e.amountMinor, e.currency),
        note: e.note,
        potId: e.potId,
        cardId: e.cardId,
        placeId: e.placeId ?? undefined,
        oneOff: e.oneOff,
      });
    onClose();
    location.hash =
      e.kind === "payment"
        ? `#Pay/${e.commitmentId}`
        : e.kind === "income"
          ? "#AddIncome"
          : e.kind === "gotBack"
            ? `#Person/${e.personId}`
            : "#Lend";
  };

  const unsure = (e: Told, field: string) => (e.unsure.includes(field) ? " ?" : "");
  const lines = (e: Told): { title: string; detail: string[] } => {
    const amount = e.amountMinor === null ? "No amount yet" : formatMoney(e.amountMinor, e.currency);
    const day = `${dayName(e.on, today)}${unsure(e, "on")}`;
    const place = nameOf(names.places, e.placeId);
    switch (e.kind) {
      case "spend": {
        const card = nameOf(names.cards, e.cardId);
        return {
          title: `Spend · ${nameOf(names.pots, e.potId) ?? "Free money"}${unsure(e, "potId")}`,
          detail: [
            amount,
            day,
            card ? `On ${card}${unsure(e, "cardId")}` : place ? `From ${place}` : "From your usual place",
            ...(e.note ? [e.note] : []),
            ...(e.oneOff ? ["One-off"] : []),
            ...(e.amountMinor === null ? ["Saved as a spend to finish"] : []),
          ],
        };
      }
      case "payment":
        return {
          title: `Payment · ${nameOf(names.bills, e.commitmentId) ?? "?"}`,
          detail: [amount, day, ...(place ? [`From ${place}`] : [])],
        };
      case "income":
        return {
          title: `Extra income${unsure(e, "kind")}`,
          detail: [
            amount,
            day,
            place ? `Into ${place}` : "Into your usual place",
            ...(e.note ? [e.note] : []),
          ],
        };
      case "lent":
        return {
          title: `Lent to ${e.personName}`,
          detail: [amount, "Today", ...(place ? [`From ${place}`] : [])],
        };
      case "borrowed":
        return {
          title: `Borrowed from ${e.personName}`,
          detail: [amount, "Today", ...(place ? [`Into ${place}`] : [])],
        };
      case "gotBack":
        return {
          title: `Got back from ${nameOf(names.people, e.personId) ?? "?"}`,
          detail: [amount, "Today", ...(place ? [`Into ${place}`] : [])],
        };
    }
  };

  const open = read.state === "cards" ? read.entries.map((_, i) => i).filter((i) => !saved.has(i)) : [];
  // A payment with no amount can only be saved from its own page.
  const canSave = (e: Told) => !(e.kind === "payment" && e.amountMinor === null);
  const formFor = (amount: string | null) => onSpendForm({ amountText: amount ?? undefined });

  return (
    <div className="sheet-back" onClick={onClose} onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <section
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tell-h"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <div className="row">
          <h2 id="tell-h" className="grow">
            Tell it
          </h2>
          <button type="button" className="btn ghost" onClick={onClose}>
            Close
          </button>
        </div>
        <label className="field">
          <span className="sr">What happened</span>
          <textarea
            autoFocus
            rows={3}
            maxLength={300}
            value={text}
            placeholder={"lunch 900 from wallet\nkasun paid me 2,000"}
            onChange={(e) => {
              setText(e.target.value);
              if (read.state !== "reading") setRead({ state: "idle" });
            }}
          />
        </label>
        <p className="tiny mute">
          One thing a line. Spends, bill payments, extra income, money lent, borrowed or got back.
        </p>
        {read.state !== "cards" && (
          <button
            type="button"
            className="btn pri grow"
            disabled={!text.trim() || read.state === "reading"}
            onClick={readIt}
          >
            {read.state === "reading" ? "Reading…" : "Read it"}
          </button>
        )}

        {read.state === "cant" && (
          <div className="card" role="status">
            <p>I can't do that from a sentence yet. {CANT[read.cant].text}</p>
            <a className="btn" href={CANT[read.cant].href} onClick={onClose}>
              {CANT[read.cant].link}
            </a>
          </div>
        )}
        {read.state === "unread" && (
          <div className="card" role="status">
            <p>{UNREAD[read.why]} Try one thing a line, or fill in the form.</p>
            <button type="button" className="btn" onClick={() => formFor(read.amount)}>
              Open the spend form
            </button>
          </div>
        )}

        {read.state === "cards" &&
          read.entries.map((e, i) => {
            const { title, detail } = lines(e);
            return (
              <div key={i} className="card tell" aria-label={title}>
                <div className="row">
                  <strong className="grow">{title}</strong>
                  {read.from === "ai" && <span className="tiny mute">read by the backup reader</span>}
                </div>
                <p className="small mute">{detail.join(" · ")}</p>
                {saved.has(i) ? (
                  <p className="small">Saved</p>
                ) : (
                  <div className="row">
                    {canSave(e) && (
                      <button type="button" className="btn pri" disabled={busy} onClick={() => saveAt([i])}>
                        Save
                      </button>
                    )}
                    <button type="button" className="btn" disabled={busy} onClick={() => change(e)}>
                      Change
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        {read.state === "cards" && open.length > 1 && open.every((i) => canSave(read.entries[i] as Told)) && (
          <button type="button" className="btn pri grow" disabled={busy} onClick={() => saveAt(open)}>
            {open.length === 2 ? "Save both" : `Save all ${open.length}`}
          </button>
        )}
      </section>
    </div>
  );
}
