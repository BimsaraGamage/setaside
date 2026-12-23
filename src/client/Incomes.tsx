import { Fragment, useState } from "react";
import { formatMoney, type IncomeKind } from "../money";
import { dayLabel, type Ready } from "./data";
import { unlessKept } from "./GoalsKept";
import { BackLink } from "./nav";
import { Money } from "./Paper";
import type { SavingsActions } from "./Savings";

/** An income as the lists need it (SAB-90). */
export interface IncomeItem {
  id: string;
  kind: IncomeKind;
  currency: string;
  amountMinor: number;
  toSavingsMinor: number;
  receivedOn: string;
  note?: string | null;
  placeId?: string | null;
  personDebtId?: string | null;
}

const kindName: Record<IncomeKind, string> = {
  salary: "Salary",
  opening: "Started with",
  extra: "Extra income",
  loan: "Loan money",
  borrowed: "Borrowed",
  paid_back: "Paid back to me",
  leftover: "Leftover saved",
};

/** Incomes a list shows, newest first: a saved leftover is a savings move, not money in. */
export function listedIncomes<T extends IncomeItem>(incomes: T[]): T[] {
  return incomes
    .map((i, at) => ({ i, at }))
    .filter(({ i }) => i.kind !== "leftover")
    .sort((a, b) =>
      a.i.receivedOn === b.i.receivedOn ? b.at - a.at : a.i.receivedOn < b.i.receivedOn ? 1 : -1,
    )
    .map(({ i }) => i);
}

/** Who or what it came from: the note, or the person; else its kind. */
function titleOf(data: Pick<Ready, "people">, i: IncomeItem): string {
  if (i.note) return i.note;
  const who = i.personDebtId ? data.people.find((p) => p.id === i.personDebtId)?.personName : undefined;
  if (who && i.kind === "borrowed") return `Borrowed from ${who}`;
  if (who && i.kind === "paid_back") return `${who} paid back`;
  return kindName[i.kind];
}

/** "Extra income · 4 Dec · People's Bank · Rs 1,000 to savings". */
function detailsOf(data: Pick<Ready, "people" | "places">, i: IncomeItem): string {
  const title = titleOf(data, i);
  const place = i.placeId ? data.places.find((p) => p.id === i.placeId)?.name : undefined;
  return [
    title !== kindName[i.kind] && kindName[i.kind],
    dayLabel(i.receivedOn),
    place,
    i.toSavingsMinor > 0 &&
      (i.toSavingsMinor === i.amountMinor
        ? "all to savings"
        : `${formatMoney(i.toSavingsMinor, i.currency)} to savings · ${formatMoney(i.amountMinor - i.toSavingsMinor, i.currency)} to free money`),
  ]
    .filter(Boolean)
    .join(" · ");
}

function IncomeLine({ data, income }: { data: Pick<Ready, "people" | "places">; income: IncomeItem }) {
  return (
    <>
      <span className="grow">
        {titleOf(data, income)}
        <span className="tiny mute block">{detailsOf(data, income)}</span>
      </span>
      <b>
        <Money>{formatMoney(income.amountMinor, income.currency)}</Money>
      </b>
    </>
  );
}

/** Money's Income row (SAB-90): how many came in this cycle. */
export function MoneyIncomeRow({ data }: { data: Ready }) {
  const n = listedIncomes(data.incomes).length;
  return (
    <a className="env-row paper sun link" href="#Incomes">
      <span className="grow">Income</span>
      <b className="small" data-testid="money-incomes">
        {n} this cycle
      </b>
    </a>
  );
}

/**
 * This cycle's income, newest first (SAB-90): salary, extra income, loan money, borrowed and paid
 * back, with who it came from, where it landed and the savings split. Tap extra income or loan money
 * to edit it in place (SAB-112) or delete it, a Got it back to delete it (Undo in the toast); borrowed money opens its person entry; salary
 * and opening money are changed on salary day.
 */
export function IncomesPage({ data, actions }: { data: Ready; actions: SavingsActions }) {
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const list = listedIncomes(data.incomes);
  return (
    <>
      <div className="row">
        <BackLink parent="Money" />
        <span className="grow" />
        <a className="btn link" href="#AddIncome">
          Add income
        </a>
      </div>
      <h1>Income</h1>
      <p className="small mute">
        This cycle, from {dayLabel(data.cycle.startedOn)}. Tap one to edit or delete it.
      </p>
      {list.length === 0 && <p className="mute">No income yet.</p>}
      {list.length > 0 && (
        <section className="card">
          {list.map((i) => {
            if (i.kind === "borrowed" && i.personDebtId) {
              return (
                <a key={i.id} className="li tap link" href={`#Person/${i.personDebtId}`} data-testid="income">
                  <IncomeLine data={data} income={i} />
                </a>
              );
            }
            if (i.kind !== "extra" && i.kind !== "loan" && i.kind !== "paid_back") {
              return (
                <div key={i.id} className="li" data-testid="income">
                  <IncomeLine data={data} income={i} />
                </div>
              );
            }
            return (
              <Fragment key={i.id}>
                <button
                  type="button"
                  className="li tap"
                  aria-expanded={open === i.id}
                  onClick={() => setOpen(open === i.id ? null : i.id)}
                  data-testid="income"
                >
                  <IncomeLine data={data} income={i} />
                </button>
                {open === i.id && (
                  <div className="row wrap row-do">
                    <span className="tiny mute">
                      {i.kind === "paid_back"
                        ? "Delete takes it back off free money, savings and its place."
                        : "Edit changes it in place, same day. Delete takes it back off free money, savings and its place."}
                    </span>
                    {i.kind !== "paid_back" && (
                      // Extra income and loan money only (SAB-112): Got it back keeps its person links.
                      <a className="btn link" href={`#AddIncome/edit/${i.id}`}>
                        Edit
                      </a>
                    )}
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        await unlessKept(() => actions.deleteIncome(i));
                        setBusy(false);
                        setOpen(null);
                      }}
                    >
                      Delete
                    </button>
                  </div>
                )}
              </Fragment>
            );
          })}
        </section>
      )}
    </>
  );
}

/** A past cycle's income (SAB-90), read only, newest first. */
export function PastIncomes({ data, incomes }: { data: Ready; incomes: IncomeItem[] }) {
  const list = listedIncomes(incomes);
  if (list.length === 0) return null;
  return (
    <section className="card" aria-labelledby="past-incomes-h">
      <h3 id="past-incomes-h">Income</h3>
      {list.map((i) => (
        <div key={i.id} className="li" data-testid="past-income">
          <IncomeLine data={data} income={i} />
        </div>
      ))}
    </section>
  );
}
