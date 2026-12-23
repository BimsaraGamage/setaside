import { useState } from "react";
import { formatMoney, mostInOneGoMinor, savingsNotInPlacesMinor, savingsTotal } from "../money";
import { currenciesOf } from "./CurrencyChoice";
import { entriesOf, type Ready } from "./data";
import { useGoalPick, WhichGoal } from "./FromGoal";
import { heldGoals } from "./Goals";
import { placesOf } from "./Places";
import { balancesAge } from "./PutToward";
import type { SavingsActions } from "./Savings";

interface Props {
  data: Ready;
  actions: SavingsActions;
  /** The screen it is on: Savings leads to the places, Where my money is to the place set longest ago. */
  on: "savings" | "places";
}

/**
 * Savings the places do not hold (spec 5, 10, SAB-136): how much, how old the
 * balances are, and one tap that lowers savings by it, with Undo, or a look at
 * the places first. Nothing changes by itself.
 */
export function SavingsMissing({ data, actions, on }: Props) {
  const { totals } = placesOf(data);
  const entries = entriesOf(data);
  return currenciesOf(data.settings).map((currency) => {
    const missingMinor = savingsNotInPlacesMinor(totals, currency, entries);
    if (missingMinor === 0) return null;
    return <Missing key={currency} {...{ data, actions, on, currency, missingMinor }} />;
  });
}

function Missing({
  data,
  actions,
  on,
  currency,
  missingMinor,
}: Props & { currency: string; missingMinor: number }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const totalMinor = savingsTotal(data.savings, currency);
  // Past what one goal can take, the rest is said again after this one.
  const byMinor = Math.min(missingMinor, mostInOneGoMinor(heldGoals(data), currency, totalMinor));
  const ask = useGoalPick(data, currency, byMinor);
  const money = (n: number) => formatMoney(n, currency);
  const oldest = data.places
    .filter((p) => !p.archived && p.checkedAt !== null)
    .sort((a, b) => (a.checkedAt ?? 0) - (b.checkedAt ?? 0))[0];
  return (
    <section
      className="card stack"
      role="alert"
      aria-label={`${currency} savings not in your places`}
      data-testid={`savings-missing-${currency}`}
    >
      <p className="small bad">
        {money(missingMinor)} of your {money(totalMinor)} savings is not in your places.
      </p>
      <p className="tiny mute">{balancesAge(data)}</p>
      <WhichGoal ask={ask} />
      <button
        type="button"
        className="btn"
        disabled={busy || ask.waits}
        onClick={async () => {
          setBusy(true);
          setFailed(!(await actions.lower(byMinor, currency, ask.fromGoal)));
          setBusy(false);
        }}
      >
        Lower savings by {money(byMinor)}
      </button>
      <p className="tiny mute">For money that is gone. Free money stays the same.</p>
      {on === "savings" ? (
        <a className="btn link" href="#Places">
          Check my places
        </a>
      ) : (
        oldest && (
          <a className="btn link" href={`#Place/${oldest.id}`}>
            Check {oldest.name}
          </a>
        )
      )}
      {failed && <p className="error">Not saved. Check the connection and try again.</p>}
    </section>
  );
}
