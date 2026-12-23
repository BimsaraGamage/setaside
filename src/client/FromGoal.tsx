import { useState } from "react";
import {
  type FromGoal,
  formatMoney,
  goalRestMinor,
  goalUnspentMinor,
  mostInOneGoMinor,
  savingsInNoGoalMinor,
  savingsTotal,
} from "../money";
import type { Ready } from "./data";
import { heldGoals } from "./Goals";

/** How much of an amount out of savings must be a goal's (SAB-134): 0 up to what is in no goal. */
export const restMinor = (data: Ready, currency: string, amountMinor: number) => {
  const totalMinor = savingsTotal(data.savings, currency);
  return amountMinor > totalMinor ? 0 : goalRestMinor(heldGoals(data), currency, { amountMinor, totalMinor });
};

/** Which goal money out of savings comes from (spec 5, 10, SAB-134), for Take out, a prepayment and Pay extra. */
export interface GoalPick {
  currency: string;
  /** The savings, and how much of them is in no goal. */
  totalMinor: number;
  freeMinor: number;
  /** The part that is a goal's money; 0: nothing to ask. */
  restMinor: number;
  /** The goals with enough left for that part. */
  choices: { id: string; name: string; leftMinor: number; stopped: boolean }[];
  /** The goal tapped, whether or not it is asked for. */
  tapped: string | null;
  /** The goal tapped, or the only one there is. */
  picked: string | null;
  pick: (id: string | null) => void;
  /** What the save sends; null while there is nothing to ask or nothing picked. */
  fromGoal: FromGoal | null;
  /** The most one go can take. */
  mostMinor: number;
  /** It can't be saved yet: no goal is picked, or no single goal covers it. */
  waits: boolean;
}

export function useGoalPick(data: Ready, currency: string, amountMinor: number): GoalPick {
  const [tapped, pick] = useState<string | null>(null);
  const goals = heldGoals(data);
  const totalMinor = savingsTotal(data.savings, currency);
  const rest = amountMinor > totalMinor ? 0 : goalRestMinor(goals, currency, { amountMinor, totalMinor });
  const choices =
    rest === 0
      ? []
      : goals.flatMap((g) => {
          const leftMinor = goalUnspentMinor(g);
          return g.currency === currency && leftMinor >= rest
            ? [{ id: g.id, name: g.name, leftMinor, stopped: g.stopped }]
            : [];
        });
  const only = choices.length === 1 ? choices[0] : undefined;
  const picked = (only ?? choices.find((c) => c.id === tapped))?.id ?? null;
  return {
    currency,
    totalMinor,
    freeMinor: Math.max(0, savingsInNoGoalMinor(goals, currency, totalMinor)),
    restMinor: rest,
    choices,
    tapped,
    picked,
    pick,
    fromGoal: picked ? { goalId: picked, amountMinor: rest } : null,
    mostMinor: mostInOneGoMinor(goals, currency, totalMinor),
    waits: rest > 0 && !picked,
  };
}

/** "Which goal?": shown only when the amount is past what is in no goal (SAB-134). */
export function WhichGoal({ ask }: { ask: GoalPick }) {
  if (ask.restMinor === 0) return null;
  const money = (n: number) => formatMoney(n, ask.currency);
  const goal = ask.choices.find((c) => c.id === ask.picked);
  return (
    <fieldset className="stack" aria-label="Which goal?" data-testid="which-goal">
      <p className="tiny mute">
        Savings {money(ask.totalMinor)} · {money(ask.freeMinor)} in no goal
      </p>
      {ask.choices.length === 0 ? (
        <p className="small bad">
          No single goal has the other {money(ask.restMinor)}. Take it out in two goes: at most{" "}
          {money(ask.mostMinor)} in one.
        </p>
      ) : (
        <>
          <p className="small">
            {ask.freeMinor > 0
              ? `${money(ask.restMinor)} of this is a goal's money.`
              : "This is a goal's money."}{" "}
            Which goal?
          </p>
          <div className="chips">
            {ask.choices.map((c) => (
              <button
                key={c.id}
                type="button"
                className="btn"
                aria-pressed={c.id === ask.picked}
                onClick={() => ask.pick(c.id)}
              >
                {c.name}
              </button>
            ))}
          </div>
          {goal && (
            <p className="tiny mute" data-testid="goal-take-out-note">
              {goal.name} {money(goal.leftMinor)} → {money(goal.leftMinor - ask.restMinor)}.
              {!goal.stopped && " The next salary day's share grows to make it up."}
            </p>
          )}
        </>
      )}
    </fieldset>
  );
}
