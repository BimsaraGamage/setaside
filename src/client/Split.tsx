import { useState } from "react";
import {
  addDays,
  checkSplit,
  equalShares,
  formatMoney,
  NOTE_MAX,
  PAYERS_MAX,
  PERSON_NAME_MAX,
  parseAmount,
  type SplitInput,
  splitLeftMinor,
  timeIn,
} from "../money";
import { api } from "./api";
import { dayLabel, type Ready, useToday } from "./data";
import { newId } from "./id";
import { BackLink, moveOn } from "./nav";
import { Money, PAPERS } from "./Paper";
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
  /** My share's spend time, "HH:MM" in the home time zone (SAB-109). */
  spentAt?: string | null;
}

const removeSplit = (id: string) => ok(api.api.splits[":id"].$delete({ param: { id } }));

/** Split a bill (spec 9): one save makes every entry; its toast's Undo deletes them as one. */
export function splitActions({ done }: Toaster) {
  return {
    add: (d: SplitDraft) => {
      const id = newId();
      const { input } = d;
      const p = input.paidBy;
      const paidBy =
        p.kind === "me"
          ? { kind: "me" as const }
          : p.kind === "other"
            ? {
                kind: "other" as const,
                personName: p.personName,
                backBy: p.backBy,
                debtId: newId(),
                incomeId: newId(),
                paybackId: newId(),
              }
            : {
                kind: "several" as const,
                payers: p.payers.map((x) => ({
                  ...x,
                  debtId: newId(),
                  incomeId: newId(),
                  paybackId: newId(),
                })),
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
            spentAt: d.spentAt,
            placeId: d.placeId,
            oneOff: d.oneOff,
            paidBy,
            shares: input.shares.map((s) => ({ id: newId(), ...s })),
          },
        }),
      );
      const who =
        p.kind === "me"
          ? `with ${input.shares.length === 1 ? input.shares[0]?.personName : `${input.shares.length} people`}`
          : p.kind === "other"
            ? `· you owe ${p.personName.trim()} ${formatMoney(input.myShareMinor, d.currency)}`
            : `· you pay back ${p.payers.map((x) => x.personName.trim()).join(" and ")}`;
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
  /** Who paid: me, one other person, or several (SAB-100: I collect the shares and pay each back). */
  const [paidBy, setPaidBy] = useState<"me" | "other" | "several">("me");
  const paidByMe = paidBy === "me";
  /** Paid by me or by several: I collect the others' shares as money lent. */
  const collects = paidBy !== "other";
  const [payer, setPayer] = useState("");
  const [payers, setPayers] = useState<Row[]>(() => [newRow(), newRow()]);
  /** Several paid: when I pay them back; a week after the bill by default. */
  const [payBackBy, setPayBackBy] = useState<string | undefined>(undefined);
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
  const payersBackBy = payBackBy ?? addDays(on, 7);
  const rowBackBy = (r: Row) => {
    const d = r.backBy ?? splitBackBy;
    return d === "" ? null : d;
  };
  const even = equalShares(totalMinor, collects ? rows.length + 1 : Math.max(sharedBy, 1));
  const myShareMinor = equal ? (even[0] ?? 0) : (parseAmount(myText, cur) ?? 0);
  const shares = collects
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
    paidBy:
      paidBy === "me"
        ? { kind: "me" }
        : paidBy === "other"
          ? { kind: "other", personName: payer, backBy: splitBackBy === "" ? null : splitBackBy }
          : {
              kind: "several",
              payers: payers.map((r) => ({
                personName: r.name,
                amountMinor: parseAmount(r.text, cur) ?? 0,
                backBy: payersBackBy === "" ? null : payersBackBy,
              })),
            },
    shares,
  };
  const problems = checkSplit(input, { cycleStartedOn: data.cycle.startedOn, today });
  const left = collects ? splitLeftMinor(input) : 0;
  const payersLeft =
    input.paidBy.kind === "several"
      ? totalMinor - input.paidBy.payers.reduce((t, x) => t + x.amountMinor, 0)
      : 0;
  const setPayerRow = (key: string, change: Partial<Row>) =>
    setPayers((rs) => rs.map((r) => (r.key === key ? { ...r, ...change } : r)));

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
      // My share's spend keeps the save time (SAB-109).
      spentAt: timeIn(data.settings.homeTimeZone, Date.now()),
    });
    setBusy(false);
    if (done) moveOn("People");
    else setFailed(true);
  }

  return (
    <>
      <div className="row">
        <BackLink parent="People" />
      </div>
      <h1>Split a bill</h1>
      <section className="card stack split-bill">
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
        <label className="li">
          <span className="grow">
            My share is one-off
            <span className="tiny mute block">Left out of your spending speed</span>
          </span>
          <span className="switch">
            <input type="checkbox" checked={oneOff} onChange={(e) => setOneOff(e.target.checked)} />
          </span>
        </label>
        <fieldset className="chips paid-by" aria-label="Paid by">
          <label className="btn">
            <input type="radio" name="paid-by" checked={paidByMe} onChange={() => setPaidBy("me")} />
            Paid by me
          </label>
          <label className="btn">
            <input
              type="radio"
              name="paid-by"
              checked={paidBy === "other"}
              onChange={() => setPaidBy("other")}
            />
            Someone else paid
          </label>
          <label className="btn">
            <input
              type="radio"
              name="paid-by"
              checked={paidBy === "several"}
              onChange={() => setPaidBy("several")}
            />
            Several paid
          </label>
        </fieldset>
        {paidByMe ? (
          <PlaceChoice label="Paid from" choice={place} />
        ) : paidBy === "several" ? (
          <div className="stack" data-testid="split-payers">
            {payers.map((r, i) => (
              <div key={r.key} className="row split-payer">
                <label className="field grow">
                  <span className="sr">Who paid</span>
                  <input
                    value={r.name}
                    maxLength={PERSON_NAME_MAX}
                    placeholder="Who paid"
                    aria-label={`Payer ${i + 1}`}
                    onChange={(e) => setPayerRow(r.key, { name: e.target.value })}
                  />
                </label>
                <AmountField
                  label={`Paid, payer ${i + 1}`}
                  text={r.text}
                  currency={cur}
                  onChange={(t) => setPayerRow(r.key, { text: t })}
                />
                {payers.length > 2 && (
                  <button
                    type="button"
                    className="btn ghost"
                    aria-label={`Remove payer ${i + 1}`}
                    onClick={() => setPayers((rs) => rs.filter((x) => x.key !== r.key))}
                  >
                    ✕
                  </button>
                )}
              </div>
            ))}
            {payers.length < PAYERS_MAX && (
              <button type="button" className="btn" onClick={() => setPayers((rs) => [...rs, newRow()])}>
                + add payer
              </button>
            )}
            <p className={payersLeft === 0 ? "small mute" : "small error"} data-testid="split-payers-left">
              {payersLeft === 0
                ? "What they paid adds up to the total."
                : payersLeft > 0
                  ? `${formatMoney(payersLeft, cur)} of the total not paid by anyone`
                  : `${formatMoney(-payersLeft, cur)} over the total`}
            </p>
            <label className="field">
              I pay them back by
              <input
                type="date"
                value={payersBackBy}
                min={on}
                aria-label="I pay them back by"
                onChange={(e) => setPayBackBy(e.target.value)}
              />
              <span className="tiny mute">
                {payersBackBy > data.cycle.expectedSalaryOn
                  ? "After the next salary day: money back from the others can be kept for it."
                  : "Set aside to pay back."}
              </span>
            </label>
          </div>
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
          {collects ? "Back by" : "I pay back by"}
          <input type="date" value={splitBackBy} min={on} onChange={(e) => setBackBy(e.target.value)} />
          <span className="tiny mute">
            {collects
              ? "For everyone; change it per person below. Clear it for no date."
              : splitBackBy > data.cycle.expectedSalaryOn
                ? "After the next salary day: coming up only, set aside then."
                : "Your share is set aside to pay back."}
          </span>
        </label>
      </section>

      <section className="stack split-shares" aria-labelledby="split-shares-h">
        <div className="row split-head">
          <h3 id="split-shares-h" className="grow">
            Shares
          </h3>
          <label className="row equal">
            Equal
            <span className="switch">
              <input
                type="checkbox"
                checked={equal}
                onChange={(e) => (e.target.checked ? setEqual(true) : typeShares())}
              />
            </span>
          </label>
        </div>
        {!collects && equal && (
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
        <div className="split-pile">
          {equal ? (
            <p className="env-row plain" data-testid="split-my-share">
              <b className="grow">Me</b>
              <b className="lg">
                <Money>{formatMoney(myShareMinor, cur)}</Money>
              </b>
            </p>
          ) : (
            <div className="env-row plain">
              <AmountField label="My share" text={myText} currency={cur} onChange={setMyText} />
            </div>
          )}
          {collects &&
            rows.map((r, i) => (
              <div key={r.key} className={`env-row paper ${PAPERS[i % PAPERS.length]}`}>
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
                <span className="row-end" />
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
                {equal ? (
                  <b className="lg" data-testid={`split-share-${i}`}>
                    <Money>{formatMoney(shares[i]?.amountMinor ?? 0, cur)}</Money>
                  </b>
                ) : (
                  <AmountField
                    label="Share"
                    text={r.text}
                    currency={cur}
                    onChange={(t) => setRow(r.key, { text: t })}
                  />
                )}
              </div>
            ))}
        </div>
        {collects && (
          <button type="button" className="btn" onClick={() => setRows((rs) => [...rs, newRow()])}>
            + add person
          </button>
        )}
        {!equal && collects && (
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
            : paidBy === "several"
              ? `Your share ${formatMoney(myShareMinor, cur)} is a spend. You collect the others' shares and pay each payer back what they paid.`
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
