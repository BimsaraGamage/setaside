import { formatMoney, goalFits, type NextCycleGroup, type NextCycleInput, nextCyclePreview } from "../money";
import { dayLabel, type Ready } from "./data";
import { goalEntry } from "./Goals";
import { Envelope, Money } from "./Paper";

const LABELS: [NextCycleGroup, string][] = [
  ["bills", "Bills"],
  ["pots", "Pots"],
  ["savings", "Savings"],
  ["people", "People"],
  ["plans", "Plans"],
];

/**
 * Plan's Next cycle (spec 6, Next cycle preview), Plan's one plum envelope: on its note what the next cycle will
 * set aside, by group with its items; on the envelope the free money left from this cycle's salary, and Within
 * budget or Over by. When goals' shares are what makes it over (SAB-153), a slip under it says the date that fits:
 * it opens the goal with that date filled in, and only he saves it.
 */
export function NextCycleCard({ data }: { data: Ready }) {
  const cur = data.settings.spendingCurrency;
  const salary = data.incomes.find((i) => i.kind === "salary");
  const input: NextCycleInput = {
    spendingCurrency: cur,
    salaryCurrency: data.settings.salaryCurrency,
    countingRate: data.settings.countingRate,
    expectedSalaryOn: data.cycle.expectedSalaryOn,
    usualPayDay: data.settings.usualPayDay,
    salaryMinor: salary ? salary.amountMinor : null,
    commitments: data.commitments,
    recurring: data.recurring,
    pots: data.pots,
    prepayments: data.prepayments,
    plans: data.plans,
    goals: data.goals.map((g) => goalEntry(data, g)),
  };
  const p = nextCyclePreview(input);
  const fits = goalFits(input).flatMap((f) => {
    const goal = data.goals.find((g) => g.id === f.goalId);
    return goal ? [{ ...f, goal, nowMinor: p.goalShares[f.goalId] ?? 0 }] : [];
  });
  const money = (m: number) => formatMoney(m, cur);
  return (
    <section aria-labelledby="next-cycle-h" data-testid="next-cycle">
      <div className="row head">
        <h3 id="next-cycle-h" className="grow">
          Next cycle
        </h3>
        <span className="tiny mute">from {dayLabel(p.startsOn)}</span>
      </div>
      <Envelope
        paper="plum"
        size="hero"
        className="next-cycle"
        note={
          <>
            {p.items.length === 0 && <p className="tiny mute">Nothing to set aside yet.</p>}
            {LABELS.filter(([g]) => p.items.some((i) => i.group === g)).map(([g, label]) => (
              <details key={g} className="li group" data-testid={`next-cycle-${g}`}>
                <summary className="row tap">
                  <span className="grow">{label}</span>
                  <b className="small">{money(p.groups[g])}</b>
                </summary>
                {p.items
                  .filter((i) => i.group === g)
                  .map((i, n) => (
                    <div key={`${i.name}-${n}`} className="row tiny mute item">
                      <span className="grow">{i.name}</span>
                      <span>{formatMoney(i.minor, i.currency)}</span>
                    </div>
                  ))}
              </details>
            ))}
            <div className="li row">
              <b className="grow">To set aside</b>
              <b data-testid="next-cycle-total">{money(p.totalMinor)}</b>
            </div>
            {p.salaryMinor !== null && (
              <div className="li row">
                <span className="grow">Salary (this cycle's)</span>
                <span className="small">{money(p.salaryMinor)}</span>
              </div>
            )}
          </>
        }
      >
        {p.freeMinor !== null && (
          <>
            <div className="row next-free">
              <b className="grow">Free money left</b>
              <b className={`lg${p.freeMinor < 0 ? " bad" : ""}`} data-testid="next-cycle-free">
                <Money>{money(p.freeMinor)}</Money>
              </b>
            </div>
            <p>
              <span className={`verdict ${p.freeMinor < 0 ? "bad" : "ok"}`} data-testid="next-cycle-verdict">
                {p.freeMinor < 0 ? `Over by ${money(-p.freeMinor)}` : "Within budget"}
              </span>
            </p>
          </>
        )}
        <p className="tiny mute">
          {p.salaryMinor === null ? "No salary yet to compare with. " : ""}
          Leaves out what is left of this cycle and card bills. Salary day sets the real amounts.
        </p>
      </Envelope>
      {fits.length > 0 && (
        <div className="tuck slip small" data-testid="goal-fits">
          <p>{fits.length === 1 ? "A later date would fit:" : "Later dates for all of these would fit:"}</p>
          {fits.map(({ goal, byOn, shareMinor, nowMinor }) => (
            <a key={goal.id} className="li tap link" href={`#Goal/${goal.id}/${byOn}`}>
              <span className="grow">
                <b>
                  {goal.name} by {dayLabel(byOn, false)} {byOn.slice(0, 4)}
                </b>
                <span className="tiny mute block">
                  {formatMoney(shareMinor, goal.currency)} a cycle, not {formatMoney(nowMinor, goal.currency)}
                </span>
              </span>
              <span className="mute">›</span>
            </a>
          ))}
        </div>
      )}
    </section>
  );
}
