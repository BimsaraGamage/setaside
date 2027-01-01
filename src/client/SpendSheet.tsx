import { type CSSProperties, useMemo, useState } from "react";
import {
  addDays,
  checkSpend,
  formatMoney,
  hasNoAmount,
  minorDigits,
  NOTE_MAX,
  parseAmount,
  potView,
  timeIn,
  todayView,
} from "../money";
import { currencyContext } from "./CurrencyChoice";
import { dayLabel, entriesOf, potEntry, type Ready, type Spend, useTimeOfDay } from "./data";
import { newId } from "./id";
import { lastPlace, placesFor, rememberPlace } from "./last-place";
import { Envelope, Money, paperOf } from "./Paper";
import type { SpendActions } from "./spend-actions";
import type { SpendPrefill } from "./ToldCards";

/** Days a spend can be dated: today back to the cycle's first day (spec 2). */
export function cycleDays(today: string, startedOn: string): string[] {
  const out: string[] = [];
  for (let d = today; d >= startedOn && out.length < 62; d = addDays(d, -1)) out.push(d);
  return out;
}

export function dayName(day: string, today: string): string {
  if (day === today) return "Today";
  if (day === addDays(today, -1)) return "Yesterday";
  return dayLabel(day);
}

const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "⌫"] as const;

/** On opening, a pot further along the line than the sheet is wide shows at once. */
const showPicked = (line: HTMLElement | null) => {
  const picked = line?.querySelector<HTMLElement>("[aria-pressed=true]");
  if (line && picked && picked.offsetLeft > 0)
    line.scrollLeft = picked.offsetLeft + picked.offsetWidth - line.clientWidth + 48;
};

/** One line that slides sideways: Free money or a pot. On the spend sheet, and on a card Tell it shows (SAB-215). */
export function PotsLine({
  pots,
  potId,
  onPick,
  disabled,
}: {
  pots: { id: string; name: string }[];
  potId: string | null;
  onPick: (potId: string | null) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset className="pots-line" aria-label="Spend from" ref={showPicked} disabled={disabled}>
      <button
        type="button"
        className="btn paper plum"
        aria-pressed={potId === null}
        onClick={() => onPick(null)}
      >
        Free money
      </button>
      {pots.map((p) => (
        <button
          key={p.id}
          type="button"
          className={`btn paper ${paperOf(p.name)}`}
          aria-pressed={potId === p.id}
          onClick={() => onPick(p.id)}
        >
          {p.name}
        </button>
      ))}
    </fieldset>
  );
}

/** Minor units back to the text the number pad shows ("1850.5"). */
export function toText(minor: number, currency: string): string {
  const digits = minorDigits(currency);
  const whole = Math.floor(minor / 10 ** digits);
  const frac = String(minor % 10 ** digits)
    .padStart(digits, "0")
    .replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : String(whole);
}

/**
 * The spend sheet (spec 10): date chip, the amount and the live "left today" (or "from <pot> pot") line on
 * the envelope it comes out of, the number pad and Save fixed at the bottom while the rest scrolls, the place it is paid from (starts on
 * the one used last; hidden without places and on a card), note, Free money or a pot, Card
 * (with the card choice when there are several, item 18), One-off, Finish later beside Save (SAB-76).
 * Opened with a spend, it edits it and can delete it; opened with a spend to finish, Save finishes it.
 */
export function SpendSheet({
  data,
  today,
  editing,
  actions,
  offline = false,
  prefill,
  onTell,
  onSplit,
  onClose,
}: {
  data: Ready;
  today: string;
  editing?: Spend;
  actions: SpendActions;
  /** A new spend filled in from Tell it (SAB-121): Change on its card, or the form when it couldn't read. */
  prefill?: SpendPrefill;
  /** Opens Tell it in place of this sheet. */
  onTell?: () => void;
  /** The server can't be reached: a saved spend waits for a connection (spec 11). */
  offline?: boolean;
  /** Split with others was tapped: its page opens next. */
  onSplit?: () => void;
  onClose: () => void;
}) {
  const spendCur = data.settings.spendingCurrency;
  // A spend to finish with no amount yet (SAB-83) opens with the amount empty.
  const [text, setText] = useState(
    editing && !hasNoAmount(editing)
      ? toText(editing.amountMinor, editing.currency)
      : (prefill?.amountText ?? ""),
  );
  // A spend that needs a look may have a day before this cycle: it starts on today then (item 24).
  const [spentOn, setSpentOn] = useState(() => {
    const on = editing?.spentOn ?? prefill?.spentOn;
    return on && on >= data.cycle.startedOn && on <= today ? on : today;
  });
  // Time of day (SAB-109): a new spend follows the clock until changed and gets the save time; a changed
  // one keeps its own. Emptied, it has none (older spends have none too).
  const zone = data.settings.homeTimeZone;
  const clock = useTimeOfDay(zone);
  const [timePick, setTimePick] = useState<string | null | undefined>(
    editing ? (editing.spentAt ?? null) : prefill?.spentAt,
  );
  // Only unsent spends can be changed offline (spec 11).
  const waits = offline && editing !== undefined && !editing.unsent;
  const [note, setNote] = useState(editing?.note ?? prefill?.note ?? "");
  // Spends default to free money; one tap switches to a pot (spec 4).
  const [potId, setPotId] = useState<string | null>(editing?.potId ?? prefill?.potId ?? null);
  // One-off: still uses free money, left out of the spending speed (spec 7).
  const [oneOff, setOneOff] = useState(editing?.oneOff ?? prefill?.oneOff ?? false);
  // Finish later (SAB-76): always starts off, so saving a spend to finish finishes it.
  const [toFinish, setToFinish] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const days = useMemo(() => cycleDays(today, data.cycle.startedOn), [today, data.cycle.startedOn]);

  // Pots to choose from: those in use, and a stopped one this spend is already in.
  const choices = data.pots.filter((p) => !p.archived || p.id === editing?.potId);
  const pot = data.pots.find((p) => p.id === potId);
  // A spend is in its pot's currency (a salary-currency pot's, spec 8), else the spending currency.
  const cur = pot?.currency ?? spendCur;
  const amountMinor = parseAmount(text, cur) ?? 0;
  // Card toggle (spec 9): cards in use in the spend's currency, and a stopped one it is already on.
  const cards = data.cards.filter((k) => k.currency === cur && (!k.archived || k.id === editing?.cardId));
  const [cardChoice, setCardChoice] = useState<string | null>(editing?.cardId ?? prefill?.cardId ?? null);
  const cardId = cards.some((k) => k.id === cardChoice) ? cardChoice : null;
  // The place it is paid from (spec 6): the one used last, no extra tap. A card spend moves no place.
  const placeChoices = placesFor(data.places, cur, editing?.placeId);
  const [placeChoice, setPlaceChoice] = useState<string | null | undefined>(
    editing ? (editing.placeId ?? null) : prefill?.placeId,
  );
  const placePicked =
    placeChoice === null || placeChoices.some((p) => p.id === placeChoice)
      ? placeChoice
      : editing
        ? null
        : undefined;
  const placeId =
    cardId !== null ? null : placePicked === undefined ? lastPlace(data.places, cur) : placePicked;
  // A spend the balances already miss (Where my money is, SAB-151): kept on No place, and not the next one's start.
  const missed = !editing && prefill?.placeId === null && placeId === null && cardId === null;
  const draft = {
    spentOn,
    spentAt: timePick === undefined ? clock : timePick,
    amountMinor,
    note: note.trim() || null,
    currency: cur,
    potId,
    cardId,
    placeId,
    oneOff,
    // With Finish later on the amount may be left empty (SAB-83).
    toFinish,
  };
  const problems = checkSpend(draft, {
    today,
    cycleStartedOn: data.cycle.startedOn,
    ...currencyContext(data),
    pots: data.pots,
    keepPotId: editing?.potId,
    cards: data.cards,
    keepCardId: editing?.cardId,
    places: data.places,
    keepPlaceId: editing?.placeId,
  });

  // The live line: today's numbers as they will be after this spend is saved.
  const others = data.spends.filter((s) => s.id !== editing?.id);
  const spendsAfter = amountMinor > 0 ? [...others, { ...draft, id: "draft" }] : others;
  const after = todayView({ ...entriesOf(data), spends: spendsAfter }, today);
  const potAfter = pot ? potView(potEntry(pot), spendsAfter) : null;
  const money = (m: number) => formatMoney(m, spendCur);
  const amountShown = money(text ? amountMinor : 0);
  const todayLine =
    after.leftTodayMinor < 0
      ? `Over today by ${money(-after.leftTodayMinor)}`
      : `${money(after.leftTodayMinor)} left today after this`;
  // One line always (SAB-105): a long pot name is cut short, the money part never is.
  const liveLine = !pot ? (
    todayLine
  ) : potAfter && potAfter.overMinor === 0 ? (
    <>
      <span className="cut">From {pot.name} pot</span>
      <span>&nbsp;· {formatMoney(potAfter.leftMinor, cur)} left in it</span>
    </>
  ) : (
    <>
      <span className="cut">{pot.name} used up</span>
      <span>&nbsp;· {todayLine}</span>
    </>
  );

  function press(k: (typeof keys)[number]) {
    setFailed(false);
    if (k === "⌫") return setText((t) => t.slice(0, -1));
    const next = text === "0" && k !== "." ? k : text + k;
    if (k === "." && (text.includes(".") || minorDigits(cur) === 0)) return;
    if (parseAmount(next === "." ? "0." : next.replace(/\.$/, ""), cur) === null) return;
    setText(next);
  }

  async function run(job: () => Promise<boolean>) {
    setBusy(true);
    setFailed(false);
    const ok = await job();
    setBusy(false);
    if (ok) onClose();
    else setFailed(true);
  }

  const save = () => {
    const spentAt = timePick === undefined ? timeIn(zone, Date.now()) : timePick;
    // The bank's figure is of the card its message named: it stays only with that card (SAB-212).
    const from = editing ?? prefill;
    const left =
      cardId && from?.cardId === cardId && from.bankLeftAt
        ? { bankLeftMinor: from.bankLeftMinor, bankLeftAt: from.bankLeftAt }
        : {};
    const d = {
      spentOn,
      spentAt,
      amountMinor,
      note: draft.note,
      potId,
      cardId,
      placeId,
      oneOff,
      toFinish,
      ...left,
    };
    // The next spend starts on this place (a card spend leaves the choice as it was).
    if (cardId === null && placeChoices.length > 0 && !missed) rememberPlace(data.places, cur, placeId);
    return run(() =>
      editing ? actions.change(editing, cur, d) : actions.add(prefill?.id ?? newId(), cur, d),
    );
  };

  return (
    <div className="sheet-back" onClick={onClose} onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <section
        className="sheet spend-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sheet-h"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <div className="spend-top">
          {/* One row, its words smaller on a narrow phone, so Close stays on screen (SAB-124). */}
          <div className="row spend-head">
            <h2 id="sheet-h" className="grow">
              {editing ? "Change spend" : "Add a spend"}
            </h2>
            {!editing && onTell && (
              // Tell it (SAB-121): a sentence or two in plain words.
              <button type="button" className="btn ghost link" onClick={onTell}>
                Tell it
              </button>
            )}
            {!editing && !offline && (
              // A shared bill (SAB-91): its own page makes the spend and what each person owes.
              <a
                className="btn ghost link"
                href="#Split"
                onClick={() => {
                  onSplit?.();
                  onClose();
                }}
              >
                Split with others
              </a>
            )}
            <button type="button" className="btn ghost shut" aria-label="Close" onClick={onClose}>
              ✕
            </button>
          </div>

          <div className="row wrap spend-when">
            <label className="chip">
              <span className="sr">Date</span>
              <select value={spentOn} onChange={(e) => setSpentOn(e.target.value)} aria-label="Date">
                {days.map((d) => (
                  <option key={d} value={d}>
                    {dayName(d, today)}
                  </option>
                ))}
              </select>
            </label>
            <label className="chip">
              <span className="sr">Time</span>
              <input
                type="time"
                aria-label="Time"
                value={timePick === undefined ? clock : (timePick ?? "")}
                onChange={(e) => setTimePick(e.target.value || null)}
              />
            </label>
            {placeChoices.length > 0 && cardId === null && (
              <label className="chip">
                <span className="sr">Paid from</span>
                <select
                  value={placeId ?? ""}
                  onChange={(e) => setPlaceChoice(e.target.value || null)}
                  aria-label="Paid from"
                >
                  {placeChoices.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                  <option value="">No place</option>
                </select>
              </label>
            )}
          </div>
          {missed && placeChoices.length > 0 && (
            <p className="tiny mute" data-testid="sheet-missed">
              No place: your balances already show this money gone.
            </p>
          )}

          {/* The amount is a note in the envelope it comes out of: plum for free money, else the pot's own paper. */}
          <Envelope
            paper={pot ? paperOf(pot.name) : "plum"}
            size="hero"
            note={
              <p className="amount" data-testid="sheet-amount">
                <span
                  className={text ? undefined : "mute"}
                  style={{ "--chars": amountShown.length } as CSSProperties}
                >
                  <Money>{amountShown}</Money>
                </span>
              </p>
            }
          >
            {/* Two lines in one place, both always there and one of them hidden, so nothing under them ever
              moves while typing (SAB-105): what is left after this, or, while the amount is empty, how to
              save (SAB-84). A spend to finish may be saved with none (SAB-83): then neither shows. */}
            <div className="one-of">
              <p
                className={`small live-line ${after.leftTodayMinor < 0 && (!pot || potAfter?.overMinor) ? "bad" : ""}`}
                data-testid="sheet-left"
                style={amountMinor > 0 ? undefined : { visibility: "hidden" }}
              >
                {liveLine}
              </p>
              <p
                className="tiny save-hint"
                data-testid="save-hint"
                style={
                  !toFinish && amountMinor === 0 && problems.length === 1 && problems[0] === "amount"
                    ? undefined
                    : { visibility: "hidden" }
                }
              >
                Enter an amount, or tick Finish later to add it later
              </p>
            </div>
          </Envelope>

          {choices.length > 0 && <PotsLine pots={choices} potId={potId} onPick={setPotId} />}

          <label className="field">
            <span className="sr">Note</span>
            <input
              placeholder="Note (optional)"
              aria-label="Note"
              value={note}
              maxLength={NOTE_MAX}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>

          <div className="card spend-more">
            {cards.length > 0 && (
              <label className="li">
                <span className="grow">
                  Card
                  <span className="tiny mute block">
                    Held for the card bill; paying the bill takes nothing more
                  </span>
                </span>
                <span className="switch">
                  <input
                    type="checkbox"
                    checked={cardId !== null}
                    onChange={(e) => setCardChoice(e.target.checked ? (cards[0]?.id ?? null) : null)}
                  />
                </span>
              </label>
            )}
            {cardId !== null && cards.length > 1 && (
              <fieldset className="chips" aria-label="Card">
                {cards.map((k) => (
                  <button
                    key={k.id}
                    type="button"
                    className="btn"
                    aria-pressed={cardId === k.id}
                    onClick={() => setCardChoice(k.id)}
                  >
                    {k.name}
                  </button>
                ))}
              </fieldset>
            )}
            <label className="li">
              <span className="grow">
                One-off
                <span className="tiny mute block">Left out of your spending speed</span>
              </span>
              <span className="switch">
                <input type="checkbox" checked={oneOff} onChange={(e) => setOneOff(e.target.checked)} />
              </span>
            </label>
          </div>
        </div>
        <div className="spend-dock">
          <div className="pad">
            {keys.map((k) => (
              <button
                key={k}
                type="button"
                className="btn"
                aria-label={k === "⌫" ? "Delete digit" : k === "." ? "Point" : k}
                disabled={k === "." && minorDigits(cur) === 0}
                onClick={() => press(k)}
              >
                {k}
              </button>
            ))}
          </div>

          {failed && <p className="error">Not saved. Check the connection and try again.</p>}
          {waits && (
            <p className="small mute" data-testid="waits">
              Offline: saved spends can be changed when you're back online.
            </p>
          )}

          <div className="row">
            {editing && (
              <button
                type="button"
                className="btn"
                disabled={busy || waits}
                onClick={() => run(() => actions.remove(editing))}
              >
                Delete
              </button>
            )}
            {/* Next to Save (SAB-77): a quick save is amount, Finish later, Save; no extra height. */}
            <label className="row check finish-later">
              <input type="checkbox" checked={toFinish} onChange={(e) => setToFinish(e.target.checked)} />
              Finish later
            </label>
            <button
              type="button"
              className="btn pri grow"
              disabled={busy || waits || problems.length > 0}
              onClick={save}
            >
              Save
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
