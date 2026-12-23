import { useState } from "react";
import {
  afterFreeSend,
  checkFreeSend,
  commitmentRoomMinor,
  type FreeTo,
  formatMoney,
  freeMoney,
  goalRoomMinor,
  inThisCycle,
  parseAmount,
  sendableMinor,
  stillToPayMinor,
  todayView,
} from "../money";
import { api } from "./api";
import { CurrencyChoice, currenciesOf, currencyContext } from "./CurrencyChoice";
import { typedOk } from "./CycleSteps";
import { dayLabel, entriesOf, type Goal, type Ready, useToday } from "./data";
import { goalEntry } from "./Goals";
import { newId } from "./id";
import { BackLink, goBack } from "./nav";
import { toText } from "./SpendSheet";
import type { Toaster } from "./toast";

const ok = async (res: Promise<Response | { ok: boolean }>) => (await res.catch(() => null))?.ok ?? false;

/** Something free money can go to (SAB-128); null room: as much as is free. */
interface Thing {
  to: FreeTo;
  id: string | null;
  name: string;
  note: string;
  roomMinor: number | null;
}

/** How much more a goal can take now: still to save, less what its open shares set aside. */
export function roomOf(data: Ready, g: Goal): number {
  const open = data.commitments.filter((c) => c.goalId === g.id && c.state === "open");
  return goalRoomMinor(
    goalEntry(data, g),
    open.reduce((n, c) => n + stillToPayMinor(c), 0),
  );
}

/** Whether any free money can be sent now, in one currency or in any. */
export const canSend = (data: Ready, currency?: string) =>
  (currency ? [currency] : currenciesOf(data.settings)).some((c) => sendableMinor(entriesOf(data), c) > 0);

/** What free money in this currency can go to: savings, goals, pots, commitments still to pay or move. */
function thingsFor(data: Ready, cur: string): Thing[] {
  const expected = data.cycle.expectedSalaryOn;
  return [
    {
      to: "savings",
      id: null,
      name: "Savings",
      note: "Saved, not for a goal. Take it out again any time.",
      roomMinor: null,
    },
    ...data.goals.flatMap((g): Thing[] => {
      const roomMinor = g.currency === cur ? roomOf(data, g) : 0;
      if (roomMinor <= 0) return [];
      const note = `Goal · ${formatMoney(roomMinor, cur)} more to save. The next shares get smaller.`;
      return [{ to: "goal", id: g.id, name: g.name, note, roomMinor }];
    }),
    ...data.pots
      .filter((p) => !p.archived && p.currency === cur)
      .map(
        (p): Thing => ({
          to: "pot",
          id: p.id,
          name: p.name,
          note: "Pot · that much more in it, this cycle only.",
          roomMinor: null,
        }),
      ),
    ...data.commitments.flatMap((c): Thing[] => {
      const roomMinor = commitmentRoomMinor(c, expected);
      if (c.currency !== cur || roomMinor === 0) return [];
      const due = dayLabel(c.dueOn, false);
      const note = inThisCycle(c.dueOn, expected)
        ? `Due ${due} · its amount grows, this cycle only.`
        : `Coming up ${due} · kept for it, at most ${formatMoney(roomMinor ?? 0, cur)}.`;
      return [{ to: "commitment", id: c.id, name: c.name, note, roomMinor }];
    }),
  ];
}

/** Sends free money to a thing; a toast with Undo (SAB-128). */
export function freeMoneyActions({ done }: Toaster) {
  return {
    send: async (t: Thing, currency: string, amountMinor: number, freeMinor: number) => {
      const id = newId();
      const { to } = t;
      const res = await api.api["free-money"]
        .$post({ json: { id, to, targetId: t.id, currency, amountMinor, freeMinor } })
        .catch(() => null);
      const body = res?.ok ? ((await res.json()) as { backMinor?: number; nowMinor?: number }) : null;
      return done(body !== null, {
        text: `${formatMoney(amountMinor, currency)} sent to ${t.name}`,
        undo: () =>
          (to === "pot" || to === "commitment") && t.id
            ? ok(
                api.api["free-money"].undo.$post({
                  json: {
                    to,
                    targetId: t.id,
                    nowMinor: body?.nowMinor ?? 0,
                    backMinor: body?.backMinor ?? 0,
                  },
                }),
              )
            : ok(api.api["savings-movements"][":id"].$delete({ param: { id } })),
      });
    },
  };
}

export type FreeMoneyActions = ReturnType<typeof freeMoneyActions>;

/**
 * Use free money (spec 5, 10, SAB-128): sends money left after the set-asides to
 * savings, a goal, a pot or a commitment, on any day of the cycle. Never more than
 * is free in that currency; the new "You can spend today" shows before sending.
 * Opened from a goal, that goal is picked.
 */
export function UseFreeMoneyPage({
  data,
  start,
  actions,
}: {
  data: Ready;
  /** The goal it was opened from. */
  start?: Goal;
  actions: FreeMoneyActions;
}) {
  const spendCur = data.settings.spendingCurrency;
  const list = currenciesOf(data.settings);
  const today = useToday(data.settings.homeTimeZone);
  const entries = entriesOf(data);
  const [cur, setCur] = useState(
    () => start?.currency ?? list.find((c) => sendableMinor(entries, c) > 0) ?? spendCur,
  );
  const [picked, setPicked] = useState<string | null>(start?.id ?? null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const free = sendableMinor(entries, cur);
  const things = thingsFor(data, cur);
  const keyOf = (t: Thing) => t.id ?? t.to;
  const thing = things.find((t) => keyOf(t) === picked);
  const amountMinor = parseAmount(text, cur) ?? 0;
  const most = Math.min(free, thing?.roomMinor ?? free);
  const problems = checkFreeSend(
    { currency: cur, amountMinor },
    { ...currencyContext(data), sendableMinor: free, roomMinor: thing?.roomMinor ?? null },
  );
  const good = thing !== undefined && problems.length === 0;
  const now = todayView(entries, today);
  const after =
    thing && good
      ? todayView(
          afterFreeSend(entries, { to: thing.to, targetId: thing.id, currency: cur, amountMinor }, today),
          today,
        )
      : now;

  async function save() {
    if (!thing) return;
    setBusy(true);
    setFailed(false);
    const sent = await actions.send(thing, cur, amountMinor, freeMoney(entries));
    setBusy(false);
    if (sent) goBack("Today");
    else setFailed(true);
  }

  return (
    <>
      <div className="row">
        <BackLink parent="Today" />
      </div>
      <h1>Use free money</h1>
      <p className="small mute">
        Free money is what is left after your set-asides. Send some of it to something you choose.
      </p>
      <section className="card stack">
        <CurrencyChoice
          currencies={list}
          value={cur}
          onChange={(c) => {
            setCur(c);
            setPicked(null);
            setText("");
          }}
        />
        <div className="li">
          <span className="grow">Free now</span>
          <b data-testid="free-now">{formatMoney(free, cur)}</b>
        </div>
        {free === 0 && (
          <p className="small" data-testid="nothing-free">
            Nothing is free in {cur} right now: your set-asides need all of it.
          </p>
        )}
      </section>
      {free > 0 && (
        <>
          <section className="card stack" role="radiogroup" aria-label="Send it to">
            <h3>Send it to</h3>
            {things.map((t) => (
              <label key={keyOf(t)} className="row check">
                <input
                  type="radio"
                  name="free-to"
                  checked={thing === t}
                  onChange={() => setPicked(keyOf(t))}
                />
                <span className="grow">
                  {t.name}
                  <span className="tiny mute block">{t.note}</span>
                </span>
              </label>
            ))}
          </section>
          <section className="card stack">
            <label className="field">
              Amount ({cur})
              <input
                value={text}
                inputMode="decimal"
                autoComplete="off"
                placeholder="0"
                onChange={(e) => typedOk(e.target.value, cur) && setText(e.target.value)}
              />
            </label>
            {thing && most > 0 && (
              <button type="button" className="btn ghost" onClick={() => setText(toText(most, cur))}>
                All it can take: {formatMoney(most, cur)}
              </button>
            )}
            {problems.includes("too_much") && (
              <p className="small bad">More than is free ({formatMoney(free, cur)}).</p>
            )}
            {problems.includes("room") && (
              <p className="small bad">More than it can take ({formatMoney(thing?.roomMinor ?? 0, cur)}).</p>
            )}
            <div className="li">
              <span className="grow">Free money after this</span>
              <b data-testid="free-after">{formatMoney(after.freeMinor, spendCur)}</b>
            </div>
            <div className="li">
              <span className="grow">
                You can spend today after this
                <span className="tiny mute block">Now {formatMoney(now.allowanceMinor, spendCur)}</span>
              </span>
              <b data-testid="allowance-after">{formatMoney(after.allowanceMinor, spendCur)}</b>
            </div>
            <p className="tiny mute">No money moves between your places.</p>
          </section>
          {failed && (
            <p className="error">
              Not sent. Your free money may have just changed, or there is no connection: check the numbers
              and try again.
            </p>
          )}
          <div className="row">
            <button type="button" className="btn pri grow" disabled={busy || !good} onClick={save}>
              Send
            </button>
          </div>
        </>
      )}
    </>
  );
}
