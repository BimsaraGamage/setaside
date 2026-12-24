import { useState } from "react";
import {
  checkPayment,
  coveredMinor,
  formatMoney,
  otherCurrency,
  parseAmount,
  paymentCovers,
  stillToPayMinor,
  todayView,
} from "../money";
import { CurrencyChoice } from "./CurrencyChoice";
import type { CommitmentActions } from "./commitment-actions";
import { type Commitment, dayLabel, entriesOf, type Payment, type Ready, useToday } from "./data";
import { unlessKept } from "./GoalsKept";
import { newId } from "./id";
import { lastPlace, placesFor, rememberPlace } from "./last-place";
import { BackLink, moveOn } from "./nav";
import { Envelope, Money, paperOf } from "./Paper";
import { PutTowardWorking, putTowardNow } from "./PutToward";
import type { SavingsActions } from "./Savings";
import { toText } from "./SpendSheet";

/** "Paid Rs 700 more than planned", "Rs 500 less than planned", or "As planned". */
export function plannedGap(paid: number, planned: number, currency: string): string {
  if (paid > planned) return `${formatMoney(paid - planned, currency)} more than planned`;
  if (paid < planned) return `${formatMoney(planned - paid, currency)} less than planned`;
  return "As planned";
}

/**
 * Pay (spec 3, 10): amount, currency, date, the place it is paid from (starts on the
 * one used last; none for a move to savings), a note when paid more, less or in the
 * other currency, and the new daily allowance before saving. "This finishes it"
 * follows the amount (on when it covers what is still to pay) until the user flips it.
 * Paid in the other currency (spec 8): it covers the commitment at the counting rate.
 * Opened with a payment, it changes or deletes that payment instead.
 */
export function PayPage({
  data,
  commitment: c,
  editing,
  actions,
  savings,
  offline = false,
}: {
  data: Ready;
  commitment: Commitment;
  editing?: Payment;
  actions: CommitmentActions;
  /** Counts money the places hold past what the app counts (SAB-129). */
  savings: SavingsActions;
  /** The server can't be reached: a saved payment waits for a connection (spec 11). */
  offline?: boolean;
}) {
  // Only unsent payments can be changed offline (spec 11).
  const waits = offline && editing !== undefined && !editing.unsent;
  const cur = c.currency;
  const spendCur = data.settings.spendingCurrency;
  const countingRate = data.settings.countingRate;
  const today = useToday(data.settings.homeTimeZone);
  const still = stillToPayMinor(c);
  // A savings set-aside is moved to savings, not paid (item 10), and only in its own currency.
  const saving = c.kind === "savings" || c.kind === "savings_payback";
  const paidWord = saving ? "moved" : "paid";
  const two = otherCurrency(data.settings);
  // A card bill pays its card in the card's currency (item 18): its money is held from card spends.
  const cardBill = c.kind === "card_bill";
  const other = two === null || saving || cardBill ? null : cur === spendCur ? two : spendCur;
  // A move with the set-asides past the money there is (SAB-128): what can move now with the rest covered.
  const put = saving && !editing ? putTowardNow(data, c) : null;
  const movable = put?.nowMinor ?? still;
  const short = movable < still;
  const [payCur, setPayCur] = useState(editing?.currency ?? cur);
  // Null: not typed yet, so it follows what can move now.
  const [typed, setText] = useState<string | null>(
    editing ? toText(editing.amountMinor, editing.currency) : null,
  );
  const text = typed ?? (movable > 0 ? toText(movable, cur) : "");
  const [paidOn, setPaidOn] = useState(editing?.paidOn ?? today);
  const [finishChoice, setFinishChoice] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const amountMinor = parseAmount(text, payCur) ?? 0;
  // The place it is paid from (spec 6), in the currency paid in. Moved to savings, the money stays where it is.
  const placeChoices = saving ? [] : placesFor(data.places, payCur, editing?.placeId);
  const [placeChoice, setPlaceChoice] = useState<string | null | undefined>(
    editing ? (editing.placeId ?? null) : undefined,
  );
  const placePicked =
    placeChoice === null || placeChoices.some((p) => p.id === placeChoice)
      ? placeChoice
      : editing
        ? null
        : undefined;
  const placeId = saving ? null : placePicked === undefined ? lastPlace(data.places, payCur) : placePicked;
  const draft = { amountMinor, paidOn, currency: payCur, placeId };
  const problems = checkPayment(draft, {
    today,
    cycleStartedOn: data.cycle.startedOn,
    currency: cur,
    otherCurrency: editing && editing.currency !== cur ? editing.currency : other,
    places: data.places,
    keepPlaceId: editing?.placeId,
    noPlace: saving,
  });
  const inOther = payCur !== cur;
  const covers = paymentCovers(amountMinor, payCur, cur, { spendingCurrency: spendCur, countingRate });
  const others = c.payments.filter((p) => p.id !== editing?.id);
  const finish = editing ? c.state === "finished" : (finishChoice ?? covers >= still);
  const payments = amountMinor > 0 ? [...others, { ...draft, coversMinor: inOther ? covers : null }] : others;
  const after = { ...c, payments, state: finish ? ("finished" as const) : c.state };
  const totalPaid = coveredMinor(after);
  const view = todayView(
    { ...entriesOf(data), commitments: data.commitments.map((k) => (k.id === c.id ? after : k)) },
    today,
  );
  const back = () => moveOn(`Commitment/${c.id}`);

  async function run(job: () => Promise<boolean>) {
    setBusy(true);
    setFailed(false);
    const ok = await unlessKept(job);
    setBusy(false);
    if (ok === "kept") return;
    if (ok) back();
    else setFailed(true);
  }

  return (
    <>
      <div className="row">
        <BackLink parent={`Commitment/${c.id}`} />
      </div>
      <h1>
        {editing ? (saving ? "Change move" : "Change payment") : saving ? "Move to savings" : "Pay"} ·{" "}
        {c.name}
      </h1>
      {/* Paying, the note sinks by what is typed; a payment made is on the note itself. */}
      <Envelope
        paper={paperOf(c.name)}
        up={editing ? 1 : (still - covers) / Math.max(1, c.plannedMinor)}
        note={
          <p>
            <b className="lg">
              <Money>
                {editing ? formatMoney(editing.amountMinor, editing.currency) : formatMoney(still, cur)}
              </Money>
            </b>{" "}
            {editing ? `${paidWord} ${dayLabel(editing.paidOn)}` : `still to ${saving ? "move" : "pay"}`}
          </p>
        }
      >
        <p className="small">
          Planned {formatMoney(c.plannedMinor, cur)} · due {dayLabel(c.dueOn)}
          {c.payments.length > 0 && (
            <>
              {" "}
              · {paidWord} so far {formatMoney(coveredMinor(c), cur)}
            </>
          )}
        </p>
      </Envelope>
      {put && short && (
        <section className="card stack" data-testid="not-enough">
          <b>Not enough to move all of it yet</b>
          <div className="li">
            <span className="grow">
              You can move now
              <span className="tiny mute block">
                {movable > 0
                  ? "The rest of what you set aside stays covered."
                  : "Your other set-asides need the money."}
              </span>
            </span>
            <b data-testid="move-now">{formatMoney(movable, cur)}</b>
          </div>
          <div className="li">
            <span className="grow">
              Stays to move
              <span className="tiny mute block">Move it later, when there is more money.</span>
            </span>
            <b data-testid="stays-to-move">{formatMoney(still - movable, cur)}</b>
          </div>
          <PutTowardWorking data={data} put={put} currency={cur} />
          {put.countMinor > 0 && (
            <div className="stack" data-testid="count-not-entered">
              <p className="small">
                Your places hold money the app does not count yet: income not entered? Count{" "}
                {formatMoney(put.countMinor, cur)} of it, and more of this can move now.
              </p>
              <button
                type="button"
                className="btn"
                disabled={busy || offline}
                onClick={async () => {
                  setBusy(true);
                  setFailed(false);
                  const counted = await savings.countNotEntered(put.countMinor, cur);
                  setBusy(false);
                  if (counted) setText(null);
                  else setFailed(true);
                }}
              >
                Count {formatMoney(put.countMinor, cur)}
              </button>
            </div>
          )}
        </section>
      )}
      <section className="card stack">
        {other && (
          <CurrencyChoice
            label="Paid in"
            currencies={[cur, other]}
            value={payCur}
            onChange={(next) => {
              const minor = parseAmount(text, payCur);
              setPayCur(next);
              if (minor !== null) setText(toText(minor, next));
            }}
          />
        )}
        <label className="field">
          Amount {paidWord} ({payCur})
          <input
            value={text}
            inputMode="decimal"
            placeholder="0"
            onChange={(e) => {
              const t = e.target.value;
              if (t === "" || parseAmount(t.replace(/\.$/, ""), payCur) !== null) setText(t);
            }}
          />
        </label>
        <label className="field">
          {saving ? "Moved on" : "Paid on"}
          <input
            type="date"
            value={paidOn}
            min={data.cycle.startedOn}
            max={today}
            required
            onChange={(e) => setPaidOn(e.target.value)}
          />
        </label>
        {placeChoices.length > 0 && (
          <label className="field">
            Paid from
            <select value={placeId ?? ""} onChange={(e) => setPlaceChoice(e.target.value || null)}>
              {placeChoices.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
              <option value="">No place</option>
            </select>
          </label>
        )}
        {!editing && (
          <label className="row check">
            <input type="checkbox" checked={finish} onChange={(e) => setFinishChoice(e.target.checked)} />
            <span className="grow">This finishes it</span>
          </label>
        )}
        {inOther && amountMinor > 0 && (
          <p className="small" data-testid="pay-other">
            {countingRate
              ? `Paid in ${payCur}: counts as ${formatMoney(covers, cur)} at ${countingRate} ${spendCur} per ${two}. The ${formatMoney(amountMinor, payCur)} comes out of your ${payCur}.`
              : `No counting rate yet: set one to count this against the ${cur} amount.`}
          </p>
        )}
        <p className="small" data-testid="pay-note">
          {finish
            ? plannedGap(totalPaid, c.plannedMinor, cur)
            : `Still to ${saving ? "move" : "pay"} after this: ${formatMoney(Math.max(0, c.plannedMinor - totalPaid), cur)}`}
        </p>
        {cardBill && (
          <p className="tiny mute" data-testid="pay-held">
            Paid from the money held for the card: free money stays the same. The rest stays owed on the card.
          </p>
        )}
        <p className="small" data-testid="pay-after">
          You can spend today after this: <b>{formatMoney(view.allowanceMinor, spendCur)}</b>
        </p>
      </section>

      {failed && <p className="error">Not saved. Check the connection and try again.</p>}
      {waits && (
        <p className="small mute" data-testid="waits">
          Offline: saved payments can be changed when you're back online.
        </p>
      )}

      <div className="row">
        {editing && (
          <button
            type="button"
            className="btn"
            disabled={busy || waits}
            onClick={() => run(() => actions.removePayment(c, editing))}
          >
            Delete
          </button>
        )}
        <button
          type="button"
          className="btn pri grow"
          disabled={busy || waits || problems.length > 0}
          onClick={() => {
            // The next payment in this currency starts on this place.
            if (placeChoices.length > 0) rememberPlace(data.places, payCur, placeId);
            run(() =>
              editing ? actions.changePayment(editing, draft) : actions.pay(c, newId(), draft, finish),
            );
          }}
        >
          {editing ? "Save" : saving ? "Move" : "Pay"}
        </button>
      </div>
    </>
  );
}
