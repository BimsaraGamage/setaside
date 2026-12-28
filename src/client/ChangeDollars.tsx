import { Fragment, useState } from "react";
import { checkConversion, conversionSplit, formatMoney, parseAmount, parseRate, todayView } from "../money";
import type { HelperCard } from "../money/helper-card";
import { api } from "./api";
import { currencyContext } from "./CurrencyChoice";
import { type Conversion, dayLabel, entriesOf, type Ready, useToday } from "./data";
import { type KeepAsk, keepGoals, raise, unlessKept } from "./GoalsKept";
import { newId } from "./id";
import { BackLink } from "./nav";
import { Money } from "./Paper";
import { PlaceChoice, usePlaceChoice } from "./PlaceChoice";
import { toText } from "./SpendSheet";
import type { Toaster } from "./toast";

const ok = async (res: Promise<Response | { ok: boolean }>) => (await res.catch(() => null))?.ok ?? false;

/** Dollars given, rupees received, the day, and the places they came out of and went into (spec 6). */
interface ConversionDraft {
  givenMinor: number;
  receivedMinor: number;
  doneOn: string;
  fromPlaceId?: string | null;
  toPlaceId?: string | null;
}

const addConversion = (json: ConversionDraft & { id: string }) => ok(api.api.conversions.$post({ json }));
/** Its rate gain leaves savings with it, so it may ask first (SAB-138). */
const removeConversion = (id: string, ask: KeepAsk) =>
  keepGoals(ask, (lower) => api.api.conversions[":id"].$delete({ param: { id }, json: { lower } }));

/** The same conversion again, for Undo of a remove: same id, day and places. */
const putBack = (c: Conversion) =>
  addConversion({
    id: c.id,
    givenMinor: c.givenMinor,
    receivedMinor: c.receivedMinor,
    doneOn: c.doneOn,
    fromPlaceId: c.fromPlaceId ?? null,
    toPlaceId: c.toPlaceId ?? null,
  });

/** Change dollars: each save or remove shows a toast with Undo (spec 2: the only undo is on screen). */
export function conversionActions({ done }: Toaster) {
  return {
    add: (c: ConversionDraft, text: string, id = newId(), onUndone?: () => void) => {
      return addConversion({ id, ...c }).then((saved) =>
        done(saved, {
          text,
          undo: async () => {
            const { ok } = await removeConversion(id, { title: "Undo this change?", yes: "Undo" });
            if (ok) onUndone?.();
            return ok;
          },
        }),
      );
    },
    /** Removes a conversion of this cycle from the list (SAB-94); Undo puts it back. */
    remove: (c: Conversion) =>
      removeConversion(c.id, { title: "Remove this conversion?", yes: "Remove" }).then(({ ok, lowered }) =>
        done(ok, { text: "Conversion removed", undo: async () => (await putBack(c)) && raise(lowered) }),
      ),
  };
}

export type ConversionActions = ReturnType<typeof conversionActions>;

/** "1 USD = 302.5 LKR". */
const rateLabel = (rate: string, from: string, to: string) => `1 ${from} = ${rate} ${to}`;

/** A rate gain (to savings) or loss (from free money) as a short line (spec 8). */
function gainLabel(gainMinor: number, currency: string): string | null {
  if (gainMinor > 0) return `Rate gain ${formatMoney(gainMinor, currency)} → savings`;
  if (gainMinor < 0) return `Rate loss ${formatMoney(-gainMinor, currency)} ← free money`;
  return null;
}

/**
 * Change dollars (spec 8, 10; item 16): dollars given, rupees received, date;
 * the live rate; how much covers rupee bills and how much goes to free money;
 * the rate gain or loss; the place the dollars came out of and the one the rupees
 * went into (spec 6). The counting rate with Set, and this cycle's conversions.
 */
export function ChangeDollarsPage({
  data,
  actions,
  onRate,
  missed = false,
  told,
}: {
  data: Ready;
  actions: ConversionActions;
  onRate: () => void;
  /** Opened for dollars changed and not entered (SAB-151): the places already show it, so it starts on No place. */
  missed?: boolean;
  /** Dollars changed, as the laptop read them in Tell it (SAB-197): filled in, and saved under the card's id. */
  told?: { card: HelperCard; onSaved: () => void; onUndone: () => void };
}) {
  const cur = data.settings.spendingCurrency;
  const salaryCur = data.settings.salaryCurrency;
  const today = useToday(data.settings.homeTimeZone);
  // Already saved from this card (the page opened again): nothing is filled in twice.
  const card =
    told?.card.currency === salaryCur && !data.conversions.some((c) => c.id === told.card.id)
      ? told.card
      : null;
  const [givenText, setGivenText] = useState(card?.amountMinor ? toText(card.amountMinor, salaryCur) : "");
  const [receivedText, setReceivedText] = useState(card?.gotMinor ? toText(card.gotMinor, cur) : "");
  const [doneOn, setDoneOn] = useState(card?.on ?? today);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const givenMinor = parseAmount(givenText, salaryCur) ?? 0;
  const receivedMinor = parseAmount(receivedText, cur) ?? 0;
  const input = { givenMinor, receivedMinor, doneOn };
  // The place the dollars came out of and the one the rupees went into (spec 6).
  const from = usePlaceChoice(
    data.places,
    salaryCur,
    "out",
    false,
    missed ? null : (card?.placeId ?? undefined),
  );
  const to = usePlaceChoice(data.places, cur, "in", false, missed ? null : (card?.toPlaceId ?? undefined));
  const problems = checkConversion(input, {
    ...currencyContext(data),
    cycleStartedOn: data.cycle.startedOn,
    today,
  });
  const entries = entriesOf(data);
  const split = conversionSplit(entries, givenMinor, receivedMinor);
  const ready = problems.length === 0 && split.rate !== null;
  const after = todayView(
    ready
      ? {
          ...entries,
          countingRate: split.rate,
          conversions: [...entries.conversions, { givenMinor, receivedMinor, gainMinor: split.gainMinor }],
        }
      : entries,
    today,
  );
  const gain = gainLabel(split.gainMinor, cur);

  async function save() {
    setBusy(true);
    setFailed(false);
    const text = `Changed ${formatMoney(givenMinor, salaryCur)} into ${formatMoney(receivedMinor, cur)}`;
    // Places the change was already out of are not where the next one starts.
    if (!missed || from.placeId !== null) from.remember();
    if (!missed || to.placeId !== null) to.remember();
    const saved = await actions.add(
      { ...input, fromPlaceId: from.placeId, toPlaceId: to.placeId },
      text,
      card?.id,
      card ? told?.onUndone : undefined,
    );
    setBusy(false);
    if (saved) {
      setGivenText("");
      setReceivedText("");
      if (card) told?.onSaved();
    } else setFailed(true);
  }

  const typed = (t: string, c: string) => t === "" || parseAmount(t.replace(/\.$/, ""), c) !== null;

  return (
    <>
      <div className="row">
        <BackLink parent="Money" />
      </div>
      <h1>Change {salaryCur}</h1>
      <section className="card stack">
        <label className="field">
          {salaryCur} given
          <input
            value={givenText}
            inputMode="decimal"
            autoComplete="off"
            placeholder="0"
            onChange={(e) => typed(e.target.value, salaryCur) && setGivenText(e.target.value)}
          />
        </label>
        <label className="field">
          {cur} received
          <input
            value={receivedText}
            inputMode="decimal"
            autoComplete="off"
            placeholder="0"
            onChange={(e) => typed(e.target.value, cur) && setReceivedText(e.target.value)}
          />
        </label>
        <label className="field">
          Date
          <input
            type="date"
            value={doneOn}
            min={data.cycle.startedOn}
            max={today}
            onChange={(e) => setDoneOn(e.target.value)}
          />
        </label>
        {problems.includes("done_on") && (
          <p className="tiny bad">Pick a day from {dayLabel(data.cycle.startedOn)} up to today.</p>
        )}
        <PlaceChoice label={`${salaryCur} from`} choice={from} />
        <PlaceChoice label={`${cur} into`} choice={to} />
        {ready && split.rate && (
          <div data-testid="conversion-split">
            <p className="li">
              <span className="grow">Rate</span>{" "}
              <b data-testid="conversion-rate">{rateLabel(split.rate, salaryCur, cur)}</b>
            </p>
            {split.coveredMinor > 0 && (
              <p className="li">
                <span className="grow">Covers {cur} bills</span>{" "}
                <b data-testid="conversion-covered">
                  <Money>{formatMoney(split.coveredMinor, cur)}</Money>
                </b>
              </p>
            )}
            <p className="li">
              <span className="grow">To free money</span>{" "}
              <b data-testid="conversion-free">
                <Money>{formatMoney(split.toFreeMinor, cur)}</Money>
              </b>
            </p>
            {gain && (
              <p className="li" data-testid="conversion-gain">
                {gain}
              </p>
            )}
            <p className="li" data-testid="conversion-after">
              <span className="grow">You can spend today after this</span>{" "}
              <b>
                <Money>{formatMoney(after.allowanceMinor, cur)}</Money>
              </b>
            </p>
          </div>
        )}
        {problems.includes("rate") && <p className="tiny bad">These amounts don't make a rate.</p>}
      </section>
      {failed && <p className="error">Not saved. Check the connection and try again.</p>}
      <div className="row">
        <button type="button" className="btn pri grow" disabled={busy || !ready} onClick={save}>
          Save
        </button>
      </div>
      {/* A new rate (a conversion, or Set) shows in the field: it starts again from it. */}
      <CountingRate key={data.settings.countingRate ?? ""} data={data} onRate={onRate} />
      <section className="card" aria-labelledby="conversions-h">
        <h3 id="conversions-h">This cycle's conversions</h3>
        {data.conversions.length === 0 ? (
          <p className="small mute">None yet.</p>
        ) : (
          <ConversionList data={data} actions={actions} from={salaryCur} to={cur} />
        )}
      </section>
    </>
  );
}

/** This cycle's conversions; tap one to remove it, with Undo in the toast (SAB-94). */
function ConversionList({
  data,
  actions,
  from,
  to,
}: {
  data: Ready;
  actions: ConversionActions;
  from: string;
  to: string;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      {data.conversions.map((c) => (
        <Fragment key={c.id}>
          <button
            type="button"
            className="li tap"
            aria-expanded={open === c.id}
            onClick={() => setOpen(open === c.id ? null : c.id)}
          >
            <ConversionLine c={c} from={from} to={to} />
          </button>
          {open === c.id && (
            <div className="row wrap row-do">
              <span className="tiny mute">Takes it off; the counting rate goes back to the one before.</span>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  await unlessKept(() => actions.remove(c));
                  setBusy(false);
                  setOpen(null);
                }}
              >
                Remove
              </button>
            </div>
          )}
        </Fragment>
      ))}
    </>
  );
}

function ConversionLine({ c, from, to }: { c: Conversion; from: string; to: string }) {
  const gain = gainLabel(c.gainMinor, to);
  return (
    <span className="grow">
      <Money>{formatMoney(c.givenMinor, from)}</Money> →{" "}
      <b>
        <Money>{formatMoney(c.receivedMinor, to)}</Money>
      </b>
      <span className="tiny mute block">
        {[dayLabel(c.doneOn), rateLabel(c.rate, from, to), gain].filter(Boolean).join(" · ")}
      </span>
    </span>
  );
}

/** The counting rate with Set (spec 8): the last conversion's rate, or one typed here or in Settings. */
function CountingRate({ data, onRate }: { data: Ready; onRate: () => void }) {
  const cur = data.settings.spendingCurrency;
  const salaryCur = data.settings.salaryCurrency;
  const now = data.settings.countingRate;
  const [text, setText] = useState(now ?? "");
  const rate = parseRate(text);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function set() {
    if (!rate) return;
    setBusy(true);
    setFailed(false);
    const saved = await ok(api.api["counting-rates"].$post({ json: { id: newId(), rate } }));
    setBusy(false);
    if (!saved) setFailed(true);
    onRate();
  }

  return (
    <section className="card stack" aria-labelledby="counting-rate-h">
      <h3 id="counting-rate-h">Counting rate</h3>
      <label className="field">
        {cur} for 1 {salaryCur}
        <input
          inputMode="decimal"
          autoComplete="off"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <span className="tiny mute">
          {salaryCur} not changed yet count toward free money at this rate. Each conversion sets it to the
          rate you got.
        </span>
        {text !== "" && rate === null && (
          <span className="tiny bad">Type a plain rate above zero, like 302.50.</span>
        )}
      </label>
      {failed && <p className="tiny bad">Not saved. Check the connection and try again.</p>}
      <button type="button" className="btn" disabled={busy || rate === null || rate === now} onClick={set}>
        Set
      </button>
    </section>
  );
}
