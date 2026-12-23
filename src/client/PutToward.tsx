import { formatMoney, otherCurrency, type PutPart, type PutToward, putToward, todayIn } from "../money";
import { type Commitment, dayLabel, entriesOf, type Ready } from "./data";
import { placesOf } from "./Places";

/** What can go toward a set-aside now with everything else covered (spec 5, SAB-129), from what is on this phone. */
export const putTowardNow = (data: Ready, c: Commitment): PutToward =>
  putToward({ entries: entriesOf(data), savings: data.savings, cards: data.cards }, c, placesOf(data).totals);

/** Where free money comes from, in one line (SAB-129). */
export const FREE_MONEY_IS =
  "Free money is what you have, less everything set aside: bills, pots, card spends and savings. " +
  "Money in a bank account can already be spoken for, so it is not all free.";

/**
 * How old the balances behind a number are (SAB-129): the day the oldest was typed,
 * over every place in use. Null with no place.
 */
export function balancesAge(data: Ready): string | null {
  const used = data.places.filter((p) => !p.archived);
  if (used.length === 0) return null;
  const days = used.map((p) => p.checkedAt);
  const known = days.filter((d): d is number => d !== null);
  if (known.length < days.length)
    return "Some places have no balance yet: set each one to check this number.";
  const oldest = dayLabel(todayIn(data.settings.homeTimeZone, Math.min(...known)));
  return used.length === 1
    ? `Your place's balance was set ${oldest}.`
    : `The oldest of your places' balances was set ${oldest}.`;
}

/** The working behind "You can move now", step by step in plain words (SAB-129). */
export function PutTowardWorking({ data, put, currency }: { data: Ready; put: PutToward; currency: string }) {
  const other = otherCurrency(data.settings);
  const rupees = currency === data.settings.spendingCurrency ? other : data.settings.spendingCurrency;
  const label: Record<PutPart, string> = {
    held: put.fromPlaces ? `In your ${currency} places` : `The ${currency} you have`,
    savings: "Already in savings",
    cards: "Held for card spends",
    pots: "Left in pots",
    bills: "Other bills and set-asides",
    otherShort: `Needed for your ${rupees} bills, pots, cards and savings`,
    otherCovers: `Covered by your ${rupees}`,
  };
  const spare = put.steps.reduce((sum, s) => sum + s.minor, 0);
  const age = balancesAge(data);
  return (
    <details className="stack" data-testid="working">
      <summary className="tap link">How it was worked out</summary>
      {put.steps.map((s) => (
        <div key={s.part} className="li" data-testid={`working-${s.part}`}>
          <span className="grow">{label[s.part]}</span>
          <b className="small">
            {s.part !== "held" && (s.minor < 0 ? "−" : "+")}
            {formatMoney(s.part === "held" ? s.minor : Math.abs(s.minor), currency)}
          </b>
        </div>
      ))}
      {put.noRate ? (
        <p className="small">No counting rate yet: set one to tell how much of it your {rupees} needs.</p>
      ) : (
        <div className="li">
          <span className="grow">{spare < 0 ? "Short" : "Left for this"}</span>
          <b className="small" data-testid="working-left">
            {formatMoney(Math.abs(spare), currency)}
          </b>
        </div>
      )}
      {spare > 0 && put.nowMinor === 0 && !put.noRate && (
        <p className="tiny mute">Too little to be worth a move.</p>
      )}
      {age && (
        <p className="tiny mute" data-testid="balances-age">
          {age}
        </p>
      )}
      <p className="tiny mute">{FREE_MONEY_IS}</p>
    </details>
  );
}

/** This cycle's goal shares still to move, in the plan's order. */
const openShares = (data: Ready) => data.commitments.filter((c) => c.goalId && c.state === "open");

/** A goal's page (SAB-129): what can go toward this cycle's share now; opens the move with it filled in. */
export function GoalPutToward({ data, goalId }: { data: Ready; goalId: string }) {
  return openShares(data)
    .filter((c) => c.goalId === goalId)
    .map((c) => {
      const put = putTowardNow(data, c);
      const money = (m: number) => formatMoney(m, c.currency);
      if (put.stillMinor <= 0) return null;
      return (
        <a key={c.id} className="li tap link" href={`#Pay/${c.id}`} data-testid="goal-put-toward">
          <span className="grow">
            {put.nowMinor > 0
              ? `You can put ${money(put.nowMinor)} toward this now${put.staysMinor > 0 ? "." : "; everything else stays covered."}`
              : "Nothing can go toward this now: your other set-asides need the money."}
            {put.staysMinor > 0 && (
              <span className="tiny mute block">
                {put.nowMinor > 0
                  ? `Not enough yet for the other ${money(put.staysMinor)} of this cycle's share.`
                  : `This cycle's share, ${money(put.staysMinor)}, stays for later.`}
              </span>
            )}
          </span>
          <span className="small mute">›</span>
        </a>
      );
    });
}

/**
 * Today (SAB-129): a line for each goal share that can only partly move now. Money is short then, and
 * the lines around it say so: it names what is not covered, never "everything else stays covered" (SAB-141).
 */
export function TodayPutToward({ data }: { data: Ready }) {
  return openShares(data).map((c) => {
    const put = putTowardNow(data, c);
    if (put.nowMinor <= 0 || put.staysMinor <= 0) return null;
    return (
      <a key={c.id} className="li tap link" href={`#Pay/${c.id}`} data-testid="today-put-toward">
        <span className="grow">
          You can put {formatMoney(put.nowMinor, c.currency)} toward {c.name} now
          <span className="tiny mute block">
            Not enough yet for the other {formatMoney(put.staysMinor, c.currency)} of its share.
          </span>
        </span>
        <span className="small mute">›</span>
      </a>
    );
  });
}
