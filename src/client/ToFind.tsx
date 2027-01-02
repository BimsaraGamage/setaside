import {
  formatMoney,
  type GapFrom,
  gapFrom,
  notCountedMinor,
  type PlacesSay,
  type PlaceTotal,
  sendableWithMinor,
  todayIn,
} from "../money";
import { dayLabel, entriesOf, type Place, type Ready } from "./data";
import { Money } from "./Paper";
import type { SavingsActions } from "./Savings";
import { SavingsPart } from "./SavingsMissing";

/** The place in use of this currency whose balance was set longest ago: the first one to check. */
export function oldestPlace<P extends Place>(places: P[], currency: string): P | undefined {
  return places
    .filter((p) => !p.archived && p.currency === currency && p.checkedAt !== null)
    .sort((a, b) => (a.checkedAt ?? 0) - (b.checkedAt ?? 0))[0];
}

/**
 * What is wrong and the one next step (spec 6, 10, SAB-151), on top of Where my money is: a letter a currency
 * with money to find, or with more set aside than there is. Nothing when all is well.
 */
export function Letters({
  data,
  says,
  totals,
  savings,
  onAdd,
}: {
  data: Ready;
  says: PlacesSay[];
  totals: PlaceTotal[];
  savings: SavingsActions;
  onAdd: () => void;
}) {
  if (says.some((s) => s.unset)) {
    const place = data.places.find((p) => !p.archived && p.balanceMinor === null);
    return (
      place && (
        <section className="card stack airmail" aria-label="No balance yet" data-testid="places-unset">
          <p>{place.name} has no balance yet. Set it to see if any money is missing.</p>
          <a className="btn pri link wide" href={`#Place/${place.id}`}>
            Set its balance
          </a>
        </section>
      )
    );
  }
  return says.map((say) => {
    const total = totals.find((t) => t.currency === say.currency);
    if (!total) return null;
    if (say.gapMinor > 0) return <Gap key={say.currency} {...{ data, say, total, savings, onAdd }} />;
    if (say.shortMinor > 0)
      return <Short key={say.currency} say={say} dollars={data.settings.salaryCurrency} />;
    return null;
  });
}

function Gap({
  data,
  say,
  total,
  savings,
  onAdd,
}: {
  data: Ready;
  say: PlacesSay;
  total: PlaceTotal;
  savings: SavingsActions;
  onAdd: () => void;
}) {
  const { currency, gapMinor, savingsMinor } = say;
  const money = (m: number) => formatMoney(m, currency);
  // The typed balances that made the gap (SAB-218): named, and the newest lower one is the place to check.
  const from = gapFrom(data.places, currency, gapMinor);
  const explained = from.sets.length > 0 && from.restMinor === 0;
  const named = from.sets.map((s) => s.place);
  const toCheck = explained
    ? from.sets.find((s) => s.byMinor < 0)?.place
    : // The rest of the gap is somewhere else: first the places not named.
      (oldestPlace(
        data.places.filter((p) => !named.includes(p)),
        currency,
      ) ?? oldestPlace(data.places, currency));
  // A spend on the sheet is in the spending currency; dollars go out by being changed.
  const spends = currency === data.settings.spendingCurrency;
  const restMinor = gapMinor - savingsMinor;
  const checkFirst = !explained && (savingsMinor > 0 || (!spends && !say.likelyChanged));
  const enter = !spends ? (
    <a className={`btn link wide${checkFirst ? "" : " pri"}`} href="#ChangeDollars/gap">
      Change dollars
    </a>
  ) : (
    <button type="button" className={`btn${checkFirst ? "" : " pri"}`} onClick={onAdd}>
      Add the spend
    </button>
  );
  const check = toCheck && (
    <a className={`btn link wide${checkFirst ? " pri" : ""}`} href={`#Place/${toCheck.id}`}>
      Check {toCheck.name}
    </a>
  );
  const why = say.likelyChanged
    ? "Most likely dollars were changed and not entered yet."
    : savingsMinor > 0 && !explained
      ? restMinor > 0 &&
        `${money(restMinor)} of the gap can be ${spends ? "spends" : "changed dollars"} not entered yet.`
      : spends
        ? "Most likely a spend is not entered yet."
        : "Were dollars changed and not entered yet?";
  return (
    <section
      className="card stack airmail to-find"
      aria-label={`${money(gapMinor)} to find`}
      data-testid={`places-gap-${currency}`}
    >
      <p className="find" data-testid={`places-difference-${currency}`}>
        <Money>{money(gapMinor)}</Money> to find
      </p>
      <p>
        Your places hold {money(total.totalMinor)}. The app counts {money(total.appMinor)}.{" "}
        {from.sets.length > 0 && `${setWords(from, money)} `}
        {why}
      </p>
      {toCheck && toCheck.checkedAt !== null && (
        <p className="tiny mute">
          {toCheck.name}'s balance was set {setDay(data, toCheck.checkedAt)}.
        </p>
      )}
      <div className="two-up">
        {checkFirst ? check : enter}
        {checkFirst ? enter : check}
      </div>
      {savingsMinor > 0 && (
        <SavingsPart data={data} actions={savings} currency={currency} missingMinor={savingsMinor} />
      )}
    </section>
  );
}

/** "Cash was set Rs 400 lower than the app had." When it is not all of the gap, it says so. */
function setWords({ sets, restMinor }: GapFrom<Place>, money: (m: number) => string): string {
  const each = sets.map(
    ({ place, byMinor }, i) =>
      `${place.name}${i === 0 ? " was set" : ""} ${money(Math.abs(byMinor))} ${byMinor < 0 ? "lower" : "higher"}${i === 0 ? " than the app had" : ""}`,
  );
  return `${each.join(", ")}${restMinor > 0 ? ": a part of the gap" : ""}.`;
}

function setDay(data: Ready, at: number): string {
  return dayLabel(todayIn(data.settings.homeTimeZone, at));
}

/** Short with nothing missing: the app knows of it, so there is no money to look for. */
function Short({ say, dollars }: { say: PlacesSay; dollars: string }) {
  const money = (m: number) => formatMoney(m, say.currency);
  return (
    <section
      className="card stack airmail to-find"
      aria-label="More is set aside than you have"
      data-testid={`places-short-${say.currency}`}
    >
      <p className="find">
        <Money>{money(say.shortMinor)}</Money> short
      </p>
      {say.dollarsMinor !== null ? (
        <>
          <p>
            More is set aside than your {say.currency} places hold. Nothing is missing: the{" "}
            {formatMoney(say.dollarsMinor, dollars)} kept for it covers it once changed.
          </p>
          <a className="btn pri link wide" href="#ChangeDollars">
            Change dollars
          </a>
        </>
      ) : (
        <>
          <p>
            More is set aside than your places hold. Nothing is missing: more was spent or set aside than came
            in.
          </p>
          {say.partly && (
            <>
              <p data-testid="places-short-partly">
                The {formatMoney(say.partly.dollarsMinor, dollars)} kept for it covers{" "}
                {money(say.partly.coversMinor)} once changed. You are over by {money(say.partly.overMinor)}.
              </p>
              <a className="btn pri link wide" href="#ChangeDollars">
                Change dollars
              </a>
            </>
          )}
          <a className={`btn link wide${say.partly ? "" : " pri"}`} href="#Plan">
            See what is set aside
          </a>
        </>
      )}
    </section>
  );
}

/** The quiet line under the places when nothing is missing: they match, or hold more than the app counts. */
export function MatchLine({ data, say, says, total, totals }: MatchProps) {
  if (say.unset || say.gapMinor > 0) return null;
  const money = (m: number) => formatMoney(m, say.currency);
  const changed = says.some((s) => s.likelyChanged);
  const extra = sendableWithMinor(entriesOf(data), say.currency, notCountedMinor(totals, say.currency));
  return (
    <p className="small mute" data-testid={`places-difference-${say.currency}`}>
      {say.moreMinor === 0
        ? `Matches what the app counts (${money(total.appMinor)}).`
        : `${money(say.moreMinor)} more than the app counts: ${changed ? "from the changed dollars?" : "income not entered?"}`}
      {say.moreMinor > 0 && !changed && extra > 0 && (
        <a className="link tap block" href={`#UseFreeMoney/${say.currency}`}>
          Send it to a goal, bill, pot or savings ›
        </a>
      )}
    </p>
  );
}

interface MatchProps {
  data: Ready;
  say: PlacesSay;
  says: PlacesSay[];
  total: PlaceTotal;
  totals: PlaceTotal[];
}

/**
 * What the money is for (spec 6, 10, SAB-113, SAB-151): everything the app counts, part by part, so the parts
 * add up to the amount the places are held against. A gap comes off free money.
 */
export function ForWhat({
  say,
  total,
  two,
  spending,
}: {
  say: PlacesSay;
  total: PlaceTotal;
  two: boolean;
  /** The spending currency: what kept dollars are for. */
  spending: string;
}) {
  const money = (m: number) => formatMoney(m, say.currency);
  const s = total.setAside;
  const freeMinor = total.appMinor - s.billsMinor - s.potsMinor - s.cardsMinor - s.savingsMinor;
  const afterGap = (say.leftMinor ?? 0) + say.keptMinor;
  // Bills and pots always show; cards and savings once there is some (SAB-113).
  const parts: [string, number][] = [
    ["Bills set aside", s.billsMinor],
    ["Pots left", s.potsMinor],
    ...(s.cardsMinor ? [["Held for cards", s.cardsMinor] as [string, number]] : []),
    ...(s.savingsMinor ? [["Savings", s.savingsMinor] as [string, number]] : []),
  ];
  return (
    <section className="card for-what" data-testid={`places-cover-${say.currency}`}>
      <h3>What it is for{two && ` · ${say.currency}`}</h3>
      <div className="li wrap">
        <span className="grow">
          Free money
          {say.gapMinor > 0 && (
            <span className="tiny mute block" data-testid={`places-after-${say.currency}`}>
              {afterGap > 0 ? `${money(afterGap)} once the gap is taken off` : "All of it is in the gap"}
            </span>
          )}
          {say.keptMinor > 0 && (
            <span className="tiny mute block" data-testid={`places-kept-${say.currency}`}>
              {money(say.keptMinor)} of it is kept for {spending}
            </span>
          )}
        </span>
        <b className={freeMinor < 0 ? "bad" : undefined} data-testid={`places-free-${say.currency}`}>
          <Money>{money(freeMinor)}</Money>
        </b>
      </div>
      {parts.map(([label, m]) => (
        <div key={label} className="li wrap">
          <span className="grow">{label}</span>
          <b data-testid={`places-cover-${label}-${say.currency}`}>
            <Money>{money(m)}</Money>
          </b>
        </div>
      ))}
      <div className="li wrap">
        <span className="grow mute">The app counts</span>
        <b data-testid={`places-app-${say.currency}`}>
          <Money>{money(total.appMinor)}</Money>
        </b>
      </div>
      {say.leftMinor !== null && say.shortMinor === 0 && (
        <p className="small mute">
          Your places cover everything set aside{s.savingsMinor > 0 && " and your savings"}.
        </p>
      )}
    </section>
  );
}
