import { useState } from "react";
import {
  ADD_INCOME_KINDS,
  checkGoalTakeOut,
  checkGotBack,
  checkIncome,
  checkPersonDebt,
  checkPrepayment,
  checkSavingsMove,
  combinedSavingsMinor,
  debtProgress,
  type FromGoal,
  formatMoney,
  goalUnspentMinor,
  INCOME_NOTE_MAX,
  keepTargets,
  MONTHS_MAX,
  NAME_MAX,
  NOT_ENTERED_NOTE,
  notEnteredIncomes,
  PERSON_NAME_MAX,
  parseAmount,
  paybackCycles,
  prepaymentProgress,
  prepaymentSavingMinor,
  savingsTotal,
  takeFromCounted,
  todayView,
} from "../money";
import { api } from "./api";
import { CurrencyChoice, currenciesOf, currencyContext } from "./CurrencyChoice";
import { dayLabel, entriesOf, type Ready, type SavingsLine, useToday } from "./data";
import { canSend } from "./FreeMoney";
import { useGoalPick, WhichGoal } from "./FromGoal";
import { type GoalActions, GoalsList, goalEntry, Percent } from "./Goals";
import { type KeepAsk, keepGoals, raise, unlessKept } from "./GoalsKept";
import { newId } from "./id";
import { BackLink, moveOn } from "./nav";
import { Envelope, Money, paperOf } from "./Paper";
import type { PeopleActions } from "./People";
import { PlaceChoice, usePlaceChoice } from "./PlaceChoice";
import { SavingsMissing } from "./SavingsMissing";
import { toText } from "./SpendSheet";
import type { Toaster } from "./toast";

const ok = async (res: Promise<Response | { ok: boolean }>) => (await res.catch(() => null))?.ok ?? false;

const addMove = (
  id: string,
  kind: "put_in" | "take_out" | "gone",
  amountMinor: number,
  currency: string,
  placeId: string | null,
  fromGoal: FromGoal | null,
) =>
  ok(
    api.api["savings-movements"].$post({
      json: { id, kind, amountMinor, currency, placeId, ...(fromGoal ? { fromGoal } : {}) },
    }),
  );
/** Undoes a savings move; what goals count on asks first (SAB-135). */
export const undoMove = async (id: string, title: string) =>
  (
    await keepGoals({ title, yes: "Undo" }, (lower) =>
      api.api["savings-movements"][":id"].$delete({ param: { id }, json: { lower } }),
    )
  ).ok;
const addIncome = (
  id: string,
  kind: IncomeKindAdded,
  amountMinor: number,
  toSavingsMinor: number,
  currency: string,
  placeId: string | null,
  note: string | null = null,
  receivedOn?: string,
  counted?: boolean,
) =>
  ok(
    api.api.incomes.$post({
      json: { id, kind, amountMinor, toSavingsMinor, currency, placeId, note, receivedOn, counted },
    }),
  );

/** Puts counted money back as it was before an income took from it (SAB-129's Undo). */
async function putCountedBack(taken: { income: IncomeRow; leftMinor: number }[]): Promise<boolean> {
  for (const { income: i, leftMinor } of taken) {
    if (!(await (leftMinor > 0 ? undoIncomeChange(i) : putIncomeBack(i)))) return false;
  }
  return true;
}

/** What Add income records (spec 5): extra income, loan money received as cash (item 19), borrowed and paid back to me (item 20). */
type IncomeKindAdded = (typeof ADD_INCOME_KINDS)[number];
/** An income's sent-to-savings part goes with it, so it may ask first (SAB-135). */
export const removeIncome = (id: string, ask: KeepAsk) =>
  keepGoals(ask, (lower) => api.api.incomes[":id"].$delete({ param: { id }, json: { lower } }));
const undoIncome = async (id: string) =>
  (await removeIncome(id, { title: "Undo this income?", yes: "Undo" })).ok;
/** What an income edit sends (SAB-112): Add income's fields; the id and day stay. */
interface IncomeChange {
  kind: "extra" | "loan";
  amountMinor: number;
  toSavingsMinor: number;
  currency: string;
  placeId: string | null;
  note: string | null;
}
const changeIncome = (id: string, json: IncomeChange, ask: KeepAsk) =>
  keepGoals(ask, (lower) => api.api.incomes[":id"].$patch({ param: { id }, json: { ...json, lower } }));
const undoIncomeChange = async (i: IncomeRow) =>
  (await changeIncome(i.id, asChange(i), { title: "Undo this change?", yes: "Undo" })).ok;
/** An income as it is now, as an edit sends it (its Undo). */
const asChange = (i: IncomeRow): IncomeChange => ({
  kind: i.kind as "extra" | "loan",
  amountMinor: i.amountMinor,
  toSavingsMinor: i.toSavingsMinor,
  currency: i.currency,
  placeId: i.placeId ?? null,
  note: i.note ?? null,
});

/** One income of this cycle as the Income list has it (SAB-90). */
type IncomeRow = Ready["incomes"][number];

/** Puts a deleted income back as it was, same id and day (SAB-90): Got it back with its person entry. */
const putIncomeBack = (i: IncomeRow) =>
  i.kind === "paid_back" && i.personDebtId
    ? ok(
        api.api.people[":id"].back.$post({
          param: { id: i.personDebtId },
          json: {
            id: i.id,
            amountMinor: i.amountMinor,
            toSavingsMinor: i.toSavingsMinor,
            placeId: i.placeId ?? null,
            receivedOn: i.receivedOn,
          },
        }),
      )
    : addIncome(
        i.id,
        i.kind as IncomeKindAdded,
        i.amountMinor,
        i.toSavingsMinor,
        i.currency,
        i.placeId ?? null,
        i.note ?? null,
        i.receivedOn,
      );
const addPrepayment = (json: {
  id: string;
  movementId: string;
  commitmentId: string;
  name: string;
  currency: string;
  totalMinor: number;
  paybackMinor: number;
  normalMonthlyMinor: number | null;
  months: number | null;
  placeId: string | null;
  fromGoal: FromGoal | null;
}) => ok(api.api.prepayments.$post({ json }));

/** What a prepayment saved against paying monthly: "Saved Rs 12,000 vs paying monthly". */
export function savingLabel(savingMinor: number, currency: string): string {
  return savingMinor >= 0
    ? `Saved ${formatMoney(savingMinor, currency)} vs paying monthly`
    : `Cost ${formatMoney(-savingMinor, currency)} more than paying monthly`;
}
const removePrepayment = (id: string) => ok(api.api.prepayments[":id"].$delete({ param: { id } }));

/** Put in, Take out and Add income; each success shows a toast with Undo (spec 5). */
export function savingsActions({ done }: Toaster) {
  return {
    /**
     * Put in names the place the money went into (spec 6); a take-out stays where it is and may
     * name the savings goal it, or a part of it, takes from (SAB-69, SAB-134).
     */
    move: (
      kind: "put_in" | "take_out",
      amountMinor: number,
      currency: string,
      placeId: string | null = null,
      fromGoal: FromGoal | null = null,
    ) => {
      const id = newId();
      return addMove(id, kind, amountMinor, currency, placeId, fromGoal).then((ok) =>
        done(ok, {
          text:
            kind === "take_out"
              ? `${formatMoney(amountMinor, currency)} taken out of savings`
              : `${formatMoney(amountMinor, currency)} put in savings`,
          undo: () => undoMove(id, kind === "take_out" ? "Undo this Take out?" : "Undo this Put in?"),
        }),
      );
    },
    /** Lower savings by what the places do not hold (SAB-136): gone, not into free money. */
    lower: (amountMinor: number, currency: string, fromGoal: FromGoal | null) => {
      const id = newId();
      return addMove(id, "gone", amountMinor, currency, null, fromGoal).then((ok) =>
        done(ok, {
          text: `Savings lowered by ${formatMoney(amountMinor, currency)}`,
          undo: () => undoMove(id, "Undo this Lower savings?"),
        }),
      );
    },
    /** Take out "for a prepayment" (item 14): out of savings, with this cycle's payback set aside. */
    prepay: (p: {
      name: string;
      currency: string;
      totalMinor: number;
      paybackMinor: number;
      normalMonthlyMinor: number | null;
      months: number | null;
      /** The place it was paid out of (spec 6). */
      placeId: string | null;
      /** The part of it that is a goal's money (SAB-134). */
      fromGoal: FromGoal | null;
    }) => {
      const id = newId();
      const { name } = p;
      return addPrepayment({ id, movementId: newId(), commitmentId: newId(), ...p }).then((ok) =>
        done(ok, { text: `${name} prepayment saved`, undo: () => removePrepayment(id) }),
      );
    },
    addIncome: (
      kind: IncomeKindAdded,
      amountMinor: number,
      toSavingsMinor: number,
      currency: string,
      placeId: string | null = null,
      note: string | null = null,
      /** Tell it (SAB-121): a day said in the sentence; else today. */
      receivedOn?: string,
      /** The money counted already that this income is (SAB-129): that much of it goes. */
      counted: IncomeRow[] = [],
    ) => {
      const id = newId();
      const taken = takeFromCounted(counted, amountMinor);
      return addIncome(
        id,
        kind,
        amountMinor,
        toSavingsMinor,
        currency,
        placeId,
        note,
        receivedOn,
        counted.length > 0,
      ).then((ok) =>
        done(ok, {
          text: kind === "loan" ? "Loan money added" : "Income added",
          undo: async () => (await undoIncome(id)) && putCountedBack(taken),
        }),
      );
    },
    /** Counts money the places hold past what the app counts (SAB-129), as extra income in no place. */
    countNotEntered: (amountMinor: number, currency: string) => {
      const id = newId();
      return addIncome(id, "extra", amountMinor, 0, currency, null, NOT_ENTERED_NOTE).then((ok) =>
        done(ok, { text: `${formatMoney(amountMinor, currency)} counted`, undo: () => undoIncome(id) }),
      );
    },
    /** Edits extra income or loan money in place (SAB-112); Undo puts the old values back. */
    editIncome: (i: IncomeRow, next: IncomeChange) =>
      changeIncome(i.id, next, { title: "Save this change?", yes: "Save" }).then(({ ok, lowered }) =>
        done(ok, {
          text: "Income changed",
          undo: async () => (await undoIncomeChange(i)) && raise(lowered),
        }),
      ),
    /** Deletes extra income, loan money or a Got it back from the Income list (SAB-90); Undo puts it back. */
    deleteIncome: (i: IncomeRow) =>
      removeIncome(i.id, { title: "Delete this income?", yes: "Delete" }).then(({ ok, lowered }) =>
        done(ok, {
          text: "Income deleted",
          undo: async () => (await putIncomeBack(i)) && raise(lowered),
        }),
      ),
  };
}

export type SavingsActions = ReturnType<typeof savingsActions>;

const lineName: Record<SavingsLine["kind"], string> = {
  put_in: "Put in",
  take_out: "Taken out",
  income: "From extra income",
  leftover: "Saved leftover",
  set_aside: "Set aside",
  prepayment: "Prepayment",
  payback: "Paid back",
  rate_gain: "Rate gain",
  plan_extra: "Paid off a plan",
  goal_spend: "Goal spend",
  from_free: "From free money",
  gone: "No longer in savings",
};

/** A take-out's goal (SAB-69): "From Trip to Japan"; a goal spend's (SAB-75): "Spent from Trip to Japan · Flights". */
const goalName = (data: Ready, l: SavingsLine) => {
  const g = l.goalId ? data.goals.find((x) => x.id === l.goalId) : undefined;
  if (l.kind === "goal_spend")
    return [`Spent from ${g?.name ?? "a goal"}`, l.note].filter(Boolean).join(" · ");
  if (l.kind === "from_free") return g ? `To ${g.name}` : null;
  return g ? `From ${g.name}` : null;
};

/** The part of money out of savings that was a goal's (SAB-134): "Rs 20,000 from Laptop". */
const goalPart = (data: Ready, l: SavingsLine) => {
  // It lowered the goal under the movement's own id.
  for (const x of data.goals) {
    const part = x.lowered?.find((w) => w.id === l.id);
    if (part) return `${formatMoney(part.amountMinor, x.currency)} from ${x.name}`;
  }
  return null;
};

/** One amount field: digits only, in the spending currency. */
function AmountField({
  label,
  text,
  currency,
  onChange,
}: {
  label: string;
  text: string;
  currency: string;
  onChange: (t: string) => void;
}) {
  return (
    <label className="field">
      {label} ({currency})
      <input
        value={text}
        inputMode="decimal"
        placeholder="0"
        onChange={(e) => {
          const t = e.target.value;
          if (t === "" || parseAmount(t.replace(/\.$/, ""), currency) !== null) onChange(t);
        }}
      />
    </label>
  );
}

function Back({ to }: { to: string }) {
  return (
    <div className="row">
      <BackLink parent={to} />
    </div>
  );
}

/** Savings (spec 5, 10): the total, Take out, Put in, and every movement, newest first. */
export function SavingsPage({
  data,
  goals,
  actions,
}: {
  data: Ready;
  goals: GoalActions;
  actions: SavingsActions;
}) {
  const cur = data.settings.spendingCurrency;
  const list = currenciesOf(data.settings);
  const total = combinedSavingsMinor(data.savings, {
    ...currencyContext(data),
    countingRate: data.settings.countingRate,
  });
  const anySaved = list.some((c) => savingsTotal(data.savings, c) > 0);
  return (
    <>
      <Back to="Money" />
      <div className="row savings-top">
        <h1 className="grow">Savings</h1>
        <p className="lg" data-testid="savings-total">
          <Money>{formatMoney(total, cur)}</Money>
        </p>
      </div>
      {list.length > 1 && (
        <section className="card">
          {list.map((c) => (
            <div key={c} className="li" data-testid={`savings-total-${c}`}>
              <span className="grow">{c}</span>
              <b>
                <Money>{formatMoney(savingsTotal(data.savings, c), c)}</Money>
              </b>
            </div>
          ))}
          <p className="tiny mute">Combined in {cur} at the counting rate.</p>
        </section>
      )}
      <div className="row savings-do">
        {anySaved ? (
          <a className="btn grow link" href="#SavingsMove/take_out">
            Take out
          </a>
        ) : (
          <button type="button" className="btn grow" disabled>
            Take out
          </button>
        )}
        <a className="btn grow link" href="#SavingsMove/put_in">
          Put in
        </a>
        <a className="btn pri grow link" href="#Goal">
          + New goal
        </a>
      </div>
      {canSend(data) && (
        <a className="btn link wide" href="#UseFreeMoney">
          Save from free money
        </a>
      )}
      <SavingsMissing data={data} actions={actions} on="savings" />
      <GoalsList data={data} actions={goals} />
      {data.prepayments.length > 0 && (
        <section className="goals" aria-labelledby="prepay-h">
          <h2 id="prepay-h">Prepayments</h2>
          {data.prepayments.map((p) => {
            const g = prepaymentProgress(p);
            const saving = prepaymentSavingMinor(p);
            return (
              <Envelope
                key={p.id}
                data-testid="prepayment"
                paper={paperOf(p.name)}
                up={g.paidBackMinor / p.totalMinor}
                note={
                  <p>
                    <b className="lg">
                      <Money>{formatMoney(g.paidBackMinor, p.currency)}</Money>
                    </b>{" "}
                    of <Money>{formatMoney(p.totalMinor, p.currency)}</Money>
                  </p>
                }
              >
                <div className="row goal-front">
                  <div className="grow">
                    <b className="lg block">{p.name}</b>
                    <p className="small">
                      {g.done
                        ? "Paid back"
                        : `${formatMoney(p.paybackMinor, p.currency)} a cycle · ${g.cyclesLeft} more cycle${g.cyclesLeft === 1 ? "" : "s"}`}
                    </p>
                    {saving !== null && (
                      <p className="small" data-testid="prepayment-saving">
                        {savingLabel(saving, p.currency)}
                      </p>
                    )}
                  </div>
                  <Percent label={`${p.name} paid back`} minor={g.paidBackMinor} ofMinor={p.totalMinor} />
                </div>
              </Envelope>
            );
          })}
        </section>
      )}
      <section className="card" aria-labelledby="moves-h">
        <h3 id="moves-h">Movements</h3>
        {data.savings.length === 0 && (
          <p className="tiny mute">
            Nothing yet. Savings grow from savings set-asides, extra income and Put in.
          </p>
        )}
        {data.savings.map((l) => (
          <div key={l.id} className="li">
            <span className="date">
              <b>{dayLabel(l.on)}</b>
            </span>
            <span className="grow">
              {lineName[l.kind]}
              {(l.name ?? goalName(data, l)) && (
                <span className="tiny mute block">{l.name ?? goalName(data, l)}</span>
              )}
              {goalPart(data, l) && <span className="tiny mute block">{goalPart(data, l)}</span>}
            </span>
            <b className={l.amountMinor < 0 ? "bad" : undefined}>
              {l.amountMinor < 0 ? "−" : "+"}
              <Money>{formatMoney(Math.abs(l.amountMinor), l.currency)}</Money>
            </b>
          </div>
        ))}
      </section>
    </>
  );
}

/**
 * Take out of savings or Put in (spec 5, 10): amount, and for Take out the new
 * allowance before saving. Put in is money from outside: free money stays the same.
 * Take out asks "For a prepayment?" (item 14): Yes, pay back takes the money out
 * of savings for something paid up front (free money stays the same) and sets
 * aside a payback each cycle, this one at once.
 * Put in names the place the money went into, a prepayment the place it was paid
 * from (spec 6); money taken out into free money stays where it is.
 * Past what is in no goal, either asks which goal the rest comes from (SAB-134).
 */
export function SavingsMovePage({
  data,
  kind,
  actions,
}: {
  data: Ready;
  kind: "put_in" | "take_out";
  actions: SavingsActions;
}) {
  const spendCur = data.settings.spendingCurrency;
  const [cur, setCur] = useState(spendCur);
  const today = useToday(data.settings.homeTimeZone);
  const [text, setText] = useState("");
  const [prepay, setPrepay] = useState(false);
  const [name, setName] = useState("");
  const [paybackText, setPaybackText] = useState("");
  const [monthlyText, setMonthlyText] = useState("");
  /** Null until changed: the months shown are the number of paybacks. */
  const [monthsText, setMonthsText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const total = savingsTotal(data.savings, cur);
  const amountMinor = parseAmount(text, cur) ?? 0;
  const paybackMinor = parseAmount(paybackText, cur) ?? 0;
  const takeOut = kind === "take_out";
  const forPrepayment = takeOut && prepay;
  // Goals in this currency with something left in them (SAB-67 pick 9; less goal spends, SAB-75).
  const goals = takeOut
    ? data.goals.flatMap((g) => {
        const entry = goalEntry(data, g);
        const savedMinor = goalUnspentMinor(entry);
        const spent = (entry.spentMinor ?? 0) > 0;
        return g.currency === cur && savedMinor > 0 ? [{ g, savedMinor, spent }] : [];
      })
    : [];
  // Past what is in no goal it asks which goal the rest comes from (SAB-134); up to it, a goal is a choice (SAB-69).
  const ask = useGoalPick(data, cur, takeOut ? amountMinor : 0);
  const [goalId, setGoalId] = [ask.tapped, ask.pick];
  const fromGoal = forPrepayment || ask.restMinor > 0 ? undefined : goals.find((x) => x.g.id === goalId);
  const place = usePlaceChoice(data.places, cur, takeOut ? "out" : "in", takeOut && !prepay);
  const cycles =
    paybackMinor > 0 && paybackMinor <= amountMinor ? paybackCycles(amountMinor, paybackMinor) : 0;
  const monthsShown = monthsText ?? (cycles > 0 ? String(cycles) : "");
  const withMonthly = monthlyText !== "";
  const normalMonthlyMinor = withMonthly ? (parseAmount(monthlyText, cur) ?? -1) : null;
  const months = withMonthly ? (/^\d+$/.test(monthsShown) ? Number(monthsShown) : -1) : null;
  const saving =
    normalMonthlyMinor !== null && normalMonthlyMinor > 0 && months !== null && months > 0 && amountMinor > 0
      ? prepaymentSavingMinor({ totalMinor: amountMinor, normalMonthlyMinor, months })
      : null;
  const problems: string[] = forPrepayment
    ? checkPrepayment(
        { name, currency: cur, totalMinor: amountMinor, paybackMinor, normalMonthlyMinor, months },
        { ...currencyContext(data), savingsMinor: total },
      )
    : [
        ...checkSavingsMove({ kind, currency: cur, amountMinor, totalMinor: total }, currencyContext(data)),
        ...(fromGoal ? checkGoalTakeOut({ currency: cur, amountMinor }, goalEntry(data, fromGoal.g)) : []),
      ];
  const entries = entriesOf(data);
  // A prepayment does not come to free money; its first payback is set aside today.
  const payback = {
    dueOn: today,
    currency: cur,
    plannedMinor: Math.min(paybackMinor, amountMinor),
    state: "open" as const,
    payments: [],
  };
  const after = todayView(
    forPrepayment
      ? paybackMinor > 0
        ? { ...entries, commitments: [...entries.commitments, payback] }
        : entries
      : takeOut && amountMinor > 0
        ? { ...entries, takenOut: [...entries.takenOut, { currency: cur, amountMinor, movedOn: today }] }
        : entries,
    today,
  );

  async function save() {
    setBusy(true);
    setFailed(false);
    place.remember();
    const ok = forPrepayment
      ? await actions.prepay({
          name: name.trim(),
          currency: cur,
          totalMinor: amountMinor,
          paybackMinor,
          normalMonthlyMinor,
          months,
          placeId: place.placeId,
          fromGoal: ask.fromGoal,
        })
      : await actions.move(
          kind,
          amountMinor,
          cur,
          place.placeId,
          fromGoal ? { goalId: fromGoal.g.id, amountMinor } : ask.fromGoal,
        );
    setBusy(false);
    if (ok) moveOn("Savings");
    else setFailed(true);
  }

  return (
    <>
      <Back to="Savings" />
      <h1>{takeOut ? "Take out of savings" : "Put in savings"}</h1>
      <p>
        Savings now{" "}
        <b className="lg">
          <Money>{formatMoney(total, cur)}</Money>
        </b>
      </p>
      <section className="card stack">
        <CurrencyChoice
          currencies={currenciesOf(data.settings)}
          value={cur}
          onChange={(c) => {
            setCur(c);
            setGoalId(null);
            setText("");
            setPaybackText("");
            setMonthlyText("");
          }}
        />
        <AmountField label="Amount" text={text} currency={cur} onChange={setText} />
        {problems.includes("too_much") && (
          <p className="small bad">More than is saved ({formatMoney(total, cur)}).</p>
        )}
        {takeOut && (
          <fieldset className="stack" aria-label="For a prepayment?">
            <span className="small">For a prepayment?</span>
            <div className="chips">
              <button type="button" className="btn" aria-pressed={!prepay} onClick={() => setPrepay(false)}>
                No
              </button>
              <button type="button" className="btn" aria-pressed={prepay} onClick={() => setPrepay(true)}>
                Yes, pay back
              </button>
            </div>
          </fieldset>
        )}
        {takeOut && <WhichGoal ask={ask} />}
        {takeOut && !prepay && ask.restMinor === 0 && goals.length > 0 && (
          <fieldset className="stack" aria-label="From a goal?">
            <span className="small">From a goal?</span>
            <div className="chips">
              <button type="button" className="btn" aria-pressed={!fromGoal} onClick={() => setGoalId(null)}>
                Not from a goal
              </button>
              {goals.map(({ g }) => (
                <button
                  key={g.id}
                  type="button"
                  className="btn"
                  aria-pressed={fromGoal?.g.id === g.id}
                  onClick={() => setGoalId(g.id)}
                >
                  {g.name}
                </button>
              ))}
            </div>
            {fromGoal && (
              <p className="tiny mute" data-testid="goal-take-out-note">
                {problems.includes("goal_too_much")
                  ? `More than is ${fromGoal.spent ? "left in it" : "saved toward it"} (${formatMoney(fromGoal.savedMinor, cur)}).`
                  : `${formatMoney(fromGoal.savedMinor, cur)} ${fromGoal.spent ? "left in it" : "saved toward it"}. The next salary day's share grows to make it up.`}
              </p>
            )}
          </fieldset>
        )}
        {forPrepayment && (
          <>
            <p className="tiny mute">
              Something paid up front, like a year of gym. Each cycle a payback goes back into savings, so
              your free money feels the same as paying monthly.
            </p>
            <label className="field">
              What for
              <input
                value={name}
                maxLength={NAME_MAX}
                placeholder="Gym"
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <AmountField
              label="Pay back each cycle"
              text={paybackText}
              currency={cur}
              onChange={setPaybackText}
            />
            {problems.includes("payback") && paybackMinor > 0 && (
              <p className="small bad">At most the whole amount.</p>
            )}
            {amountMinor > 0 && paybackMinor > 0 && paybackMinor <= amountMinor && (
              <p className="small" data-testid="payback-cycles">
                Paid back in <b>{paybackCycles(amountMinor, paybackMinor)} cycles</b>, the first set aside
                now.
              </p>
            )}
            <AmountField
              label="Normal monthly price, optional"
              text={monthlyText}
              currency={cur}
              onChange={setMonthlyText}
            />
            {withMonthly && (
              <label className="field">
                How many months it covers
                <input
                  value={monthsShown}
                  inputMode="numeric"
                  placeholder="12"
                  onChange={(e) => /^\d{0,3}$/.test(e.target.value) && setMonthsText(e.target.value)}
                />
                {monthsText === null && cycles > 0 && (
                  <span className="tiny mute">
                    One per payback. Change it if it covers more or fewer months.
                  </span>
                )}
              </label>
            )}
            {problems.includes("months") && withMonthly && (
              <p className="small bad">Type the months it covers (1 to {MONTHS_MAX}).</p>
            )}
            {saving !== null && (
              <p className="small" data-testid="prepayment-saving-new">
                {savingLabel(saving, cur)}
              </p>
            )}
          </>
        )}
        <PlaceChoice label={forPrepayment ? "Paid from" : "Received in"} choice={place} />
        {forPrepayment ? (
          <p className="small" data-testid="savings-after">
            Free money stays the same, less this cycle's payback. You can spend today after this:{" "}
            <b>{formatMoney(after.allowanceMinor, spendCur)}</b>
          </p>
        ) : takeOut ? (
          <p className="small" data-testid="savings-after">
            It goes to free money. You can spend today after this:{" "}
            <b>{formatMoney(after.allowanceMinor, spendCur)}</b>
          </p>
        ) : (
          <p className="small mute">Money from outside the app. Free money stays the same.</p>
        )}
      </section>
      {failed && <p className="error">Not saved. Check the connection and try again.</p>}
      <div className="row">
        <button
          type="button"
          className="btn pri grow"
          disabled={busy || problems.length > 0 || ask.waits}
          onClick={save}
        >
          {takeOut ? "Take out" : "Put in"}
        </button>
      </div>
    </>
  );
}

/**
 * Add income (spec 5, 10): amount, how much of it to savings, the rest to free
 * money, and the new allowance before saving. Kinds: extra income and loan
 * money received as cash (item 19); borrowed from a person (with when it is paid
 * back) and paid back to me (on money lent), saved with their person (item 20).
 * Each names the place the money landed in (spec 6), starting on the one used last.
 */
/** The commitments with `minor` more kept for one of them (SAB-100), for the "after" preview. */
function keptIn<C extends { id?: string; keptMinor?: number }>(
  list: C[],
  id: string | undefined,
  minor: number,
) {
  return minor > 0 && id
    ? list.map((c) => (c.id === id ? { ...c, keptMinor: (c.keptMinor ?? 0) + minor } : c))
    : list;
}

export function AddIncomePage({
  data,
  actions,
  people,
  kind: startKind,
  personId,
  editing,
}: {
  data: Ready;
  actions: SavingsActions;
  people: PeopleActions;
  kind?: string;
  personId?: string;
  /** Extra income or loan money to change in place (SAB-112), its fields filled in. */
  editing?: IncomeRow;
}) {
  const spendCur = data.settings.spendingCurrency;
  const lentOpen = data.people.filter((p) => p.direction === "lent" && !debtProgress(p).closed);
  const firstKind = editing
    ? (editing.kind as IncomeKindAdded)
    : (ADD_INCOME_KINDS as readonly string[]).includes(startKind ?? "")
      ? (startKind as IncomeKindAdded)
      : "extra";
  const [kind, setKind] = useState<IncomeKindAdded>(firstKind);
  const [whoId, setWhoId] = useState(lentOpen.find((p) => p.id === personId)?.id ?? lentOpen[0]?.id ?? "");
  const who = kind === "paid_back" ? lentOpen.find((p) => p.id === whoId) : undefined;
  const [cur, setCur] = useState(editing?.currency ?? who?.currency ?? spendCur);
  const today = useToday(data.settings.homeTimeZone);
  const [text, setText] = useState(
    editing
      ? toText(editing.amountMinor, editing.currency)
      : who
        ? toText(debtProgress(who).owedMinor, who.currency)
        : "",
  );
  const [savedText, setSavedText] = useState(
    editing && editing.toSavingsMinor > 0 ? toText(editing.toSavingsMinor, editing.currency) : "",
  );
  const [name, setName] = useState("");
  const [note, setNote] = useState(editing?.note ?? "");
  const [paybackOn, setPaybackOn] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const amountMinor = parseAmount(text, cur) ?? 0;
  const toSavingsMinor = parseAmount(savedText, cur) ?? 0;
  const place = usePlaceChoice(
    data.places,
    cur,
    "in",
    false,
    editing ? (editing.placeId ?? null) : undefined,
  );
  const problems: string[] = checkIncome(
    { kind, currency: cur, amountMinor, toSavingsMinor },
    currencyContext(data),
  );
  const payback = kind === "borrowed" && paybackOn ? { plannedMinor: amountMinor, dueOn: paybackOn } : null;
  if (kind === "borrowed") {
    problems.push(
      ...checkPersonDebt(
        { direction: "borrowed", personName: name, currency: cur, amountMinor, toSavingsMinor, payback },
        { ...currencyContext(data), cycleStartedOn: data.cycle.startedOn },
      ),
    );
  }
  // Keep it for a coming-up payback (SAB-100), so free money does not rise by it:
  // on by default for a payback of the same split bill.
  const targets = who
    ? keepTargets(
        data.commitments
          .filter((c) => c.currency === who.currency)
          .map((c) => ({
            ...c,
            kind: c.kind as "person_payback",
            splitId: data.people.find((x) => x.id === c.personDebtId)?.splitId ?? null,
          })),
        data.cycle.expectedSalaryOn,
        who.splitId ?? null,
      )
    : [];
  const [keepOn, setKeepOn] = useState<boolean | null>(null);
  const [keepId, setKeepId] = useState("");
  const target = targets.find((t) => t.id === keepId) ?? targets[0];
  const keeping = !!target && (keepOn ?? target.ofSplit);
  const keepMinor =
    keeping && target ? Math.max(0, Math.min(target.roomMinor, amountMinor - toSavingsMinor)) : 0;
  if (kind === "paid_back") {
    if (!who) problems.push("entry");
    else
      problems.push(...checkGotBack({ amountMinor, toSavingsMinor, keepMinor }, who, target?.roomMinor ?? 0));
  }
  // Money counted already with no entry of its own (SAB-129): this income may be it. The user says so.
  const counted = editing ? [] : notEnteredIncomes(data.incomes, cur);
  const countedMinor = counted.reduce((n, i) => n + i.amountMinor, 0);
  const asksCounted = countedMinor > 0 && (kind === "extra" || kind === "loan");
  const [isCounted, setIsCounted] = useState<boolean | null>(null);
  const fromCounted = asksCounted && isCounted === true;
  if (asksCounted && isCounted === null) problems.push("counted");
  const taken = new Map(
    (fromCounted ? takeFromCounted(counted, amountMinor) : []).map((t) => [t.income.id, t.leftMinor]),
  );
  const entries = entriesOf(data);
  const after = todayView(
    amountMinor > 0 && toSavingsMinor <= amountMinor
      ? {
          ...entries,
          incomes: [
            // An edit (SAB-112) replaces the saved one, on its own day.
            ...data.incomes
              .filter((i) => i.id !== editing?.id)
              .map((i) => ({ ...i, amountMinor: taken.get(i.id) ?? i.amountMinor })),
            { kind, currency: cur, amountMinor, toSavingsMinor, receivedOn: editing?.receivedOn ?? today },
          ],
          // A payback due by the salary day is set aside at once; money kept stays set aside.
          commitments: payback
            ? [...entries.commitments, { ...payback, currency: cur, state: "open" as const }]
            : keptIn(entries.commitments, target?.id, keepMinor),
        }
      : entries,
    today,
  );

  function pickKind(k: IncomeKindAdded) {
    setKind(k);
    if (k === "paid_back") pickWho(whoId);
  }

  function pickWho(id: string) {
    setWhoId(id);
    const p = lentOpen.find((x) => x.id === id);
    if (!p) return;
    setCur(p.currency);
    setText(toText(debtProgress(p).owedMinor, p.currency));
    setSavedText("");
  }

  async function save() {
    setBusy(true);
    setFailed(false);
    place.remember();
    const saved = await unlessKept(send);
    setBusy(false);
    if (saved === "kept") return;
    if (saved) moveOn(editing ? "Incomes" : kind === "borrowed" || kind === "paid_back" ? "People" : "Money");
    else setFailed(true);
  }

  async function send(): Promise<boolean> {
    return editing
      ? await actions.editIncome(editing, {
          kind: kind as "extra" | "loan",
          amountMinor,
          toSavingsMinor,
          currency: cur,
          placeId: place.placeId,
          note: note.trim() || null,
        })
      : kind === "borrowed"
        ? await people.add({
            direction: "borrowed",
            personName: name.trim(),
            currency: cur,
            amountMinor,
            toSavingsMinor,
            payback,
            placeId: place.placeId,
          })
        : kind === "paid_back" && who
          ? await people.gotBack(
              who,
              amountMinor,
              toSavingsMinor,
              place.placeId,
              keepMinor > 0 && target
                ? { commitmentId: target.id, minor: keepMinor, name: target.name }
                : null,
            )
          : await actions.addIncome(
              kind,
              amountMinor,
              toSavingsMinor,
              cur,
              fromCounted ? null : place.placeId,
              note.trim() || null,
              undefined,
              fromCounted ? counted : [],
            );
  }

  return (
    <>
      <Back to={editing ? "Incomes" : "Money"} />
      <h1>{editing ? "Edit income" : "Add income"}</h1>
      <section className="card stack">
        <fieldset className="stack" aria-label="Kind">
          <div className="row wrap">
            {(
              [
                ["extra", "Extra income"],
                ["loan", "Loan money"],
                ["borrowed", "Borrowed"],
                ["paid_back", "Paid back to me"],
              ] as const
            )
              // An edit (SAB-112) swaps only between the kinds with no person or payback links.
              .filter(([k]) => !editing || k === "extra" || k === "loan")
              .map(([k, label]) => (
                <label key={k} className="row check grow">
                  <input type="radio" name="income-kind" checked={kind === k} onChange={() => pickKind(k)} />
                  <span>{label}</span>
                </label>
              ))}
          </div>
          <span className="tiny mute">
            {kind === "loan"
              ? "A loan paid to you as cash. Add the loan itself under Money › New loan or instalments."
              : kind === "borrowed"
                ? "Money a person lent you. It is listed under People until you pay it back."
                : kind === "paid_back"
                  ? "Money you lent coming back. Dated today."
                  : "A bonus, a refund. Dated today."}
            {editing && ` Keeps its day, ${dayLabel(editing.receivedOn)}.`}
          </span>
        </fieldset>
        {kind === "borrowed" && (
          <label className="field">
            From whom
            <input
              value={name}
              maxLength={PERSON_NAME_MAX}
              placeholder="Name"
              onChange={(e) => setName(e.target.value)}
            />
          </label>
        )}
        {(kind === "extra" || kind === "loan") && (
          <label className="field">
            From whom or what (optional)
            <input
              value={note}
              maxLength={INCOME_NOTE_MAX}
              placeholder="Harsha, drinks night"
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
        )}
        {kind === "paid_back" &&
          (lentOpen.length === 0 ? (
            <p className="small mute">Nobody owes you money. Add it under People › I lent money first.</p>
          ) : (
            <label className="field">
              Who paid you back
              <select value={whoId} onChange={(e) => pickWho(e.target.value)}>
                {lentOpen.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.personName} · owes {formatMoney(debtProgress(p).owedMinor, p.currency)}
                  </option>
                ))}
              </select>
            </label>
          ))}
        {kind !== "paid_back" && (
          <CurrencyChoice
            currencies={currenciesOf(data.settings)}
            value={cur}
            onChange={(c) => {
              setCur(c);
              setText("");
              setSavedText("");
            }}
          />
        )}
        <AmountField label="Amount" text={text} currency={cur} onChange={setText} />
        {problems.includes("too_much") && <p className="small bad">More than they owe you.</p>}
        <AmountField label="To savings" text={savedText} currency={cur} onChange={setSavedText} />
        {kind === "paid_back" && target && (
          <div className="stack">
            <label className="row check">
              <input type="checkbox" checked={keeping} onChange={(e) => setKeepOn(e.target.checked)} />
              <span>
                Keep for{" "}
                {targets.length > 1 ? (
                  <select
                    aria-label="Keep for which payback"
                    value={target.id}
                    onChange={(e) => setKeepId(e.target.value)}
                  >
                    {targets.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name} · {dayLabel(t.commitment.dueOn)}
                      </option>
                    ))}
                  </select>
                ) : (
                  target.name
                )}
              </span>
            </label>
            <span className="tiny mute" data-testid="income-keep">
              {keeping
                ? `${formatMoney(keepMinor, cur)} stays set aside for it, due ${dayLabel(target.commitment.dueOn)}.`
                : `Due ${dayLabel(target.commitment.dueOn)}, after salary day. Off: this money is free to spend now.`}
            </span>
          </div>
        )}
        {problems.includes("to_savings") ? (
          <p className="small bad">To savings can't be more than the amount.</p>
        ) : (
          <p className="small" data-testid="income-split">
            To free money: <b>{formatMoney(Math.max(0, amountMinor - toSavingsMinor - keepMinor), cur)}</b>
          </p>
        )}
        {asksCounted && (
          <fieldset className="stack" aria-label="Counted already" data-testid="counted-already">
            <span>Is this the {formatMoney(countedMinor, cur)} counted already?</span>
            <span className="tiny mute">
              You counted it as "{NOT_ENTERED_NOTE}" because your places held it.
            </span>
            <div className="row wrap">
              {(
                [
                  [true, "Yes, the same money"],
                  [false, "No, new money"],
                ] as const
              ).map(([v, label]) => (
                <label key={label} className="row check grow">
                  <input
                    type="radio"
                    name="counted-already"
                    checked={isCounted === v}
                    onChange={() => setIsCounted(v)}
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {countedMinor > 0 && !asksCounted && (
          <p className="tiny mute" data-testid="counted-hint">
            {formatMoney(countedMinor, cur)} is counted already as "{NOT_ENTERED_NOTE}". If this is that
            money, delete it from <a href="#Incomes">Income</a> first.
          </p>
        )}
        {fromCounted ? (
          <p className="tiny mute">Your places hold it already, so none of them changes.</p>
        ) : (
          <PlaceChoice label="Received in" choice={place} />
        )}
        {kind === "borrowed" && (
          <label className="field">
            Pay back on
            <input
              type="date"
              value={paybackOn}
              min={data.cycle.startedOn}
              onChange={(e) => setPaybackOn(e.target.value)}
            />
            <span className="tiny mute">
              Optional. The whole amount is set aside as a payback on that day; change it later on its page.
            </span>
          </label>
        )}
        <p className="small" data-testid="income-after">
          You can spend today after this: <b>{formatMoney(after.allowanceMinor, spendCur)}</b>
        </p>
      </section>
      {failed && <p className="error">Not saved. Check the connection and try again.</p>}
      <div className="row">
        <button type="button" className="btn pri grow" disabled={busy || problems.length > 0} onClick={save}>
          {editing ? "Save change" : "Add income"}
        </button>
      </div>
    </>
  );
}
