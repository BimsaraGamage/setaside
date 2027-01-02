import { useRef, useState } from "react";
import {
  addDays,
  checkTold,
  formatMoney,
  type MoveIn,
  notEnteredIncomes,
  paymentCovers,
  sameMoney,
  stillToPayMinor,
  type TellNames,
  type Told,
  timeIn,
} from "../money";
import { entryIds } from "../money/entered";
import { type CardNames, type HelperCard, toldOfCard } from "../money/helper-card";
import { api } from "./api";
import type { CommitmentActions } from "./commitment-actions";
import type { Ready, Spend } from "./data";
import { restMinor } from "./FromGoal";
import { newId } from "./id";
import { lastPlace } from "./last-place";
import { useMoves } from "./moves";
import { paperOf } from "./Paper";
import type { PeopleActions } from "./People";
import type { PlaceActions } from "./Places";
import type { PotActions } from "./pot-actions";
import type { SavingsActions } from "./Savings";
import { dayName, PotsLine, toText } from "./SpendSheet";
import { draftOf, type SpendActions, type SpendDraft } from "./spend-actions";
import type { Toaster } from "./toast";
import { trail } from "./trail";

/**
 * The cards Tell it shows (SAB-120, SAB-189): entries read by the phone's own rules or by the laptop, how each
 * looks, saves and opens its own form. Drawn in this one place.
 */

/** Sends what Tell it could not read or read wrong as feedback (SAB-127); true when it went. */
export async function sendTellMiss(text: string, what: string, id = newId()): Promise<boolean> {
  // Amounts, account and card digits never leave the phone: each digit is sent as 9 (the shape is enough).
  const hide = (s: string) => s.replace(/\p{Nd}/gu, "9");
  const res = await api.api.feedback
    .$post({
      json: {
        id,
        kind: "problem",
        text: `Tell it: ${hide(what)}\n"${hide(text.trim().slice(0, 1000))}"`,
        context: { from: "tell-it", version: __APP_VERSION__, sentAt: new Date().toISOString() },
        trail: trail(),
      },
    })
    .catch(() => null);
  return !!res?.ok;
}

/** What a spend card's Change opens: the spend sheet with the entry filled in. */
export type SpendPrefill = Partial<
  Pick<
    SpendDraft,
    "spentOn" | "note" | "potId" | "cardId" | "placeId" | "oneOff" | "bankLeftMinor" | "bankLeftAt"
  >
> & {
  /** The amount as typed (the form reads it in the spend's currency). */
  amountText?: string;
  /** The spend's own id (a bank message to add, SAB-119): saved once, however often it is added. */
  id?: string;
  /** The laptop's ask that id is a card of (SAB-189). */
  askId?: string;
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

/** What a laptop card needs to become an entry. */
export const cardNamesOf = (data: Ready): CardNames => {
  const back = data.commitments.filter((c) => c.kind === "person_payback" && c.state === "open");
  return {
    pots: data.pots,
    paybackOf: (id) => back.find((c) => c.personDebtId === id)?.id ?? null,
    personOfPayback: (id) => back.find((c) => c.id === id)?.personDebtId ?? null,
  };
};

export interface TellActions {
  spends: SpendActions;
  commitments: CommitmentActions;
  savings: SavingsActions;
  people: PeopleActions;
  places: PlaceActions;
  pots: PotActions;
  /** Several saves with one toast and one Undo. */
  together: Toaster["together"];
}

/** One card: an entry, the ids it saves under, and for the laptop's what it said of it. */
export interface ToldItem {
  id: string;
  otherId: string;
  /** Null: the laptop's card misses something, only its own page can enter it. */
  told: Told | null;
  /** The laptop's card. */
  card?: HelperCard;
  /** A spend said with no pot, as it was read: its card offers the pots (SAB-215). */
  read?: Told;
}

/** Pots tapped on cards, by the card's id; null is Free money. */
export type PotPicks = Record<string, string | null>;

/** The pots a spend can go to: in use, in its currency. */
const potsFor = (e: Told, data: Ready) => data.pots.filter((p) => !p.archived && p.currency === e.currency);

/** A spend said with no pot, in the pot tapped on its card; once it is in, in the one it was saved in. */
export function withPot(item: ToldItem, picks: PotPicks, data: Ready): ToldItem {
  const e = item.told;
  if (e?.kind !== "spend" || e.potId) return item;
  const saved = data.spends.find((s) => s.id === item.id);
  const picked = saved ? saved.potId : picks[item.id];
  if (picked === undefined) return { ...item, read: e };
  // A pot stopped since the tap is no choice any more.
  const potId = saved || potsFor(e, data).some((p) => p.id === picked) ? picked : null;
  return { ...item, read: e, told: { ...e, potId, unsure: e.unsure.filter((f) => f !== "potId") } };
}

/** The card as it was read, without the pot tapped on it. */
export const asRead = (item: ToldItem): ToldItem => (item.read ? { ...item, told: item.read } : item);

export const itemOfCard = (card: HelperCard, names: CardNames): ToldItem => ({
  id: card.id,
  otherId: card.otherId,
  told: toldOfCard(card, names),
  card,
});

/** "today", "tomorrow", or the date. */
const dueName = (day: string, today: string) =>
  day === today ? "today" : day === addDays(today, 1) ? "tomorrow" : dayName(day, today);

const nameOf = (list: { id: string; name: string }[], id: string | null) =>
  list.find((x) => x.id === id)?.name;

/** Money counted already that an income may be (SAB-129): its card asks. */
const countedFor = (e: Told, data: Ready) =>
  e.kind === "income" ? notEnteredIncomes(data.incomes, e.currency) : [];

/** This cycle's amount of the pot once the entry is saved, from what it holds now. */
const potAfter = (e: Extract<Told, { kind: "pot" }>, nowMinor: number) =>
  e.mode === "add" ? nowMinor + (e.amountMinor ?? 0) : (e.amountMinor ?? 0);

/** A take-out past what is in no goal (SAB-134): which goal it comes from is asked on Take out. */
const asksGoal = (e: Told, data: Ready) =>
  e.kind === "savings" && e.direction === "take_out" && restMinor(data, e.currency, e.amountMinor ?? 0) > 0;

/** Whether a card can be saved as it is. */
function canSave({ told: e, card }: ToldItem, data: Ready, today: string): boolean {
  if (!e) return false;
  // Only a spend can be saved with no amount, as one to finish.
  if (e.amountMinor === null && e.kind !== "spend") return false;
  if (e.kind === "move" && (!e.placeId || !e.toPlaceId)) return false;
  if (asksGoal(e, data)) return false;
  if (!card) return true;
  // The laptop's cards pass the same check the rules' entries do. A spend with no note can be changed too.
  const spend = e.kind === "edit" && data.spends.find((s) => s.id === e.spendId);
  if (e.kind === "edit") return !!spend && !spend.splitId && spend.currency === e.currency;
  return checkTold(e, namesOf(data, today)).length === 0;
}

/** Saves one entry through the same actions as its own form, under the card's ids; true when it saved. */
async function saveTold(
  e: Told,
  ids: { id: string; otherId: string },
  {
    data,
    today,
    actions,
    isCounted = false,
    potsNow,
  }: {
    data: Ready;
    today: string;
    actions: TellActions;
    isCounted?: boolean;
    /** Pots changed by an earlier card of the same Save all. */
    potsNow: Map<string, number>;
  },
): Promise<boolean> {
  const minor = e.amountMinor ?? 0;
  const { spends, commitments, savings, people, places, pots } = actions;
  /** The place said, none when he said no place (SAB-219), else the one used last. */
  const placeOr = (way: "in" | "out" = "out") =>
    e.noPlace ? null : (e.placeId ?? lastPlace(data.places, e.currency, way));
  switch (e.kind) {
    case "spend": {
      const cardId = e.cardId;
      const placeId = cardId ? null : placeOr();
      return spends.add(ids.id, e.currency, {
        spentOn: e.on,
        spentAt: e.at ?? (e.on === today ? timeIn(data.settings.homeTimeZone, Date.now()) : null),
        amountMinor: minor,
        note: e.note,
        potId: e.potId,
        cardId,
        placeId,
        oneOff: e.oneOff,
        toFinish: e.amountMinor === null,
        bankLeftMinor: e.bankLeftMinor,
        bankLeftAt: e.bankLeftAt,
      });
    }
    case "payment": {
      const c = data.commitments.find((x) => x.id === e.commitmentId);
      if (!c || e.amountMinor === null) return false;
      const covers = paymentCovers(minor, e.currency, c.currency, {
        spendingCurrency: data.settings.spendingCurrency,
        countingRate: data.settings.countingRate,
      });
      const placeId = c.cardId || c.personDebtId ? placeOr() : e.placeId;
      return commitments.pay(
        c,
        ids.id,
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
        isCounted ? null : placeOr("in"),
        e.note,
        e.on,
        isCounted ? countedFor(e, data) : [],
        ids.id,
      );
    case "lent":
    case "borrowed":
      return people.add(
        {
          direction: e.kind,
          personName: e.personName,
          currency: e.currency,
          amountMinor: minor,
          toSavingsMinor: 0,
          payback: e.kind === "borrowed" && e.dueOn ? { plannedMinor: minor, dueOn: e.dueOn } : null,
          backBy: e.kind === "lent" ? (e.dueOn ?? null) : undefined,
          placeId: placeOr(e.kind === "lent" ? "out" : "in"),
        },
        ids.id,
        ids.otherId,
      );
    case "move": {
      const from = data.places.find((x) => x.id === e.placeId);
      const to = data.places.find((x) => x.id === e.toPlaceId);
      if (!from || !to || e.amountMinor === null) return false;
      return places.move(from, to, minor, ids.id);
    }
    case "gotBack": {
      const p = data.people.find((x) => x.id === e.personId);
      if (!p) return false;
      return people.gotBack(p, minor, 0, placeOr("in"), null, ids.id);
    }
    case "pot": {
      if (e.potId === null)
        return pots.add(ids.id, {
          name: e.potName,
          usualAmountMinor: minor,
          amountMinor: minor,
          currency: e.currency,
        });
      const p = data.pots.find((x) => x.id === e.potId);
      if (!p) return false;
      const nowMinor = potsNow.get(p.id) ?? p.amountMinor ?? 0;
      const after = potAfter(e, nowMinor);
      const ok = await pots.change(
        { ...p, amountMinor: nowMinor },
        { name: p.name, usualAmountMinor: p.usualAmountMinor, amountMinor: after },
      );
      if (ok) potsNow.set(p.id, after);
      return ok;
    }
    case "savings":
      return savings.move(e.direction, minor, e.currency, e.placeId, null, ids.id);
    case "edit": {
      const old = data.spends.find((s) => s.id === e.spendId);
      if (!old) return false;
      return spends.change(old, old.currency, { ...draftOf(old), amountMinor: minor });
    }
  }
}

/** The page that enters a kind of card by hand. */
function pageOf(e: Told): string {
  switch (e.kind) {
    case "pot":
      return e.potId ? `#Pot/${e.potId}` : `#Pot/new/${encodeURIComponent(e.potName)}`;
    case "savings":
      return `#SavingsMove/${e.direction}`;
    case "move":
      return "#Places";
    case "payment":
      return `#Pay/${e.commitmentId}`;
    case "income":
      return "#AddIncome";
    case "gotBack":
      return `#Person/${e.personId}`;
    case "lent":
    case "borrowed":
      return "#Lend";
    default:
      return "#Spends";
  }
}
/** A laptop card that is no whole entry: what it is, and where to enter it. */
const PARTIAL: Record<HelperCard["kind"], { title: string; page: string }> = {
  spend: { title: "Spend", page: "#Spends" },
  payment: { title: "Payment", page: "#Plan" },
  income: { title: "Extra income", page: "#AddIncome" },
  lent: { title: "Money lent", page: "#Lend" },
  borrowed: { title: "Money borrowed", page: "#Lend" },
  gotBack: { title: "Money got back", page: "#People" },
  paidBack: { title: "Pay back", page: "#People" },
  move: { title: "Move money", page: "#Places" },
  pot: { title: "Pot", page: "#Pot/new" },
  savings: { title: "Savings", page: "#Savings" },
  changeSpend: { title: "Change a spend", page: "#Spends" },
};

/** Dollars changed into the spending currency (SAB-197): entered on Change money, which opens filled in. */
export const isChange = (i: ToldItem) => !!i.card?.gotMinor;

/** The page to enter a card on by hand. */
export const cardPage = (i: ToldItem) =>
  isChange(i) ? `#ChangeDollars/${i.id}` : i.told ? pageOf(i.told) : PARTIAL[i.card?.kind ?? "spend"].page;

/** The spend sheet's prefill of a spend card. */
export const spendPrefill = (
  e: Extract<Told, { kind: "spend" }>,
  ids: { id?: string; askId?: string } = {},
): SpendPrefill => ({
  ...ids,
  spentOn: e.on,
  // Said with a time: that one. Else the form follows the clock.
  spentAt: e.at ?? undefined,
  amountText: e.amountMinor === null ? undefined : toText(e.amountMinor, e.currency),
  note: e.note,
  potId: e.potId,
  cardId: e.cardId,
  // null opens the form on No place; undefined on the one used last.
  placeId: e.noPlace ? null : (e.placeId ?? undefined),
  oneOff: e.oneOff,
  bankLeftMinor: e.bankLeftMinor,
  bankLeftAt: e.bankLeftAt,
});

const unsure = (e: Told, field: string) => (e.unsure.includes(field) ? " ?" : "");
/** The day to give it back (SAB-183): borrowed, that much is set aside for it; "?" when no day was read. */
const giveBack = (e: Extract<Told, { kind: "lent" | "borrowed" }>, today: string) =>
  e.dueOn
    ? [`${e.kind === "borrowed" ? "Pay back" : "Back by"} ${dueName(e.dueOn, today)}`]
    : e.unsure.includes("dueOn")
      ? ["Day to give it back not read ?"]
      : [];

/** A card's words: its title, then its amount and the rest. */
function linesOf(e: Told, data: Ready, today: string): { title: string; detail: string[] } {
  const names = namesOf(data, today);
  const amount = e.amountMinor === null ? "No amount yet" : formatMoney(e.amountMinor, e.currency);
  const day = `${dayName(e.on, today)}${unsure(e, "on")}`;
  const place = nameOf(names.places, e.placeId);
  const none = `No place${unsure(e, "placeId")}`;
  /** Its place; else `usual`, for the kinds that fall back to the one used last without a word. */
  const placeLine = (way: "From" | "Into", usual?: string) =>
    e.noPlace ? [none] : place ? [`${way} ${place}`] : usual ? [usual] : [];
  switch (e.kind) {
    case "spend": {
      const card = nameOf(names.cards, e.cardId);
      return {
        title: `Spend · ${nameOf(names.pots, e.potId) ?? "Free money"}${unsure(e, "potId")}`,
        detail: [
          `${amount}${e.amountMinor === null ? "" : unsure(e, "amountMinor")}`,
          // A time that was said is the one saved: shown, so a wrong one is seen first (SAB-204).
          e.at ? `${dayName(e.on, today)} ${e.at}${unsure(e, "on")}` : day,
          card
            ? `On ${card}${unsure(e, "cardId")}`
            : e.noPlace
              ? none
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
          ...placeLine("From", back ? "From your usual place" : undefined),
          ...(back && e.unsure.includes("amountMinor") ? ["All that is left to pay back"] : []),
        ],
      };
    }
    case "edit": {
      const old = data.spends.find((s) => s.id === e.spendId);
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
        detail: [amount, day, ...placeLine("Into", "Into your usual place"), ...(e.note ? [e.note] : [])],
      };
    case "lent":
      return {
        title: `Lent to ${e.personName}`,
        detail: [amount, "Today", ...placeLine("From"), ...giveBack(e, today)],
      };
    case "borrowed":
      return {
        title: `Borrowed from ${e.personName}`,
        detail: [amount, "Today", ...placeLine("Into"), ...giveBack(e, today)],
      };
    case "pot": {
      const was = data.pots.find((x) => x.id === e.potId)?.amountMinor ?? null;
      return {
        title: e.potId ? `Pot · ${e.potName}` : `New pot · ${e.potName}`,
        detail: [
          e.mode === "add" ? `Add ${amount}` : `${amount} this cycle`,
          ...(e.potId
            ? [
                `Was ${formatMoney(was ?? 0, e.currency)}, now ${formatMoney(potAfter(e, was ?? 0), e.currency)}`,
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
        detail: [amount, "Today", ...placeLine("Into")],
      };
  }
}
/** The words of any card, a partial one too. */
export function wordsOf(item: ToldItem, data: Ready, today: string): { title: string; detail: string[] } {
  if (item.told) return linesOf(item.told, data, today);
  const c = item.card;
  if (!c) return { title: "?", detail: [] };
  if (c.gotMinor && c.amountMinor !== null) {
    const [from, to] = [c.placeId, c.toPlaceId].map((id) => nameOf(data.places, id));
    return {
      title: `Change ${c.currency}`,
      detail: [
        `${formatMoney(c.amountMinor, c.currency)} → ${formatMoney(c.gotMinor, data.settings.spendingCurrency)}`,
        dayName(c.on, today),
        ...(from ? [`From ${from}`] : []),
        ...(to ? [`Into ${to}`] : []),
      ],
    };
  }
  return {
    title: PARTIAL[c.kind].title,
    detail: [
      c.amountMinor === null ? "No amount yet" : formatMoney(c.amountMinor, c.currency),
      ...[c.personName, c.note].filter((x): x is string => !!x),
    ],
  };
}

/** "lunch, Rs 900, today 13:10": the entry a card looks the same as; null when it is gone by now. */
export function sameEntry(
  data: Ready,
  today: string,
  id: string | null,
  moves: MoveIn[] = [],
): string | null {
  if (!id) return null;
  const say = (what: string | null, minor: number, currency: string, on: string, at?: string | null) =>
    `${what ? `${what}, ` : ""}${formatMoney(minor, currency)}, ${dueName(on, today)}${at ? ` ${at}` : ""}`;
  const s = data.spends.find((x) => x.id === id);
  if (s) return say(s.note, s.amountMinor, s.currency, s.spentOn, s.spentAt);
  for (const c of data.commitments) {
    const p = c.payments.find((x) => x.id === id);
    if (p) return say(c.name, p.amountMinor, p.currency, p.paidOn);
  }
  const d = data.people.find((x) => x.id === id);
  if (d) return say(d.personName, d.amountMinor, d.currency, d.madeOn);
  const i = data.incomes.find((x) => x.id === id);
  if (i) {
    const who = i.note ?? data.people.find((x) => x.id === i.personDebtId)?.personName;
    return say(who ?? (i.kind === "salary" ? "Salary" : null), i.amountMinor, i.currency, i.receivedOn);
  }
  const x = data.conversions.find((x) => x.id === id);
  if (x) return say("Changed", x.givenMinor, data.settings.salaryCurrency, x.doneOn);
  const m = moves.find((x) => x.id === id);
  if (m) {
    const [from, to] = [m.placeId, m.toPlaceId].map((p) => nameOf(data.places, p) ?? "?");
    return say(`${from} → ${to}`, m.amountMinor, m.currency, m.on);
  }
  const l = data.savings.find((x) => x.id === id);
  const way = l?.kind === "take_out" ? "Take out of savings" : "Put in savings";
  return l ? say(way, Math.abs(l.amountMinor), l.currency, l.on) : null;
}

/** The change of dollars a card tells, when it is in already. */
const sameChange = (c: HelperCard | undefined, data: Ready) =>
  (c?.gotMinor &&
    data.conversions.find(
      (x) => x.givenMinor === c.amountMinor && x.receivedMinor === c.gotMinor && x.doneOn === c.on,
    )?.id) ||
  null;

/** What a correction did to a card: "New", or what it said before. */
function changeNote(item: ToldItem, was: ToldItem | "new" | undefined, data: Ready, today: string) {
  if (!was) return null;
  if (was === "new") return "New";
  const now = wordsOf(asRead(item), data, today);
  const old = wordsOf(was, data, today);
  const gone = [old.title, ...old.detail].filter((x) => ![now.title, ...now.detail].includes(x));
  return gone.length ? `Changed, was ${gone.join(", ")}` : "Changed";
}

/** The pile of cards, each with its buttons, and Save all under it. */
export function ToldCards({
  data,
  today,
  items,
  isSaved,
  wasOpened = () => false,
  changed,
  actions,
  onSaved,
  onUndone,
  onSkip,
  onChange,
  onPot,
  children,
}: {
  data: Ready;
  today: string;
  items: ToldItem[];
  isSaved: (id: string) => boolean;
  /** Its own page was opened with Change, so it may be entered by hand: Skip is offered. */
  wasOpened?: (id: string) => boolean;
  /** After a correction: the card it was, or "new". */
  changed?: (item: ToldItem) => ToldItem | "new" | undefined;
  actions: TellActions;
  /** These are in, `all` when no card is left. */
  onSaved: (ids: string[], all: boolean) => void;
  onUndone: (ids: string[]) => void;
  /** Skip tapped: it is in already, so the card is done. */
  onSkip: (id: string, all: boolean) => void;
  /** Change tapped: with a page to go to, or null when a sheet opens instead. */
  onChange: (item: ToldItem, page: string) => void;
  /** A pot, or null for Free money, tapped on a spend said with no pot. Nothing is saved yet. */
  onPot: (id: string, potId: string | null) => void;
  /** Beside Save all: "Not right?" and Remove. */
  children?: React.ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  // Two taps in one moment: the second finds the first at work.
  const working = useRef(false);
  const inNow = entryIds(data);
  const done = (i: ToldItem) => isSaved(i.id) || inNow.has(i.id);
  const open = items.filter((i) => !done(i));

  const save = async (which: ToldItem[], isCounted = false) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    const saved: string[] = [];
    const potsNow = new Map<string, number>();
    try {
      await actions.together(
        async () => {
          for (const i of which)
            if (i.told && (await saveTold(i.told, i, { data, today, actions, isCounted, potsNow })))
              saved.push(i.id);
        },
        (n) => `${n} saved`,
        () => onUndone(saved),
      );
    } finally {
      working.current = false;
      setBusy(false);
    }
    if (saved.length)
      onSaved(
        saved,
        open.every((i) => saved.includes(i.id)),
      );
  };

  // What the laptop says it is the same as, else what this phone finds (SAB-191, SAB-194). Cards of one
  // reading are never each other's double: "bus 50" said twice is two fares.
  const mine = new Set(items.flatMap((i) => [i.id, i.otherId]));
  // A move, or what the laptop named and this phone does not hold: the moves are asked for (SAB-203).
  const needsMoves = (i: ToldItem) =>
    i.told?.kind === "move" || (!!i.card?.sameAs && !sameEntry(data, today, i.card.sameAs));
  const { moves, checking, failed } = useMoves(data, items.map((i) => i.id).join(), open.some(needsMoves));
  const withMoves = { ...data, moves };
  const same = (i: ToldItem) =>
    sameEntry(data, today, i.card?.sameAs ?? null, moves) ??
    sameEntry(
      data,
      today,
      i.told ? sameMoney(i.told, withMoves, today, mine) : sameChange(i.card, data),
      moves,
    );
  const all =
    open.length > 1 &&
    open.every(
      (i) =>
        canSave(i, data, today) &&
        !same(i) &&
        !wasOpened(i.id) &&
        !(i.told && countedFor(i.told, data).length > 0),
    );
  return (
    <>
      <div className="told">
        {items.map((item) => {
          const { title, detail } = wordsOf(item, data, today);
          const [amount, ...rest] = detail;
          const e = item.told;
          const counted = (e ? countedFor(e, data) : []).reduce((n, x) => n + x.amountMinor, 0);
          const isDone = done(item);
          const like = isDone ? null : same(item);
          const savable = canSave(item, data, today);
          // Saved before the moves are here, a second one would go in with no word.
          const wait = checking && needsMoves(item);
          // Change money takes only the salary's currency.
          const hasPage = !isChange(item) || item.card?.currency === data.settings.salaryCurrency;
          const note = changeNote(item, changed?.(item), data, today);
          const paper = e && "potId" in e ? (nameOf(data.pots, e.potId) ?? title) : title;
          const pots = item.read && !isDone ? potsFor(item.read, data) : [];
          const skipAll = open.every((o) => o.id === item.id);
          const skip = (like || wasOpened(item.id)) && (
            <button
              type="button"
              className={like ? "btn pri" : "btn"}
              disabled={busy}
              onClick={() => onSkip(item.id, skipAll)}
            >
              Skip it
            </button>
          );
          return (
            <div key={item.id} className={`env-row paper ${paperOf(paper)}`} aria-label={title} role="group">
              <strong>{title}</strong>
              <b className="lg">{amount}</b>
              {rest.length > 0 && <p className="small">{rest.join(" · ")}</p>}
              {note && !isDone && (
                <p className="small">
                  <b>{note}</b>
                </p>
              )}
              {like && (
                <p className="small">
                  <b>Looks recorded already:</b> {like}.
                </p>
              )}
              {failed && !like && !isDone && e?.kind === "move" && (
                <p className="small">Couldn't check if this move is in already.</p>
              )}
              {!like && !isDone && wasOpened(item.id) && (
                <p className="small">You opened its form. Skip it if you entered it there.</p>
              )}
              {e && asksGoal(e, data) && !isDone && (
                <p className="small">Part of this is a goal's money. Tap Change to pick the goal.</p>
              )}
              {!savable && !isDone && item.card && !(e && asksGoal(e, data)) && (
                <p className="small">
                  {isChange(item)
                    ? hasPage
                      ? "Changing money has its own page. It opens filled in; save it there."
                      : "Only your salary's currency can be changed in Setaside, so this can't be entered yet."
                    : "Something is missing or doesn't fit. Tap Change to enter it."}
                </p>
              )}
              {counted > 0 && !isDone && e && (
                <p className="small">
                  Is this the {formatMoney(counted, e.currency)} counted already as money not entered?
                </p>
              )}
              {pots.length > 0 && e?.kind === "spend" && (
                <PotsLine
                  pots={pots}
                  potId={e.potId}
                  onPick={(potId) => onPot(item.id, potId)}
                  disabled={busy}
                />
              )}
              {isDone ? (
                <p className="small">Saved</p>
              ) : (
                <div className="row">
                  {skip}
                  {savable && (
                    <button
                      type="button"
                      className={like ? "btn" : "btn pri"}
                      disabled={busy || wait}
                      onClick={() => save([item])}
                    >
                      {like ? "Add it again" : counted > 0 ? "No, new money: save" : "Save"}
                    </button>
                  )}
                  {savable && counted > 0 && (
                    <button
                      type="button"
                      className={like ? "btn" : "btn pri"}
                      disabled={busy}
                      onClick={() => save([item], true)}
                    >
                      Yes, the same: save
                    </button>
                  )}
                  {hasPage && (!like || isChange(item)) && (
                    <button
                      type="button"
                      className={isChange(item) && !like ? "btn pri" : "btn"}
                      disabled={busy}
                      onClick={() => onChange(item, cardPage(item))}
                    >
                      {isChange(item) ? "Open Change money" : "Change"}
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="row wrap">
        {all && (
          <button
            type="button"
            className="btn pri grow"
            disabled={busy || checking}
            onClick={() => save(open)}
          >
            {open.length === 2 ? "Save both" : `Save all ${open.length}`}
          </button>
        )}
        {children}
      </div>
    </>
  );
}

/** The spend a "new amount" card is about, when only that one fits. */
export const spendOfEdit = (e: Told, data: Ready): Spend | undefined =>
  e.kind === "edit" && e.more === 0 ? data.spends.find((s) => s.id === e.spendId) : undefined;
