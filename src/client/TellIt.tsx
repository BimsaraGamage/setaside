import { useRef, useState } from "react";
import {
  addDays,
  formatMoney,
  notEnteredIncomes,
  paymentCovers,
  readTold,
  readToldBank,
  stillToPayMinor,
  type TellCant,
  type TellNames,
  type Told,
  timeIn,
} from "../money";
import { api } from "./api";
import type { CommitmentActions } from "./commitment-actions";
import type { Ready, Spend } from "./data";
import { restMinor } from "./FromGoal";
import { newId } from "./id";
import { lastPlace } from "./last-place";
import { Envelope, paperOf } from "./Paper";
import type { PeopleActions } from "./People";
import type { PlaceActions } from "./Places";
import type { PotActions } from "./pot-actions";
import type { SavingsActions } from "./Savings";
import { dayName, toText } from "./SpendSheet";
import { draftOf, type SpendActions, type SpendDraft } from "./spend-actions";
import { trail } from "./trail";

/**
 * What Tell it could not read, or read wrong (Change tapped), goes in as feedback by itself (SAB-127), so the
 * feedback job files it and builds the missing reading. Best effort: nothing waits on it, a failure is dropped.
 */
export function reportTellMiss(text: string, what: string): void {
  void api.api.feedback
    .$post({
      json: {
        id: newId(),
        kind: "problem",
        // Amounts, account and card digits never leave the phone: each digit is sent as 9 (the shape is enough).
        text: `Tell it: ${what}\n"${text.trim().slice(0, 300).replace(/\d/g, "9")}"`,
        context: {
          from: "tell-it",
          version: __APP_VERSION__,
          sentAt: new Date().toISOString(),
        },
        trail: trail(),
      },
    })
    .catch(() => null);
}

/** What a spend card's Change opens: the spend sheet with the entry filled in. */
export type SpendPrefill = Partial<
  Pick<SpendDraft, "spentOn" | "note" | "potId" | "cardId" | "placeId" | "oneOff">
> & {
  /** The amount as typed (the form reads it in the spend's currency). */
  amountText?: string;
  /** The spend's own id (a bank message to add, SAB-119): saved once, however often it is added. */
  id?: string;
  /** The time of day it was spent, "HH:MM" (a bank message's time). */
  spentAt?: string | null;
};

/** The user's own names, as the rules and the fallback's check read them (SAB-121). */
export function namesOf(data: Ready, today: string): TellNames {
  const own = <T extends { id: string; name: string; currency: string; archived: boolean }>(l: T[]) =>
    l.filter((x) => !x.archived).map(({ id, name, currency }) => ({ id, name, currency }));
  const personOf = (id: string | null) => data.people.find((p) => p.id === id);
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
    owed: data.people
      .filter((p) => p.direction === "borrowed" && p.settledOn === null)
      .map((p) => ({ id: p.id, name: p.personName, currency: p.currency })),
    paybacks: data.commitments.flatMap((c) => {
      const who = c.kind === "person_payback" && c.state === "open" && personOf(c.personDebtId);
      return who
        ? [
            {
              id: c.id,
              name: who.personName,
              currency: c.currency,
              dueOn: c.dueOn,
              leftMinor: stillToPayMinor(c),
            },
          ]
        : [];
    }),
    spends: [...data.spends]
      .sort((a, b) => `${b.spentOn} ${b.spentAt ?? ""}`.localeCompare(`${a.spentOn} ${a.spentAt ?? ""}`))
      .flatMap((s) =>
        // A split's share changes on its split bill.
        s.note && !s.splitId
          ? [{ id: s.id, name: s.note, currency: s.currency, amountMinor: s.amountMinor, on: s.spentOn }]
          : [],
      ),
  };
}

/** "today", "tomorrow", or the date. */
const dueName = (day: string, today: string) =>
  day === today ? "today" : day === addDays(today, 1) ? "tomorrow" : dayName(day, today);

/** Things a sentence can't do yet (SAB-120): where each is done instead. */
const CANT: Record<TellCant, { text: string; href: string; link: string }> = {
  salary: { text: "Salary goes in on its own page.", href: "#SalaryDay", link: "Open Salary day" },
  savings: {
    text: "Moving money to or from savings has its own page.",
    href: "#SavingsMove",
    link: "Open Move savings",
  },
  dollars: { text: "Changing money has its own page.", href: "#ChangeDollars", link: "Open Change money" },
  edit: {
    text: "To change or delete an entry, tap it in its list.",
    href: "#Spends",
    link: "Open Spends",
  },
  payback: {
    text: "No pay back is set aside for them this cycle. Add it on their page, then pay it.",
    href: "#People",
    link: "Open People",
  },
};

type Read =
  | { state: "idle" }
  | { state: "cards"; entries: Told[] }
  | { state: "cant"; cant: TellCant }
  | { state: "unread"; amount: string | null };

/**
 * Tell it (SAB-120/121): one or two lines in plain words become entries to confirm.
 * Rules read it on the phone, offline too, at no cost; what they can't read opens the
 * form instead of guessing. Each entry shows as a card: Save, or Change to open its
 * usual form. Nothing is saved before Save.
 */
export function TellIt({
  data,
  today,
  spends,
  commitments,
  savings,
  people,
  places,
  pots,
  onSpendForm,
  onSpend,
  onClose,
}: {
  data: Ready;
  today: string;
  spends: SpendActions;
  commitments: CommitmentActions;
  savings: SavingsActions;
  people: PeopleActions;
  places: PlaceActions;
  pots: PotActions;
  /** Opens the spend sheet with these fields (Change, or the form when nothing could be read). */
  onSpendForm: (p: SpendPrefill) => void;
  /** Opens a spend entered already (Change on a new amount). */
  onSpend: (s: Spend) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [read, setRead] = useState<Read>({ state: "idle" });
  const [saved, setSaved] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  // Each text is reported once, however often it is read again.
  const reported = useRef(new Set<string>());
  const report = (what: string) => {
    const key = `${what}|${text.trim()}`;
    if (reported.current.has(key)) return;
    reported.current.add(key);
    reportTellMiss(text, what);
  };
  const names = namesOf(data, today);
  const spendOf = (id: string) => data.spends.find((s) => s.id === id);
  const nameOf = (list: { id: string; name: string }[], id: string | null) =>
    list.find((x) => x.id === id)?.name;

  const readIt = () => {
    setSaved(new Set());
    // A bank message pasted in (SAB-123): its own reader, an ATM one becomes Move money.
    const bank = readToldBank(text, names);
    if (bank) return setRead({ state: "cards", entries: bank });
    const r = readTold(text, names);
    if ("entries" in r) return setRead({ state: "cards", entries: r.entries });
    if ("cant" in r) {
      // A pay back to add first is no gap in the reading.
      if (r.cant !== "payback") report(`couldn't do this from a sentence (${r.cant})`);
      return setRead({ state: "cant", cant: r.cant });
    }
    report("couldn't read this");
    setRead({ state: "unread", amount: r.amount });
  };

  /** Money counted already that an income may be (SAB-129): its card asks. */
  const countedFor = (e: Told) => (e.kind === "income" ? notEnteredIncomes(data.incomes, e.currency) : []);

  /** Saves one entry through the same actions as its own form; true when it saved. */
  const save = async (e: Told, isCounted = false): Promise<boolean> => {
    const minor = e.amountMinor ?? 0;
    switch (e.kind) {
      case "spend": {
        const cardId = e.cardId;
        const placeId = cardId ? null : (e.placeId ?? lastPlace(data.places, e.currency));
        return spends.add(newId(), e.currency, {
          spentOn: e.on,
          spentAt: e.at ?? (e.on === today ? timeIn(data.settings.homeTimeZone, Date.now()) : null),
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
        const placeId = e.placeId ?? (c.cardId || c.personDebtId ? lastPlace(data.places, e.currency) : null);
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
          isCounted ? null : (e.placeId ?? lastPlace(data.places, e.currency, "in")),
          e.note,
          e.on,
          isCounted ? countedFor(e) : [],
        );
      case "lent":
      case "borrowed":
        return people.add({
          direction: e.kind,
          personName: e.personName,
          currency: e.currency,
          amountMinor: minor,
          toSavingsMinor: 0,
          payback: e.kind === "borrowed" && e.dueOn ? { plannedMinor: minor, dueOn: e.dueOn } : null,
          backBy: e.kind === "lent" ? (e.dueOn ?? null) : undefined,
          placeId: e.placeId ?? lastPlace(data.places, e.currency, e.kind === "lent" ? "out" : "in"),
        });
      case "move": {
        const from = data.places.find((x) => x.id === e.placeId);
        const to = data.places.find((x) => x.id === e.toPlaceId);
        if (!from || !to || e.amountMinor === null) return false;
        return places.move(from, to, minor);
      }
      case "gotBack": {
        const p = data.people.find((x) => x.id === e.personId);
        if (!p) return false;
        return people.gotBack(p, minor, 0, e.placeId ?? lastPlace(data.places, e.currency, "in"));
      }
      case "pot": {
        if (e.potId === null)
          return pots.add(newId(), {
            name: e.potName,
            usualAmountMinor: minor,
            amountMinor: minor,
            currency: e.currency,
          });
        const p = data.pots.find((x) => x.id === e.potId);
        if (!p) return false;
        return pots.change(p, {
          name: p.name,
          usualAmountMinor: p.usualAmountMinor,
          amountMinor: potAfter(e),
        });
      }
      case "savings":
        return savings.move(e.direction, minor, e.currency, e.placeId);
      case "edit": {
        const old = spendOf(e.spendId);
        if (!old) return false;
        return spends.change(old, old.currency, { ...draftOf(old), amountMinor: minor });
      }
    }
  };

  const saveAt = async (indexes: number[], isCounted = false) => {
    if (read.state !== "cards") return;
    setBusy(true);
    const done = new Set(saved);
    for (const i of indexes) {
      const e = read.entries[i];
      if (e && !done.has(i) && (await save(e, isCounted))) done.add(i);
    }
    setSaved(done);
    setBusy(false);
    if (done.size === read.entries.length) onClose();
  };

  /** This cycle's amount of the pot once the entry is saved. */
  const potAfter = (e: Extract<Told, { kind: "pot" }>) => {
    const now = data.pots.find((x) => x.id === e.potId)?.amountMinor ?? 0;
    return e.mode === "add" ? now + (e.amountMinor ?? 0) : (e.amountMinor ?? 0);
  };

  /** Change: the entry's own form, filled in where the form can take it. */
  const change = (e: Told) => {
    report(`read it wrong, Change tapped (read as: ${lines(e).title})`);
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
    // Which spend was meant: open it, or the list when several fit.
    if (e.kind === "edit") {
      const old = spendOf(e.spendId);
      onClose();
      if (old && e.more === 0) onSpend(old);
      else location.hash = "#Spends";
      return;
    }
    onClose();
    location.hash =
      e.kind === "pot"
        ? e.potId
          ? `#Pot/${e.potId}`
          : `#Pot/new/${encodeURIComponent(e.potName)}`
        : e.kind === "savings"
          ? `#SavingsMove/${e.direction}`
          : e.kind === "move"
            ? "#Places"
            : e.kind === "payment"
              ? `#Pay/${e.commitmentId}`
              : e.kind === "income"
                ? "#AddIncome"
                : e.kind === "gotBack"
                  ? `#Person/${e.personId}`
                  : "#Lend";
  };

  const unsure = (e: Told, field: string) => (e.unsure.includes(field) ? " ?" : "");
  /** The day to give it back (SAB-183): borrowed, that much is set aside for it; "?" when no day was read. */
  const giveBack = (e: Extract<Told, { kind: "lent" | "borrowed" }>) =>
    e.dueOn
      ? [`${e.kind === "borrowed" ? "Pay back" : "Back by"} ${dueName(e.dueOn, today)}`]
      : e.unsure.includes("dueOn")
        ? ["Day to give it back not read ?"]
        : [];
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
            card
              ? `On ${card}${unsure(e, "cardId")}`
              : place
                ? `From ${place}${unsure(e, "placeId")}`
                : `From your usual place${unsure(e, "placeId")}`,
            ...(e.note ? [e.note] : []),
            ...(e.oneOff ? ["One-off"] : []),
            ...(e.amountMinor === null ? ["Saved as a spend to finish"] : []),
          ],
        };
      }
      case "payment": {
        const back = names.paybacks?.find((p) => p.id === e.commitmentId);
        return {
          title: back ? `Pay back · ${back.name}` : `Payment · ${nameOf(names.bills, e.commitmentId) ?? "?"}`,
          detail: [
            `${amount}${unsure(e, "amountMinor")}`,
            day,
            ...(place ? [`From ${place}`] : back ? ["From your usual place"] : []),
            ...(back && e.unsure.includes("amountMinor") ? ["All that is left to pay back"] : []),
          ],
        };
      }
      case "edit": {
        const old = spendOf(e.spendId);
        return {
          title: `Change · ${old?.note ?? "?"}${unsure(e, "spendId")}`,
          detail: [
            amount,
            `Was ${formatMoney(old?.amountMinor ?? 0, e.currency)}`,
            day,
            ...(e.more ? [`${e.more} more fit${e.more === 1 ? "s" : ""}: this is the newest`] : []),
          ],
        };
      }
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
          detail: [amount, "Today", ...(place ? [`From ${place}`] : []), ...giveBack(e)],
        };
      case "borrowed":
        return {
          title: `Borrowed from ${e.personName}`,
          detail: [amount, "Today", ...(place ? [`Into ${place}`] : []), ...giveBack(e)],
        };
      case "pot": {
        const was = data.pots.find((x) => x.id === e.potId)?.amountMinor ?? null;
        return {
          title: e.potId ? `Pot · ${e.potName}` : `New pot · ${e.potName}`,
          detail: [
            e.mode === "add" ? `Add ${amount}` : `${amount} this cycle`,
            ...(e.potId
              ? [
                  `Was ${formatMoney(was ?? 0, e.currency)}, now ${formatMoney(potAfter(e), e.currency)}`,
                  "Usual amount stays",
                ]
              : ["Also its usual amount"]),
          ],
        };
      }
      case "savings":
        return {
          title: e.direction === "put_in" ? "Put in savings" : "Take out of savings",
          detail: [amount, ...(place ? [`${e.direction === "put_in" ? "Into" : "From"} ${place}`] : [])],
        };
      case "move":
        return {
          title: "Move money",
          detail: [
            amount,
            `From ${place ?? "?"}`,
            `Into ${nameOf(names.places, e.toPlaceId) ?? "? pick on Where my money is"}`,
          ],
        };
      case "gotBack":
        return {
          title: `Got back from ${nameOf(names.people, e.personId) ?? "?"}`,
          detail: [amount, "Today", ...(place ? [`Into ${place}`] : [])],
        };
    }
  };

  const open = read.state === "cards" ? read.entries.map((_, i) => i).filter((i) => !saved.has(i)) : [];
  /** A take-out past what is in no goal (SAB-134): which goal it comes from is asked on Take out. */
  const asksGoal = (e: Told) =>
    e.kind === "savings" && e.direction === "take_out" && restMinor(data, e.currency, e.amountMinor ?? 0) > 0;
  // A payment with no amount can only be saved from its own page.
  const canSave = (e: Told) =>
    !(e.kind === "payment" && e.amountMinor === null) &&
    !(e.kind === "move" && (!e.placeId || !e.toPlaceId)) &&
    !asksGoal(e);
  const formFor = (amount: string | null) => onSpendForm({ amountText: amount ?? undefined });

  return (
    <div className="sheet-back" onClick={onClose} onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <section
        className="sheet tell-sheet"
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
          <button type="button" className="btn ghost shut" aria-label="Close" onClick={onClose}>
            ✕
          </button>
        </div>
        <Envelope
          paper="plum"
          size="hero"
          note={
            <label className="field">
              <span className="sr">What happened</span>
              <textarea
                autoFocus
                rows={3}
                maxLength={300}
                value={text}
                placeholder={"lunch 900 from wallet\nfelix paid me 2,000"}
                onChange={(e) => {
                  setText(e.target.value);
                  setRead({ state: "idle" });
                }}
              />
            </label>
          }
        >
          <p className="tiny">
            Spends, bill payments, extra income, money lent, borrowed, got back or paid back, pots ("8000 for
            fuel this month"), moves between your places, savings, a new amount ("change lunch to 950"). Or
            paste a bank message.
          </p>
          {read.state !== "cards" && (
            <button type="button" className="btn pri grow" disabled={!text.trim()} onClick={readIt}>
              Read it
            </button>
          )}
        </Envelope>

        {read.state === "cant" && (
          <div className="card" role="status">
            <p>
              {read.cant !== "payback" && "I can't do that from a sentence yet. "}
              {CANT[read.cant].text}
            </p>
            {read.cant !== "payback" && <p className="tiny mute">Sent to be fixed: see Your feedback.</p>}
            <a className="btn link" href={CANT[read.cant].href} onClick={onClose}>
              {CANT[read.cant].link}
            </a>
          </div>
        )}
        {read.state === "unread" && (
          <div className="card" role="status">
            <p>I couldn't read that. Try one thing a line, or fill in the form.</p>
            <p className="tiny mute">Sent to be fixed: see Your feedback.</p>
            <button type="button" className="btn" onClick={() => formFor(read.amount)}>
              Open the spend form
            </button>
          </div>
        )}

        {read.state === "cards" && (
          <div className="told">
            {read.entries.map((e, i) => {
              const { title, detail } = lines(e);
              const [amount, ...rest] = detail;
              const countedMinor = countedFor(e).reduce((n, x) => n + x.amountMinor, 0);
              return (
                <div
                  key={i}
                  className={`env-row paper ${paperOf("potId" in e ? (nameOf(names.pots, e.potId) ?? title) : title)}`}
                  aria-label={title}
                >
                  <strong>{title}</strong>
                  <b className="lg">{amount}</b>
                  {rest.length > 0 && <p className="small">{rest.join(" · ")}</p>}
                  {asksGoal(e) && !saved.has(i) && (
                    <p className="small">Part of this is a goal's money. Tap Change to pick the goal.</p>
                  )}
                  {countedMinor > 0 && !saved.has(i) && (
                    <p className="small">
                      Is this the {formatMoney(countedMinor, e.currency)} counted already as money not
                      entered?
                    </p>
                  )}
                  {saved.has(i) ? (
                    <p className="small">Saved</p>
                  ) : (
                    <div className="row">
                      {canSave(e) && (
                        <button type="button" className="btn pri" disabled={busy} onClick={() => saveAt([i])}>
                          {countedMinor > 0 ? "No, new money: save" : "Save"}
                        </button>
                      )}
                      {countedMinor > 0 && (
                        <button
                          type="button"
                          className="btn pri"
                          disabled={busy}
                          onClick={() => saveAt([i], true)}
                        >
                          Yes, the same: save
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
          </div>
        )}
        {read.state === "cards" &&
          open.length > 1 &&
          open.every(
            (i) => canSave(read.entries[i] as Told) && !countedFor(read.entries[i] as Told).length,
          ) && (
            <button type="button" className="btn pri grow" disabled={busy} onClick={() => saveAt(open)}>
              {open.length === 2 ? "Save both" : `Save all ${open.length}`}
            </button>
          )}
      </section>
    </div>
  );
}
