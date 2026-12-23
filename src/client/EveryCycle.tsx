import { useState } from "react";
import { checkRecurring, dayEnding, formatMoney, NAME_MAX, parseAmount } from "../money";
import { api } from "./api";
import { type Ready, type Recurring, usualDayWords } from "./data";
import { BackLink, goBack } from "./nav";
import { Envelope, Money, Postmark, paperOf } from "./Paper";
import { toText } from "./SpendSheet";
import type { Toaster } from "./toast";

const ok = async (res: Promise<Response | { ok: boolean }>) => (await res.catch(() => null))?.ok ?? false;

type Change = Partial<Pick<Recurring, "active" | "name" | "usualAmountMinor" | "usualDay">>;
const change = (id: string, json: Change) =>
  ok(api.api["recurring-commitments"][":id"].$patch({ param: { id }, json }));
const setActive = (id: string, active: boolean) => change(id, { active });
const remove = (id: string) => ok(api.api["recurring-commitments"][":id"].$delete({ param: { id } }));
const addAgain = (r: Recurring) => ok(api.api["recurring-commitments"].$post({ json: r }));

/** Pause a recurring commitment or switch it back on, change it, remove it; a toast with Undo (spec 3). */
export function everyCycleActions({ done }: Toaster) {
  return {
    setActive: (r: Recurring, active: boolean) =>
      setActive(r.id, active).then((ok) =>
        done(ok, {
          text: active ? `${r.name} back on` : `${r.name} paused`,
          undo: () => setActive(r.id, !active),
        }),
      ),
    change: (r: Recurring, to: Change) =>
      change(r.id, to).then((ok) =>
        done(ok, {
          text: `${to.name ?? r.name} changed`,
          undo: () =>
            change(r.id, { name: r.name, usualAmountMinor: r.usualAmountMinor, usualDay: r.usualDay }),
        }),
      ),
    /** It stops repeating; Undo makes the same one again. */
    remove: (r: Recurring) =>
      remove(r.id).then((ok) =>
        done(ok, { text: `${r.name} removed from Every cycle`, undo: () => addAgain(r) }),
      ),
  };
}

export type EveryCycleActions = ReturnType<typeof everyCycleActions>;

/** Its paper, or only an outline while it is paused. */
const paperClass = (r: Recurring) => `env-row paper ${paperOf(r.name)}${r.active ? "" : " off"}`;

/** Its day, stamped. The words beside it say the day too, so it is only a picture. */
function DayStamp({ day }: { day: number }) {
  return (
    <span aria-hidden="true">
      <Postmark day={day} word={dayEnding(day)} />
    </span>
  );
}

/** "Rs 4,500 on the 5th · paused". Short: the full words for the day are under its field on the edit page. */
function UsualWords({ r }: { r: Recurring }) {
  return (
    <span className="tiny block">
      {r.kind === "card_bill" ? (
        "From the card balance"
      ) : (
        <Money>{formatMoney(r.usualAmountMinor, r.currency)}</Money>
      )}{" "}
      {`on the ${r.usualDay}${dayEnding(r.usualDay)}${r.usualDay > 28 ? ", or the month's last day" : ""}`}
      {r.kind === "savings" ? " · savings" : ""}
      {r.active ? "" : " · paused"}
    </span>
  );
}

/**
 * Every cycle (spec 10): the usual commitments with amount and day, each opening its
 * edit page and with an on/off (paused) switch, and the usual pots. Filled in on salary day.
 */
export function EveryCyclePage({ data, actions }: { data: Ready; actions: EveryCycleActions }) {
  const [busy, setBusy] = useState(false);
  const pots = data.pots.filter((p) => !p.archived);
  return (
    <>
      <div className="row">
        <BackLink parent="Plan" />
      </div>
      <h1>Every cycle</h1>
      <p className="small mute">
        {data.recurring.length > 0 && "Tap one to change or remove it. "}A paused one is not filled in on
        salary day.
      </p>
      <section className="usual" aria-labelledby="usual-h">
        <h3 id="usual-h">Usual commitments</h3>
        {data.recurring.length === 0 && (
          <p className="small mute">None yet. Switch on "Every cycle" on a commitment to add it here.</p>
        )}
        <div className="pile">
          {data.recurring.map((r) => (
            <div key={r.id} className={paperClass(r)}>
              <a className="grow link" href={`#EveryCycle/${r.id}`}>
                <DayStamp day={r.usualDay} />
                <span className="grow">
                  <b>{r.name}</b>
                  <UsualWords r={r} />
                </span>
              </a>
              <label className="switch">
                <input
                  type="checkbox"
                  aria-label={`${r.name} every cycle`}
                  checked={r.active}
                  disabled={busy}
                  onChange={async (e) => {
                    setBusy(true);
                    await actions.setActive(r, e.target.checked);
                    setBusy(false);
                  }}
                />
              </label>
            </div>
          ))}
        </div>
      </section>
      <section className="usual" aria-labelledby="usual-pots-h">
        <h3 id="usual-pots-h">Usual pots</h3>
        {pots.length === 0 && <p className="small mute">No pots in use.</p>}
        <div className="usual-pots">
          {pots.map((p) => (
            <Envelope
              key={p.id}
              href={`#Pot/${p.id}`}
              paper={paperOf(p.name)}
              up={p.usualAmountMinor > 0 ? 1 : 0}
              note={
                <b>
                  <Money>{formatMoney(p.usualAmountMinor, p.currency)}</Money>
                </b>
              }
            >
              <b>{p.name}</b>
              <span className="tiny block">each cycle</span>
            </Envelope>
          ))}
        </div>
      </section>
    </>
  );
}

/** One Every cycle commitment (SAB-144): its name, usual amount and day, and Remove. */
export function RecurringPage({ editing, actions }: { editing: Recurring; actions: EveryCycleActions }) {
  const cur = editing.currency;
  const cardBill = editing.kind === "card_bill";
  const [name, setName] = useState(editing.name);
  const [text, setText] = useState(toText(editing.usualAmountMinor, cur));
  const [day, setDay] = useState(String(editing.usualDay));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  // A card bill's amount comes from the card's balance: not shown, left as it is.
  const draft = {
    name: name.trim(),
    usualAmountMinor: cardBill ? editing.usualAmountMinor : (parseAmount(text, cur) ?? 0),
    usualDay: Number(day),
  };
  const problems = checkRecurring({ ...draft, kind: editing.kind });

  async function run(job: () => Promise<boolean>) {
    setBusy(true);
    setFailed(false);
    const ok = await job();
    setBusy(false);
    if (ok) goBack("EveryCycle");
    else setFailed(true);
  }

  return (
    <>
      <div className="row">
        <BackLink parent="EveryCycle" />
      </div>
      <div className="usual-open">
        <div className={paperClass(editing)}>
          <DayStamp day={editing.usualDay} />
          <div className="grow">
            <h1>{editing.name}</h1>
            <UsualWords r={editing} />
          </div>
        </div>
        <section className="card stack">
          {!editing.active && <p className="small mute">Paused: not filled in on salary day.</p>}
          <label className="field">
            Name
            <input value={name} maxLength={NAME_MAX} onChange={(e) => setName(e.target.value)} />
          </label>
          {cardBill ? (
            <p className="small mute">The amount comes from the card balance on salary day.</p>
          ) : (
            <label className="field">
              Usual amount ({cur})
              <input
                value={text}
                inputMode="decimal"
                placeholder="0"
                onChange={(e) => {
                  const t = e.target.value;
                  if (t === "" || parseAmount(t.replace(/\.$/, ""), cur) !== null) setText(t);
                }}
              />
            </label>
          )}
          <label className="field">
            Day of the month
            <input
              value={day}
              inputMode="numeric"
              maxLength={2}
              onChange={(e) => {
                if (/^\d*$/.test(e.target.value)) setDay(e.target.value);
              }}
            />
            <span className="tiny mute">
              {problems.includes("day") ? "From 1 to 31." : `Due ${usualDayWords(draft.usualDay)}.`}
            </span>
          </label>
          <p className="tiny mute">
            Used from the next salary day. This cycle's and past ones stay as they are.
          </p>
        </section>
      </div>

      {failed && <p className="error">Not saved. Check the connection and try again.</p>}

      <div className="row">
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => run(() => actions.remove(editing))}
        >
          Remove
        </button>
        <button
          type="button"
          className="btn pri grow"
          disabled={busy || problems.length > 0}
          onClick={() => run(() => actions.change(editing, draft))}
        >
          Save
        </button>
      </div>
    </>
  );
}
