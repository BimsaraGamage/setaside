import { combinedSavingsMinor, formatMoney, hasNoAmount, type PaymentMade, paymentsMade } from "../money";
import { MoneyCards } from "./Cards";
import { currencyContext } from "./CurrencyChoice";
import { type Commitment, dayLabel, type Pot, type Ready, type Spend, useToday } from "./data";
import { MoneyIncomeRow } from "./Incomes";
import { BackLink } from "./nav";
import { Money as Amount, Envelope, paperOf } from "./Paper";
import { lookB, PaidSum, PaymentRows } from "./PaymentsMade";
import { MoneyPeople } from "./People";
import { MoneyPlacesRow } from "./Places";
import { MoneyPlans } from "./Plans";
import { leftLine } from "./Pots";

/** The pot a spend came from, by name; none for free money. */
export function potName(data: Pick<Ready, "pots">, s: Spend): string | undefined {
  return s.potId ? data.pots.find((p) => p.id === s.potId)?.name : undefined;
}

/** The card a spend was paid with, by name; none for cash (item 18). */
export function cardName(data: Pick<Ready, "cards">, s: Spend): string | undefined {
  return s.cardId ? (data.cards.find((k) => k.id === s.cardId)?.name ?? "Card") : undefined;
}

/** "Part of Drinks night": the split bill a spend or person entry belongs to (SAB-100). */
export function partOf(data: Pick<Ready, "splits">, splitId: string | null | undefined): string | undefined {
  const what = splitId ? data.splits?.find((x) => x.id === splitId)?.what : undefined;
  return what ? `Part of ${what}` : undefined;
}

/** One spend row; tapping it opens the spend sheet to change or delete it. */
export function SpendRow({
  spend,
  pot,
  card,
  split,
  day,
  onOpen,
}: {
  spend: Spend;
  /** The day it was spent, for lists not grouped by day (a card's spends): shown before the time. */
  day?: string;
  pot?: string;
  card?: string;
  /** "Part of <split>" (SAB-100). */
  split?: string;
  onOpen: () => void;
}) {
  // When it was spent (SAB-109): small under the amount, like a card alert or statement line.
  const when = [day, spend.spentAt].filter(Boolean).join(" ");
  const tags = [
    spend.toFinish && "To finish",
    spend.unsent && "Not sent",
    split,
    pot && `${pot} pot`,
    card,
    spend.oneOff && "One-off",
  ].filter(Boolean);
  return (
    <button type="button" className="li tap" onClick={onOpen}>
      <span className="grow">
        {spend.note || "Spend"}
        {tags.length > 0 && <span className="tiny mute block">{tags.join(" · ")}</span>}
      </span>
      <span className="when">
        <b>
          {hasNoAmount(spend) ? (
            "No amount"
          ) : (
            <Amount>{formatMoney(spend.amountMinor, spend.currency)}</Amount>
          )}
        </b>
        {when && <span className="tiny mute block">{when}</span>}
      </span>
    </button>
  );
}

/** Money (spec 10): Spends, Savings, Where my money is (ticket SAB-50), Income (SAB-90), Change dollars (two currencies), Add income, cards (item 18), plans (item 19), People (item 20). */
export function Money({ data }: { data: Ready }) {
  const n = data.spends.length;
  const paid = paymentsMade(data.commitments).length;
  const cur = data.settings.spendingCurrency;
  return (
    <>
      <h1>Money</h1>
      <div className="money-tab stack">
        <div className="pile">
          <a className="env-row paper rose link" href="#Spends">
            <span className="grow">Spends</span>
            <span className="when">
              <b className="small">{n} this cycle</b>
              {paid > 0 && (
                <span className="tiny mute block">
                  {paid} {paid === 1 ? "bill payment" : "bill payments"}
                </span>
              )}
            </span>
          </a>
          <a className="env-row paper leaf link" href="#Savings">
            <span className="grow">Savings</span>
            <b className="lg" data-testid="money-savings">
              <Amount>
                {formatMoney(
                  combinedSavingsMinor(data.savings, {
                    ...currencyContext(data),
                    countingRate: data.settings.countingRate,
                  }),
                  cur,
                )}
              </Amount>
            </b>
          </a>
          <MoneyPlacesRow data={data} />
          <MoneyIncomeRow data={data} />
        </div>
        <div className="row wrap">
          {data.settings.salaryCurrency !== cur && (
            <a className="btn link wide grow" href="#ChangeDollars">
              Change {data.settings.salaryCurrency}
            </a>
          )}
          <a className="btn link wide grow" href="#AddIncome">
            Add income
          </a>
        </div>
        <MoneyCards data={data} />
        <MoneyPlans data={data} />
        <MoneyPeople data={data} />
      </div>
    </>
  );
}

/** "By day" / "By pot": the two ways to read this cycle's spends (W16). */
function SpendsViews({ byPot }: { byPot: boolean }) {
  return (
    <div className="chips" role="group" aria-label="Show spends">
      <a className="btn link" href="#Spends" aria-current={byPot ? undefined : "page"} aria-pressed={!byPot}>
        By day
      </a>
      <a
        className="btn link"
        href="#Spends/pots"
        aria-current={byPot ? "page" : undefined}
        aria-pressed={byPot}
      >
        By pot
      </a>
    </div>
  );
}

/** Newest first: by day, then by time (a spend with no time last in its day). */
function newestFirst(a: Spend, b: Spend): number {
  if (a.spentOn !== b.spentOn) return a.spentOn < b.spentOn ? 1 : -1;
  return (b.spentAt ?? "").localeCompare(a.spentAt ?? "");
}

/** A pot over its spends: an envelope that opens the pot, what is left on its note. One not in use is only its name. */
function PotLid({ pot, spends }: { pot: Pot; spends: Spend[] }) {
  if (pot.archived) {
    return (
      <Envelope paper={paperOf(pot.name)} up={0} note="Not in use">
        <h3>{pot.name}</h3>
      </Envelope>
    );
  }
  const line = leftLine(pot, spends);
  return (
    <Envelope
      paper={paperOf(pot.name)}
      up={line.over ? 0 : 1 - line.used}
      href={`#Pot/${pot.id}`}
      data-testid="pot"
      note={<b className={line.over ? "bad" : undefined}>{line.text}</b>}
    >
      <h3 data-testid="pot-name">{pot.name}</h3>
    </Envelope>
  );
}

/**
 * This cycle's spends pot by pot (W16): each pot with what is left and every spend from it, with its day
 * and time, newest first; then spends from free money. Pots not in use show only when they have spends.
 */
function SpendsByPot({
  data,
  today,
  onOpen,
}: {
  data: Ready;
  today: string;
  onOpen: (s: Spend, today: string) => void;
}) {
  const day = (s: Spend) => (s.spentOn === today ? "Today" : dayLabel(s.spentOn));
  const row = (s: Spend) => (
    <SpendRow
      key={s.id}
      spend={s}
      day={day(s)}
      card={cardName(data, s)}
      split={partOf(data, s.splitId)}
      onOpen={() => onOpen(s, today)}
    />
  );
  const free = data.spends
    .filter((s) => !s.potId || !data.pots.some((p) => p.id === s.potId))
    .sort(newestFirst);
  const pots = data.pots
    .map((p) => ({ pot: p, spends: data.spends.filter((s) => s.potId === p.id).sort(newestFirst) }))
    .filter(({ pot, spends }) => !pot.archived || spends.length > 0);
  return (
    <>
      {pots.length === 0 && <p className="mute">No pots yet. Make one on Plan.</p>}
      {pots.map(({ pot, spends }) => (
        <section key={pot.id} aria-label={`${pot.name} pot`} data-testid="pot-spends">
          <PotLid pot={pot} spends={data.spends} />
          <div className="tuck slip">
            {spends.length === 0 ? <p className="tiny mute">No spends yet.</p> : spends.map(row)}
          </div>
        </section>
      ))}
      {free.length > 0 && (
        <section className="card" aria-label="Free money spends">
          <h3>Free money</h3>
          {free.map(row)}
        </section>
      )}
    </>
  );
}

/** This cycle's spends, by day, newest first, or pot by pot (opened from Money or Plan; covers the tab bar). */
export function SpendsPage({
  data,
  onOpen,
  byPot = false,
}: {
  data: Ready;
  onOpen: (s: Spend, today: string) => void;
  byPot?: boolean;
}) {
  const today = useToday(data.settings.homeTimeZone);
  // Each day's spends, and the payments made that day, which are no part of its total (SAB-171).
  const days = new Map<string, { spends: Spend[]; paid: PaymentMade<Commitment>[] }>();
  const on = (day: string) => {
    const d = days.get(day) ?? { spends: [], paid: [] };
    days.set(day, d);
    return d;
  };
  for (const s of data.spends) on(s.spentOn).spends.push(s);
  for (const m of paymentsMade(data.commitments)) on(m.payment.paidOn).paid.push(m);
  const sorted = [...days.entries()].sort(([a], [b]) => (a < b ? 1 : -1));
  const cur = data.settings.spendingCurrency;
  return (
    <>
      <div className="row">
        <BackLink parent="Money" />
      </div>
      <h1>Spends</h1>
      <p className="small mute">
        This cycle, from {dayLabel(data.cycle.startedOn)}. Tap one to change or delete it.
      </p>
      <SpendsViews byPot={byPot} />
      {byPot && <SpendsByPot data={data} today={today} onOpen={onOpen} />}
      {!byPot && sorted.length === 0 && <p className="mute">No spends yet.</p>}
      {!byPot &&
        sorted.map(([day, { spends, paid }]) => (
          <section key={day} className="card" aria-label={dayLabel(day)}>
            <div className="row day-head">
              <h3 className="grow">{day === today ? "Today" : dayLabel(day)}</h3>
              <span className="small mute when">
                {!lookB() && paid.length > 0 && "Spent "}
                <Amount>
                  {formatMoney(
                    spends.reduce((n, s) => n + (s.currency === cur ? s.amountMinor : 0), 0),
                    cur,
                  )}
                </Amount>
                {!lookB() && paid.length > 0 && (
                  <span className="block">
                    Bills paid <PaidSum made={paid} first={cur} />
                  </span>
                )}
              </span>
            </div>
            {spends.map((s) => (
              <SpendRow
                key={s.id}
                spend={s}
                pot={potName(data, s)}
                card={cardName(data, s)}
                split={partOf(data, s.splitId)}
                onOpen={() => onOpen(s, today)}
              />
            ))}
            {lookB() && paid.length > 0 && (
              <div className="row paid-head">
                <h3 className="grow">Bills paid</h3>
                <span className="small mute">
                  <PaidSum made={paid} first={cur} />
                </span>
              </div>
            )}
            <PaymentRows made={paid} />
          </section>
        ))}
    </>
  );
}
