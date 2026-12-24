import { type ReactNode, useState } from "react";
import { formatMoney, mostInOneGoMinor, savingsTotal } from "../money";
import type { Ready } from "./data";
import { useGoalPick, WhichGoal } from "./FromGoal";
import { heldGoals } from "./Goals";
import { placesOf } from "./Places";
import { balancesAge } from "./PutToward";
import type { SavingsActions } from "./Savings";

/**
 * Savings the places do not hold (spec 5, 10, SAB-136), on Savings: how much, and that it is a part of the one
 * gap on Where my money is (SAB-151). Checking the places comes first; nothing changes by itself.
 */
export function SavingsMissing({ data, actions }: { data: Ready; actions: SavingsActions }) {
  return placesOf(data)
    .says.filter((s) => s.savingsMinor > 0)
    .map((s) => (
      <section
        key={s.currency}
        className="card stack airmail"
        role="alert"
        aria-label={`${s.currency} savings not in your places`}
      >
        <SavingsPart data={data} actions={actions} currency={s.currency} missingMinor={s.savingsMinor}>
          <p className="small">
            {s.gapMinor > s.savingsMinor && `Part of the ${formatMoney(s.gapMinor, s.currency)} to find. `}
            {balancesAge(data)}
          </p>
          <a className="btn pri link wide" href="#Places">
            Check my places
          </a>
        </SavingsPart>
      </section>
    ));
}

/** How much of the savings is missing, and one tap that lowers savings by it, with Undo. */
export function SavingsPart({
  data,
  actions,
  currency,
  missingMinor,
  children,
}: {
  data: Ready;
  actions: SavingsActions;
  currency: string;
  missingMinor: number;
  /** What to do before lowering savings. */
  children?: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const totalMinor = savingsTotal(data.savings, currency);
  // Past what one goal can take, the rest is said again after this one.
  const byMinor = Math.min(missingMinor, mostInOneGoMinor(heldGoals(data), currency, totalMinor));
  const ask = useGoalPick(data, currency, byMinor);
  const money = (n: number) => formatMoney(n, currency);
  return (
    <div className="stack" data-testid={`savings-missing-${currency}`}>
      <p className="bad">
        {money(missingMinor)} of your {money(totalMinor)} savings is not in your places.
      </p>
      {children}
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
      <p className="tiny mute">Only for money that is gone. Free money stays the same.</p>
      {failed && <p className="error">Not saved. Check the connection and try again.</p>}
    </div>
  );
}
