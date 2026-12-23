import { useState } from "react";
import {
  type CoverPart,
  checkPlace,
  checkPlaceMove,
  coverBar,
  formatMoney,
  isAlertBelow,
  notCountedMinor,
  PLACE_NAME_MAX,
  PLACES_MAX,
  type PlaceKind,
  type PlaceLine,
  type PlaceOut,
  type PlaceTotal,
  parseAmount,
  placeBalanceMinor,
  placesView,
  sendableWithMinor,
  todayIn,
} from "../money";
import { api } from "./api";
import { CurrencyChoice, currenciesOf, currencyContext } from "./CurrencyChoice";
import { dayLabel, entriesOf, type Place, type Ready } from "./data";
import { newId } from "./id";
import { BackLink, moveOn } from "./nav";
import { Money } from "./Paper";
import type { SavingsActions } from "./Savings";
import { SavingsMissing } from "./SavingsMissing";
import { toText } from "./SpendSheet";
import type { Toaster } from "./toast";

const ok = async (res: Promise<Response | { ok: boolean }>) => (await res.catch(() => null))?.ok ?? false;

interface NewPlace {
  name: string;
  currency: string;
  kind: PlaceKind;
  /** The balance typed with it; null: none yet. */
  balanceMinor: number | null;
}

const add = (id: string, d: NewPlace) =>
  ok(
    api.api.places.$post({
      json: {
        id,
        name: d.name,
        currency: d.currency,
        kind: d.kind,
        ...(d.balanceMinor === null ? {} : { balance: { id: newId(), amountMinor: d.balanceMinor } }),
      },
    }),
  );
const change = (
  id: string,
  d: { name?: string; kind?: PlaceKind; archived?: boolean; alertBelowMinor?: number | null },
) => ok(api.api.places[":id"].$patch({ param: { id }, json: d }));
const remove = (id: string, withBalances: boolean) =>
  ok(
    api.api.places[":id"].$delete({
      param: { id },
      query: { balances: withBalances ? "delete" : undefined },
    }),
  );
const order = (ids: string[]) => ok(api.api.places.order.$put({ json: { ids } }));
const check = (id: string, checkId: string, amountMinor: number) =>
  ok(api.api.places[":id"].checks.$post({ param: { id }, json: { id: checkId, amountMinor } }));
const uncheck = (id: string, checkId: string) =>
  ok(api.api.places[":id"].checks[":checkId"].$delete({ param: { id, checkId } }));
const move = (id: string, fromPlaceId: string, toPlaceId: string, amountMinor: number) =>
  ok(api.api.places.moves.$post({ json: { id, fromPlaceId, toPlaceId, amountMinor } }));
const unmove = (id: string) => ok(api.api.places.moves[":id"].$delete({ param: { id } }));

/**
 * Add, change, reorder, stop using and delete places, Set balance and Move money; each success shows a
 * toast with Undo.
 */
export function placeActions({ done }: Toaster) {
  return {
    add: (id: string, d: NewPlace) =>
      add(id, d).then((ok) => done(ok, { text: `${d.name} added`, undo: () => remove(id, true) })),
    change: (p: Place, d: { name: string; kind: PlaceKind }) =>
      change(p.id, d).then((ok) =>
        done(ok, { text: "Place changed", undo: () => change(p.id, { name: p.name, kind: p.kind }) }),
      ),
    /** Alert below (SAB-102): a low balance reminder below this level; null: no alert. Undo puts the old one back. */
    setAlert: (p: Place, alertBelowMinor: number | null) =>
      change(p.id, { alertBelowMinor }).then((ok) =>
        done(ok, {
          text:
            alertBelowMinor === null
              ? `No alert for ${p.name}`
              : `Alert below ${formatMoney(alertBelowMinor, p.currency)}`,
          undo: () => change(p.id, { alertBelowMinor: p.alertBelowMinor }),
        }),
      ),
    /** Set balance: what the place holds now. Undo puts the balance before it back. */
    setBalance: (p: Place, amountMinor: number) => {
      const checkId = newId();
      return check(p.id, checkId, amountMinor).then((ok) =>
        done(ok, {
          text: `${p.name} set to ${formatMoney(amountMinor, p.currency)}`,
          undo: () => uncheck(p.id, checkId),
        }),
      );
    },
    /** Move money (spec 6): out of one place, into another of the same currency. Undo takes it back. */
    move: (from: Place, to: Place, amountMinor: number) => {
      const id = newId();
      return move(id, from.id, to.id, amountMinor).then((ok) =>
        done(ok, {
          text: `Moved ${formatMoney(amountMinor, from.currency)} · ${from.name} → ${to.name}`,
          undo: () => unmove(id),
        }),
      );
    },
    /** The whole list in its new order; Undo puts the old order back. */
    reorder: (ids: string[], before: string[]) =>
      order(ids).then((ok) => done(ok, { text: "Order changed", undo: () => order(before) })),
    /** "Stop using this place": left out of the totals and of Can spend; its balance stays. */
    stop: (p: Place) =>
      change(p.id, { archived: true }).then((ok) =>
        done(ok, { text: `Stopped using ${p.name}`, undo: () => change(p.id, { archived: false }) }),
      ),
    useAgain: (p: Place) =>
      change(p.id, { archived: false }).then((ok) =>
        done(ok, { text: `Using ${p.name} again`, undo: () => change(p.id, { archived: true }) }),
      ),
    /** Delete, with its balances once the user said so (no Undo: the balances typed are gone). */
    remove: (p: Place, withBalances: boolean) =>
      remove(p.id, withBalances).then((ok) => done(ok, { text: `${p.name} deleted` })),
  };
}

export type PlaceActions = ReturnType<typeof placeActions>;

/** A place as the screens show it: `balanceMinor` is its balance now, `typedMinor` what was last typed. */
export type PlaceNow = Place & { typedMinor: number | null };

/** Money out of a place not sent yet (spec 11): the server has not added it up. A card spend moves no place. */
export function unsentOut(data: Ready): PlaceOut[] {
  return [
    ...data.spends.filter((s) => s.unsent && !s.cardId),
    ...data.commitments.flatMap((c) => c.payments.filter((p) => p.unsent)),
  ];
}

/**
 * Where my money is, worked out on the phone (spec 6): each place's balance now (the balance typed, moved
 * by the entries saved since and by the unsent ones on this phone), Can spend, totals, difference.
 */
export function placesOf(data: Ready) {
  const unsent = unsentOut(data);
  const places: PlaceNow[] = data.places.map((p) => ({
    ...p,
    typedMinor: p.balanceMinor,
    balanceMinor: placeBalanceMinor(p, unsent),
  }));
  return placesView(places, { entries: entriesOf(data), savings: data.savings, cards: data.cards });
}

const KIND_LABEL: Record<PlaceKind, string> = { spending: "For spending", kept: "Kept aside" };

/** "$420 · Rs 126,000" for a dollar place, "Rs 48,000" otherwise. */
function withCounted(minor: number, counted: number | null, place: Place, spendingCurrency: string): string {
  const own = formatMoney(minor, place.currency);
  return counted === null ? own : `${own} · ${formatMoney(counted, spendingCurrency)}`;
}

/** "set Fri 20 Nov": the day the balance was typed, in the home time zone. */
function setOn(place: Place, timeZone: string): string | null {
  return place.checkedAt === null ? null : `set ${dayLabel(todayIn(timeZone, place.checkedAt))}`;
}

/** Money's row (spec 10): "Where my money is" with the places' total, or the way to add the first place. */
export function MoneyPlacesRow({ data }: { data: Ready }) {
  const view = placesOf(data);
  return (
    <a className="env-row paper sky link" href="#Places">
      <span className="grow">Where my money is</span>
      <b className={view.lines.length ? "lg" : "small"} data-testid="money-places">
        {view.lines.length ? (
          <Money>{formatMoney(view.totalCountedMinor, data.settings.spendingCurrency)}</Money>
        ) : (
          "Add a place"
        )}
      </b>
    </a>
  );
}

/**
 * Today's line under free money (spec 10), once a place is in use: what can be
 * spent from each place ("In hand Rs 12,000 · Pan Asia Rs 48,000").
 */
export function TodayPlacesLine({ data }: { data: Ready }) {
  const view = placesOf(data);
  if (view.lines.length === 0) return null;
  const parts = view.lines
    .filter((l) => l.canSpendMinor > 0)
    .map((l) => `${l.place.name} ${formatMoney(l.canSpendMinor, l.place.currency)}`);
  return (
    <a className="tiny mute link block" href="#Places" data-testid="places-line">
      {parts.length ? parts.join(" · ") : "Where my money is ›"}
    </a>
  );
}

const COVER_LABEL: Record<CoverPart, string> = {
  bills: "Bills",
  pots: "Pots",
  cards: "Cards",
  savings: "Savings",
  left: "Left",
};

/**
 * Do my places cover it (spec 10, SAB-114): Today's glance at the Set aside vs
 * your places card. Per currency, one line (covers it and what is left, or
 * short by how much) over one bar: the places split into bills, pots, cards,
 * savings and what is left; when short, the bar runs past where the places end.
 * Taps through to Where my money is. Hidden with no place in use.
 */
export function TodayCoverCard({ data }: { data: Ready }) {
  const view = placesOf(data);
  if (view.totals.length === 0) return null;
  const two = view.totals.length > 1;
  return (
    <a
      className="card tap link cover"
      href="#Places"
      data-testid="today-cover"
      aria-labelledby="today-cover-h"
    >
      <h3 id="today-cover-h">Set aside vs your places</h3>
      {view.totals.map((t) => {
        const money = (m: number) => formatMoney(m, t.currency);
        const bar = coverBar(t);
        if (t.afterMinor === null) {
          return (
            <p key={t.currency} className="tiny mute" data-testid={`today-cover-${t.currency}`}>
              Set every {t.currency} place's balance to see if they cover what is set aside ›
            </p>
          );
        }
        const short = t.afterMinor < 0;
        const set = t.totalMinor - t.afterMinor;
        return (
          <div key={t.currency} data-testid={`today-cover-${t.currency}`}>
            <div className="row">
              <span className="grow">
                {short ? "Your places fall short" : "Your places cover it"}
                {two && <span className="tiny mute"> · {t.currency}</span>}
              </span>
              <b className={short ? "bad" : "good"} data-testid={`today-cover-after-${t.currency}`}>
                {short ? `${money(-t.afterMinor)} short` : `${money(t.afterMinor)} left`}
              </b>
            </div>
            {bar && (
              <div
                className="cover-bar"
                role="img"
                aria-label={`${money(t.totalMinor)} in your places, ${money(set)} set aside`}
              >
                {bar.segments.map((g) => (
                  <span key={g.part} className={`seg ${g.part}`} style={{ width: `${g.share * 100}%` }} />
                ))}
                {bar.placesShare < 1 && (
                  <span className="gap" style={{ left: `${bar.placesShare * 100}%` }} />
                )}
              </div>
            )}
            {bar && (
              <p className="tiny mute cover-key">
                {bar.segments.map((g) => (
                  <span key={g.part}>
                    <i className={`dot ${g.part}`} />
                    {COVER_LABEL[g.part]} {money(g.minor)}
                  </span>
                ))}
              </p>
            )}
          </div>
        );
      })}
    </a>
  );
}

/** One currency's difference line (spec 6): the places against what the app counts. */
function differenceLine(t: PlaceTotal): { text: string; bad: boolean } {
  const money = (m: number) => formatMoney(m, t.currency);
  if (t.differenceMinor === null) {
    return { text: `Set every ${t.currency} place's balance to compare with the app.`, bad: false };
  }
  if (t.differenceMinor === 0)
    return { text: `Matches what the app counts (${money(t.appMinor)}).`, bad: false };
  return t.differenceMinor < 0
    ? {
        text: `${money(-t.differenceMinor)} less than the app counts: spends not entered?`,
        bad: true,
      }
    : {
        text: `${money(t.differenceMinor)} more than the app counts: income not entered?`,
        bad: true,
      };
}

/**
 * Where my money is (spec 6, 10; opened from Money): each place with its
 * balance and Can spend, the totals, the difference against what the app counts.
 */
export function PlacesPage({
  data,
  actions,
  savings,
}: {
  data: Ready;
  actions: PlaceActions;
  savings: SavingsActions;
}) {
  const view = placesOf(data);
  const cur = data.settings.spendingCurrency;
  const tz = data.settings.homeTimeZone;
  const two = data.settings.salaryCurrency !== cur;
  return (
    <>
      <div className="row">
        <BackLink parent="Money" />
      </div>
      <h1>Where my money is</h1>
      {data.places.length === 0 && (
        <p className="small mute">
          Add each place your money sits in (a bank account, cash in hand) and type what it holds. You see how
          much of each is free money to spend.
        </p>
      )}
      {view.lines.length > 0 && (
        <section className="card" aria-labelledby="places-h">
          <h3 id="places-h">Places</h3>
          {view.lines.map((l) => (
            <PlaceRow key={l.place.id} line={l} spendingCurrency={cur} timeZone={tz} />
          ))}
        </section>
      )}
      <SavingsMissing data={data} actions={savings} on="places" />
      <MoveMoney places={view.lines.map((l) => l.place)} actions={actions} />
      {view.totals.length > 0 && (
        <section className="card" aria-labelledby="places-total-h">
          <h3 id="places-total-h">Total</h3>
          {view.totals.map((t) => (
            <div key={t.currency} className="li">
              <span className="grow mute">{two ? `In ${t.currency}` : "In all places"}</span>
              <b data-testid={`places-total-${t.currency}`}>{formatMoney(t.totalMinor, t.currency)}</b>
            </div>
          ))}
          {two && (
            <div className="li">
              <span className="grow mute">All of it in {cur}</span>
              <b data-testid="places-total">{formatMoney(view.totalCountedMinor, cur)}</b>
            </div>
          )}
          {view.totals.map((t) => {
            const d = differenceLine(t);
            const extra = sendableWithMinor(
              entriesOf(data),
              t.currency,
              notCountedMinor(view.totals, t.currency),
            );
            return (
              <p
                key={t.currency}
                className={`tiny${d.bad ? " bad" : " mute"}`}
                data-testid={`places-difference-${t.currency}`}
              >
                {d.text}
                {extra > 0 && (t.differenceMinor ?? 0) > 0 && (
                  <a className="link block" href={`#UseFreeMoney/${t.currency}`}>
                    Send it to a goal, bill, pot or savings ›
                  </a>
                )}
              </p>
            );
          })}
          <p className="tiny mute">
            The app counts free money, money set aside, pots, savings and money held for cards.
          </p>
        </section>
      )}
      {view.totals.length > 0 && <CoverCard totals={view.totals} two={two} />}
      {view.notInUse.length > 0 && (
        <section className="card" aria-labelledby="places-off-h">
          <h3 id="places-off-h">Not in use</h3>
          {view.notInUse.map((p) => (
            <a key={p.id} className="li tap link" href={`#Place/${p.id}`}>
              <span className="grow">{p.name}</span>
              <span className="small mute">›</span>
            </a>
          ))}
        </section>
      )}
      {data.places.length < PLACES_MAX && (
        <a className="btn link add" href="#Place">
          {data.places.length ? "+ Add another place" : "+ Add a place"}
        </a>
      )}
    </>
  );
}

/**
 * Can the places cover it (spec 6, 10, SAB-113): per currency, what the places
 * hold next to everything set aside, and what would be left if it were all paid now.
 */
function CoverCard({ totals, two }: { totals: PlaceTotal[]; two: boolean }) {
  return (
    <section className="card" aria-labelledby="places-cover-h">
      <h3 id="places-cover-h">Set aside vs your places</h3>
      <p className="tiny mute">Money left: what your places hold after everything set aside is paid.</p>
      {totals.map((t) => {
        const money = (m: number) => formatMoney(m, t.currency);
        const s = t.setAside;
        // Bills and pots always show; cards and savings once there is some (SAB-113).
        const parts: [string, number][] = (
          [
            ["Bills set aside", s.billsMinor, true],
            ["Pots left", s.potsMinor, true],
            ["Held for cards", s.cardsMinor, false],
            ["Savings", s.savingsMinor, false],
          ] as [string, number, boolean][]
        )
          .filter(([, m, always]) => always || m !== 0)
          .map(([label, m]) => [label, m]);
        const setAside = s.billsMinor + s.potsMinor + s.cardsMinor + s.savingsMinor;
        const before = t.afterMinor === null ? null : t.afterMinor + s.savingsMinor;
        return (
          <div key={t.currency} data-testid={`places-cover-${t.currency}`}>
            {two && <p className="small mute">In {t.currency}</p>}
            <div className="li">
              <span className="grow mute">In your places</span>
              <b>{money(t.totalMinor)}</b>
            </div>
            {parts.map(([label, m]) => (
              <div key={label} className="li">
                <span className="grow mute">{label}</span>
                <span data-testid={`places-cover-${label}-${t.currency}`}>{money(m)}</span>
              </div>
            ))}
            <div className="li">
              <span className="grow mute">All set aside</span>
              <b data-testid={`places-set-aside-${t.currency}`}>{money(setAside)}</b>
            </div>
            {t.afterMinor === null ? (
              <p className="tiny mute">Set every {t.currency} place's balance to see if it covers it.</p>
            ) : (
              <>
                <div className="li">
                  <span className="grow">{t.afterMinor < 0 ? "Short" : "Money left"}</span>
                  <b
                    className={t.afterMinor < 0 ? "bad" : undefined}
                    data-testid={`places-after-${t.currency}`}
                  >
                    {money(Math.abs(t.afterMinor))}
                  </b>
                </div>
                <p className={`tiny${t.afterMinor < 0 ? " bad" : " mute"}`}>
                  {t.afterMinor >= 0
                    ? "Your places cover everything set aside and your savings."
                    : before !== null && before >= 0 && s.savingsMinor > 0
                      ? `Covers what is set aside, but is ${money(-t.afterMinor)} short once savings count.`
                      : `${money(-(before ?? t.afterMinor))} short of what is set aside, before savings.`}
                </p>
              </>
            )}
          </div>
        );
      })}
    </section>
  );
}

/**
 * Move money (spec 6, 10): from one place to another of the same currency, like cash from an ATM. Offered
 * once two places in use hold one currency. Free money stays the same.
 */
function MoveMoney({ places, actions }: { places: PlaceNow[]; actions: PlaceActions }) {
  const [open, setOpen] = useState(false);
  const [fromId, setFromId] = useState("");
  const [toId, setToId] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // Only places with another of their currency can give or take.
  const movable = places.filter((p) => places.some((q) => q.id !== p.id && q.currency === p.currency));
  if (movable.length === 0) return null;
  const from = movable.find((p) => p.id === fromId) ?? movable[0];
  if (!from) return null;
  const targets = movable.filter((p) => p.id !== from.id && p.currency === from.currency);
  const to = targets.find((p) => p.id === toId) ?? targets[0];
  const amountMinor = text === "" ? null : parseAmount(text.replace(/\.$/, ""), from.currency);
  const problems =
    to && amountMinor !== null
      ? checkPlaceMove({ fromPlaceId: from.id, toPlaceId: to.id, amountMinor }, places)
      : ["amount"];
  if (!open) {
    return (
      <button type="button" className="btn" onClick={() => setOpen(true)}>
        Move money
      </button>
    );
  }
  return (
    <section className="card stack" aria-labelledby="move-h">
      <h3 id="move-h">Move money</h3>
      <p className="tiny mute">
        From one place to another, like cash from an ATM. Free money stays the same.
      </p>
      <label className="field">
        From
        <select value={from.id} onChange={(e) => setFromId(e.target.value)}>
          {movable.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        To
        <select value={to?.id ?? ""} onChange={(e) => setToId(e.target.value)}>
          {targets.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <BalanceField label="Amount" currency={from.currency} text={text} onChange={setText} />
      {failed && <p className="error">Not moved. Check the connection and try again.</p>}
      <div className="row">
        <button type="button" className="btn" disabled={busy} onClick={() => setOpen(false)}>
          Cancel
        </button>
        <button
          type="button"
          className="btn pri grow"
          disabled={busy || problems.length > 0}
          onClick={async () => {
            if (!to || amountMinor === null) return;
            setBusy(true);
            setFailed(false);
            const done = await actions.move(from, to, amountMinor);
            setBusy(false);
            if (!done) return setFailed(true);
            setText("");
            setOpen(false);
          }}
        >
          Move
        </button>
      </div>
    </section>
  );
}

function PlaceRow({
  line,
  spendingCurrency,
  timeZone,
}: {
  line: PlaceLine<PlaceNow>;
  spendingCurrency: string;
  timeZone: string;
}) {
  const p = line.place;
  return (
    <a className="li tap link" href={`#Place/${p.id}`}>
      <span className="grow">
        {p.name}
        <span className="tiny mute block">
          {[KIND_LABEL[p.kind], setOn(p, timeZone)].filter(Boolean).join(" · ")}
        </span>
      </span>
      <span className="small" style={{ textAlign: "right" }}>
        <b data-testid={`place-balance-${p.name}`}>
          {line.balanceMinor === null
            ? "No balance yet"
            : withCounted(line.balanceMinor, line.countedMinor, p, spendingCurrency)}
        </b>
        {line.balanceMinor !== null && (
          <span className="tiny mute block" data-testid={`place-can-spend-${p.name}`}>
            Can spend {withCounted(line.canSpendMinor, line.canSpendCountedMinor, p, spendingCurrency)}
          </span>
        )}
      </span>
    </a>
  );
}

function KindChoice({ value, onChange }: { value: PlaceKind; onChange: (k: PlaceKind) => void }) {
  return (
    <div className="stack">
      <div className="row" role="radiogroup" aria-label="What it is for">
        {(Object.keys(KIND_LABEL) as PlaceKind[]).map((k) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={k === value}
            className={k === value ? "btn pri grow" : "btn grow"}
            onClick={() => onChange(k)}
          >
            {KIND_LABEL[k]}
          </button>
        ))}
      </div>
      <p className="tiny mute">
        {value === "spending"
          ? "Money you spend from day to day. Free money is counted here first."
          : "Money you leave alone. Free money is counted here only after the For spending places."}
      </p>
    </div>
  );
}

/** A balance field: only what reads as an amount in the currency can be typed. */
function BalanceField({
  label,
  currency,
  text,
  onChange,
  hint,
}: {
  label: string;
  currency: string;
  text: string;
  onChange: (t: string) => void;
  hint?: string;
}) {
  return (
    <label className="field">
      {label} ({currency})
      <input
        value={text}
        inputMode="decimal"
        onChange={(e) => {
          const t = e.target.value;
          if (t === "" || parseAmount(t.replace(/\.$/, ""), currency) !== null) onChange(t);
        }}
      />
      {hint && <span className="tiny mute">{hint}</span>}
    </label>
  );
}

/**
 * A place page (spec 10), new or open: name, currency and kind when new, with
 * the balance it holds; open: the balance, Can spend, Set balance, name and
 * kind, its spot in the list, Stop using, Delete.
 */
export function PlacePage({
  data,
  editing,
  actions,
}: {
  data: Ready;
  editing?: Place;
  actions: PlaceActions;
}) {
  const [name, setName] = useState(editing?.name ?? "");
  const [cur, setCur] = useState(editing?.currency ?? data.settings.spendingCurrency);
  const [kind, setKind] = useState<PlaceKind>(editing?.kind ?? "spending");
  const [text, setText] = useState("");
  const [alertText, setAlertText] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const problems = checkPlace({ name, currency: cur, kind }, currencyContext(data));
  const typed = text === "" ? null : parseAmount(text.replace(/\.$/, ""), cur);
  const alertTyped = alertText === "" ? null : parseAmount(alertText.replace(/\.$/, ""), cur);

  async function run(job: () => Promise<boolean>, leave = false) {
    setBusy(true);
    setFailed(false);
    const done = await job();
    setBusy(false);
    if (!done) setFailed(true);
    else if (leave) moveOn("Places");
    return done;
  }

  const back = (
    <div className="row">
      <BackLink parent="Places" />
    </div>
  );
  const nameField = (
    <label className="field">
      Name
      <input
        value={name}
        maxLength={PLACE_NAME_MAX}
        placeholder="Pan Asia Bank, In hand…"
        onChange={(e) => setName(e.target.value)}
      />
    </label>
  );

  if (!editing) {
    return (
      <>
        {back}
        <h1>New place</h1>
        <section className="card stack">
          {nameField}
          <CurrencyChoice currencies={currenciesOf(data.settings)} value={cur} onChange={setCur} />
          <KindChoice value={kind} onChange={setKind} />
          <BalanceField
            label="It holds now"
            currency={cur}
            text={text}
            onChange={setText}
            hint="What the bank app or your wallet says. You can type it later."
          />
        </section>
        {failed && <p className="error">Not saved. Check the connection and try again.</p>}
        <button
          type="button"
          className="btn pri"
          disabled={busy || problems.length > 0 || (text !== "" && typed === null)}
          onClick={() =>
            run(
              () => actions.add(newId(), { name: name.trim(), currency: cur, kind, balanceMinor: typed }),
              true,
            )
          }
        >
          Save
        </button>
      </>
    );
  }

  const view = placesOf(data);
  const line = view.lines.find((l) => l.place.id === editing.id);
  // The place with its balance now; one not in use has no line.
  const p: PlaceNow = line?.place ??
    view.notInUse.find((x) => x.id === editing.id) ?? { ...editing, typedMinor: null };
  // What the entries since the balance was typed moved: below zero, money out.
  const sinceMinor = p.balanceMinor !== null && p.typedMinor !== null ? p.balanceMinor - p.typedMinor : 0;
  const spending = data.settings.spendingCurrency;
  const changed = name.trim() !== p.name || kind !== p.kind;
  const inUse = view.lines.map((l) => l.place.id);
  const at = inUse.indexOf(p.id);
  /** The list with this place one spot up (-1) or down (+1); places not in use keep the end. */
  const moved = (by: -1 | 1) => {
    const ids = [...inUse];
    const other = ids[at + by];
    if (other === undefined) return null;
    ids[at + by] = p.id;
    ids[at] = other;
    return [...ids, ...view.notInUse.map((x) => x.id)];
  };
  const before = data.places.map((x) => x.id);

  return (
    <>
      {back}
      <h1>{p.name}</h1>
      <section className="card stack">
        <div>
          <h3>Balance</h3>
          <p className="big" data-testid="place-balance">
            {p.balanceMinor === null
              ? "No balance yet"
              : withCounted(p.balanceMinor, line?.countedMinor ?? null, p, spending)}
          </p>
          <p className="tiny mute">
            {[
              KIND_LABEL[p.kind],
              setOn(p, data.settings.homeTimeZone),
              p.archived ? "Not in use: counted nowhere" : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {sinceMinor !== 0 && p.typedMinor !== null && (
            <p className="tiny mute" data-testid="place-since">
              {formatMoney(p.typedMinor, p.currency)} when set ·{" "}
              {formatMoney(Math.abs(sinceMinor), p.currency)} {sinceMinor < 0 ? "out" : "in"} since
            </p>
          )}
        </div>
        {line && p.balanceMinor !== null && (
          <div className="li">
            <span className="grow mute">Can spend</span>
            <b data-testid="place-can-spend">
              {withCounted(line.canSpendMinor, line.canSpendCountedMinor, p, spending)}
            </b>
          </div>
        )}
        <BalanceField
          label="It holds now"
          currency={p.currency}
          text={text}
          onChange={setText}
          hint="Spends and payments move it by themselves. Type it when the bank app or your wallet says something else."
        />
        <button
          type="button"
          className="btn pri"
          disabled={busy || typed === null}
          onClick={async () => {
            if (typed !== null && (await run(() => actions.setBalance(p, typed)))) setText("");
          }}
        >
          Set balance
        </button>
      </section>

      {!p.archived && (
        <section className="card stack" data-testid="place-alert">
          <div>
            <h3>Alert below</h3>
            <p className="small" data-testid="place-alert-now">
              {p.alertBelowMinor === null ? "No alert" : formatMoney(p.alertBelowMinor, p.currency)}
            </p>
            <p className="tiny mute">
              A reminder every morning and evening while the balance is below this. Turn it off in Settings ›
              Reminders › Low balance.
            </p>
          </div>
          <BalanceField label="Alert below" currency={p.currency} text={alertText} onChange={setAlertText} />
          <div className="row">
            <button
              type="button"
              className="btn grow"
              disabled={busy || alertTyped === null || !isAlertBelow(alertTyped)}
              onClick={async () => {
                if (alertTyped !== null && (await run(() => actions.setAlert(p, alertTyped))))
                  setAlertText("");
              }}
            >
              Save alert
            </button>
            {p.alertBelowMinor !== null && (
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => run(() => actions.setAlert(p, null))}
              >
                No alert
              </button>
            )}
          </div>
        </section>
      )}

      <section className="card stack">
        {nameField}
        <KindChoice value={kind} onChange={setKind} />
        {changed && (
          <button
            type="button"
            className="btn"
            disabled={busy || problems.length > 0}
            onClick={() => run(() => actions.change(p, { name: name.trim(), kind }))}
          >
            Save changes
          </button>
        )}
      </section>

      {at >= 0 && inUse.length > 1 && (
        <div className="row">
          {([-1, 1] as const).map((by) => {
            const ids = moved(by);
            return (
              <button
                key={by}
                type="button"
                className="btn grow"
                disabled={busy || !ids}
                onClick={() => ids && run(() => actions.reorder(ids, before))}
              >
                {by < 0 ? "Move up" : "Move down"}
              </button>
            );
          })}
        </div>
      )}

      {failed && <p className="error">Not done. Check the connection and try again.</p>}

      <div className="row">
        <button
          type="button"
          className="btn grow"
          disabled={busy}
          onClick={() => run(() => (p.archived ? actions.useAgain(p) : actions.stop(p)))}
        >
          {p.archived ? "Use this place again" : "Stop using this place"}
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => {
            // A place with a balance typed asks once more before it goes.
            if (p.balanceMinor !== null && !confirming) setConfirming(true);
            else run(() => actions.remove(p, p.balanceMinor !== null), true);
          }}
        >
          {confirming ? "Yes, delete it" : "Delete"}
        </button>
      </div>
      {confirming && (
        <p className="tiny mute" role="alert">
          Its balance goes with it and can't be brought back. Nothing else changes.
        </p>
      )}
    </>
  );
}
