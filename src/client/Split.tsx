import { useState } from "react";
import {
  addDays,
  checkSplit,
  equalShares,
  formatMoney,
  NOTE_MAX,
  PERSON_NAME_MAX,
  parseAmount,
  type SplitInput,
  splitLeftMinor,
} from "../money";
import { api } from "./api";
import { dayLabel, type Ready, useToday } from "./data";
import { newId } from "./id";
import { AmountField } from "./People";
import { PlaceChoice, usePlaceChoice } from "./PlaceChoice";
import { cycleDays, dayName, toText } from "./SpendSheet";
import type { Toaster } from "./toast";

const ok = async (res: Promise<Response | { ok: boolean }>) => (await res.catch(() => null))?.ok ?? false;

/** What Split a bill sends (SAB-91): the checked split plus the ids of what it makes. */
export interface SplitDraft {
  input: SplitInput;
  placeId: string | null;
  currency: string;
  /** My share's spend: one-off by default (left out of spending speed). */
  oneOff: boolean;
}

const removeSplit = (id: string) => ok(api.api.splits[":id"].$delete({ param: { id } }));

/** Split a bill (spec 9): one save makes every entry; its toast's Undo deletes them as one. */
export function splitActions({ done }: Toaster) {
  return {
    add: (d: SplitDraft) => {
      const id = newId();
      const { input } = d;
      const paidBy =
        input.paidBy.kind === "me"
          ? { kind: "me" as const }
          : {
              kind: "other" as const,
              personName: input.paidBy.personName,
              backBy: input.paidBy.backBy,
              debtId: newId(),
              incomeId: newId(),
              paybackId: newId(),
            };
      const sent = ok(
        api.api.splits.$post({
          json: {
            id,
            what: input.what,
            on: input.on,
            totalMinor: input.totalMinor,
            myShareMinor: input.myShareMinor,
            spendId: newId(),
            placeId: d.placeId,
            oneOff: d.oneOff,
            paidBy,
            shares: input.shares.map((s) => ({ id: newId(), ...s })),
          },
        }),
      );
      const who =
        input.paidBy.kind === "me"
          ? `with ${input.shares.length === 1 ? input.shares[0]?.personName : `${input.shares.length} people`}`
          : `· you owe ${input.paidBy.personName.trim()} ${formatMoney(input.myShareMinor, d.currency)}`;
      return sent.then((ok) =>
        done(ok, {
          text: `Split ${formatMoney(input.totalMinor, d.currency)} ${who}`,
          undo: () => removeSplit(id),
        }),
      );
    },
  };
}

export type SplitActions = ReturnType<typeof splitActions>;

interface Row {
  key: string;
  name: string;
  /** Typed shares only. */
  text: string;
  /** Its own back-by date; undefined follows the split's. */
  backBy?: string;
}

const newRow = (): Row => ({ key: newId(), name: "", text: "" });

/**
 * Split a bill (SAB-91, spec 9, 10): what, total, who paid, the shares (equal or typed,
 * adding up) and a back-by date for the split, changeable per person.
 */
export function SplitPage({ data, actions }: { data: Ready; actions: SplitActions }) {
  const cur = data.settings.spendingCurrency;
  const today = useToday(data.settings.homeTimeZone);
  const days = cycleDays(today, data.cycle.startedOn);
  const [what, setWhat] = useState("");
  const [totalText, setTotalText] = useState("");
  const [on, setOn] = useState(today);
  const [paidByMe, setPaidByMe] = useState(true);
  const [payer, setPayer] = useState("");
  /** The split's back-by date: a week after the bill by default; "" for none. */
  const [backBy, setBackBy] = useState<string | undefined>(undefined);
  const [equal, setEqual] = useState(true);
  const [myText, setMyText] = useState("");
  const [rows, setRows] = useState<Row[]>([newRow()]);
  /** Someone else paid: how many shared it (me included), for the equal share. */
  const [sharedBy, setSharedBy] = useState(2);
  const [oneOff, setOneOff] = useState(true);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const place = usePlaceChoice(data.places, cur, "out", !paidByMe);

  const totalMinor = parseAmount(totalText, cur) ?? 0;
  const splitBackBy = backBy ?? addDays(on, 7);
  const rowBackBy = (r: Row) => {
    const d = r.backBy ?? splitBackBy;
    return d === "" ? null : d;
  };
  const even = equalShares(totalMinor, paidByMe ? rows.length + 1 : Math.max(sharedBy, 1));
  const myShareMinor = equal ? (even[0] ?? 0) : (parseAmount(myText, cur) ?? 0);
  const shares = paidByMe
    ? rows.map((r, i) => ({
        personName: r.name,
        amountMinor: equal ? (even[i + 1] ?? 0) : (parseAmount(r.text, cur) ?? 0),
        backBy: rowBackBy(r),
      }))
    : [];
  const input: SplitInput = {
    what,
    on,
    totalMinor,
    myShareMinor,
    paidBy: paidByMe
      ? { kind: "me" }
      : { kind: "other", personName: payer, backBy: splitBackBy === "" ? null : splitBackBy },
    shares,
  };
  const problems = checkSplit(input, { cycleStartedOn: data.cycle.startedOn, today });
  const left = paidByMe ? splitLeftMinor(input) : 0;

  const setRow = (key: string, change: Partial<Row>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...change } : r)));
  /** Typing shares starts from the equal ones. */
  const typeShares = () => {
    setMyText(even[0] ? toText(even[0], cur) : "");
    setRows((rs) => rs.map((r, i) => ({ ...r, text: even[i + 1] ? toText(even[i + 1] ?? 0, cur) : "" })));
    setEqual(false);
  };

  async function save() {
    setBusy(true);
    setFailed(false);
    place.remember();
    const done = await actions.add({
      input,
      placeId: paidByMe ? place.placeId : null,
      currency: cur,
      oneOff,
    });
    setBusy(false);
    if (done) window.location.hash = "People";
    else setFailed(true);
  }

  return (
    <>
      <div className="row">
        <a className="btn ghost link" href="#People">
          ← Back
        </a>
      </div>
      <h1>Split a bill</h1>
      <section className="card stack">
        <label className="field">
          What
          <input
            value={what}
            maxLength={NOTE_MAX}
            placeholder="Dinner, drinks…"
            onChange={(e) => setWhat(e.target.value)}
          />
        </label>
        <AmountField label="Total" text={totalText} currency={cur} onChange={setTotalText} />
        <label className="field">
          On
          <select value={on} onChange={(e) => setOn(e.target.value)}>
            {days.map((d) => (
              <option key={d} value={d}>
                {dayName(d, today)}
              </option>
            ))}
          </select>
        </label>
        <label className="row check">
          <input type="checkbox" checked={oneOff} onChange={(e) => setOneOff(e.target.checked)} />
          <span className="grow">
            My share is one-off
            <span className="tiny mute block">Left out of your spending speed</span>
          </span>
        </label>
        <fieldset className="row" aria-label="Paid by">
          <label className="row check grow">
            <input type="radio" name="paid-by" checked={paidByMe} onChange={() => setPaidByMe(true)} />
            Paid by me
          </label>
          <label className="row check grow">
            <input type="radio" name="paid-by" checked={!paidByMe} onChange={() => setPaidByMe(false)} />
            Someone else paid
          </label>
        </fieldset>
        {paidByMe ? (
          <PlaceChoice label="Paid from" choice={place} />
        ) : (
          <label className="field">
            Who paid
            <input
              value={payer}
              maxLength={PERSON_NAME_MAX}
              placeholder="Name"
              onChange={(e) => setPayer(e.target.value)}
            />
          </label>
        )}
        <label className="field">
          {paidByMe ? "Back by" : "I pay back by"}
          <input type="date" value={splitBackBy} min={on} onChange={(e) => setBackBy(e.target.value)} />
          <span className="tiny mute">
            {paidByMe
              ? "For everyone; change it per person below. Clear it for no date."
              : splitBackBy > data.cycle.expectedSalaryOn
                ? "After the next salary day: coming up only, set aside then."
                : "Your share is set aside to pay back."}
          </span>
        </label>
      </section>

      <section className="card stack" aria-labelledby="split-shares-h">
        <div className="row">
          <h3 id="split-shares-h" className="grow">
            Shares
          </h3>
          <label className="row check">
            <input
              type="checkbox"
              checked={equal}
              onChange={(e) => (e.target.checked ? setEqual(true) : typeShares())}
            />
            Equal
          </label>
        </div>
        {!paidByMe && equal && (
          <label className="field">
            Shared by (people, you included)
            <input
              type="number"
              min={2}
              max={31}
              value={sharedBy}
              onChange={(e) => setSharedBy(Math.min(31, Math.max(1, Number(e.target.value) || 1)))}
            />
          </label>
        )}
        {equal ? (
          <p className="li" data-testid="split-my-share">
            <span className="grow">Me</span>
            <span>{formatMoney(myShareMinor, cur)}</span>
          </p>
        ) : (
          <AmountField label="My share" text={myText} currency={cur} onChange={setMyText} />
        )}
        {paidByMe &&
          rows.map((r, i) => (
            <div key={r.key} className="stack split-person">
              <div className="row">
                <label className="field grow">
                  <span className="sr">Name</span>
                  <input
                    value={r.name}
                    maxLength={PERSON_NAME_MAX}
                    placeholder="Name"
                    aria-label={`Person ${i + 1}`}
                    onChange={(e) => setRow(r.key, { name: e.target.value })}
                  />
                </label>
                {equal && (
                  <span data-testid={`split-share-${i}`}>
                    {formatMoney(shares[i]?.amountMinor ?? 0, cur)}
                  </span>
                )}
                {rows.length > 1 && (
                  <button
                    type="button"
                    className="btn ghost"
                    aria-label={`Remove person ${i + 1}`}
                    onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
                  >
                    ✕
                  </button>
                )}
              </div>
              {!equal && (
                <AmountField
                  label="Share"
                  text={r.text}
                  currency={cur}
                  onChange={(t) => setRow(r.key, { text: t })}
                />
              )}
              <label className="field">
                Back by
                <input
                  type="date"
                  value={r.backBy ?? splitBackBy}
                  min={on}
                  aria-label={`Back by, person ${i + 1}`}
                  onChange={(e) => setRow(r.key, { backBy: e.target.value })}
                />
              </label>
            </div>
          ))}
        {paidByMe && (
          <button type="button" className="btn" onClick={() => setRows((rs) => [...rs, newRow()])}>
            + add person
          </button>
        )}
        {!equal && paidByMe && (
          <p className={left === 0 ? "small mute" : "small error"} data-testid="split-left">
            {left === 0
              ? "Adds up to the total."
              : left > 0
                ? `${formatMoney(left, cur)} left to place`
                : `${formatMoney(-left, cur)} over the total`}
          </p>
        )}
        <p className="small" data-testid="split-after">
          {paidByMe
            ? `${formatMoney(totalMinor, cur)} comes out of free money now; each person's share comes back when they pay.`
            : `Your share ${formatMoney(myShareMinor, cur)} is a spend you owe ${payer.trim() || "them"}${
                splitBackBy ? `, to pay back by ${dayLabel(splitBackBy)}` : ""
              }.`}
        </p>
      </section>
      {failed && <p className="error">Not saved. Check the connection and try again.</p>}
      <button type="button" className="btn pri" disabled={busy || problems.length > 0} onClick={save}>
        Split
      </button>
    </>
  );
}
