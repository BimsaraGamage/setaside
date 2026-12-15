import { combinedSavingsMinor, formatMoney, hasNoAmount } from "../money";
import { MoneyCards } from "./Cards";
import { currencyContext } from "./CurrencyChoice";
import { dayLabel, type Ready, type Spend, useToday } from "./data";
import { MoneyIncomeRow } from "./Incomes";
import { BackLink } from "./nav";
import { MoneyPeople } from "./People";
import { MoneyPlacesRow } from "./Places";
import { MoneyPlans } from "./Plans";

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
        <b>{hasNoAmount(spend) ? "No amount" : formatMoney(spend.amountMinor, spend.currency)}</b>
        {when && <span className="tiny mute block">{when}</span>}
      </span>
    </button>
  );
}

/** Money (spec 10): Spends, Savings, Where my money is (ticket SAB-50), Change dollars (two currencies), Income (SAB-90), Add income, cards (item 18), plans (item 19), People (item 20). */
export function Money({ data }: { data: Ready }) {
  const n = data.spends.length;
  const cur = data.settings.spendingCurrency;
  return (
    <>
      <h1>Money</h1>
      <section className="card">
        <a className="li tap link" href="#Spends">
          <span className="grow">Spends</span>
          <span className="small mute">{n} this cycle ›</span>
        </a>
        <a className="li tap link" href="#Savings">
          <span className="grow">Savings</span>
          <span className="small mute" data-testid="money-savings">
            {formatMoney(
              combinedSavingsMinor(data.savings, {
                ...currencyContext(data),
                countingRate: data.settings.countingRate,
              }),
              cur,
            )}{" "}
            ›
          </span>
        </a>
        <MoneyPlacesRow data={data} />
        {data.settings.salaryCurrency !== cur && (
          <a className="li tap link" href="#ChangeDollars">
            <span className="grow">Change {data.settings.salaryCurrency}</span>
            <span className="small mute">
              {data.conversions.length ? `${data.conversions.length} this cycle ` : ""}›
            </span>
          </a>
        )}
        <MoneyIncomeRow data={data} />
        <a className="li tap link" href="#AddIncome">
          <span className="grow">Add income</span>
          <span className="small mute">›</span>
        </a>
      </section>
      <MoneyCards data={data} />
      <MoneyPlans data={data} />
      <MoneyPeople data={data} />
    </>
  );
}

/** This cycle's spends, by day, newest first (opened from Money; covers the tab bar). */
export function SpendsPage({ data, onOpen }: { data: Ready; onOpen: (s: Spend, today: string) => void }) {
  const today = useToday(data.settings.homeTimeZone);
  const days = new Map<string, Spend[]>();
  for (const s of data.spends) days.set(s.spentOn, [...(days.get(s.spentOn) ?? []), s]);
  const sorted = [...days.entries()].sort(([a], [b]) => (a < b ? 1 : -1));
  return (
    <>
      <div className="row">
        <BackLink parent="Money" />
      </div>
      <h1>Spends</h1>
      <p className="small mute">
        This cycle, from {dayLabel(data.cycle.startedOn)}. Tap one to change or delete it.
      </p>
      {sorted.length === 0 && <p className="mute">No spends yet.</p>}
      {sorted.map(([day, list]) => (
        <section key={day} className="card" aria-label={dayLabel(day)}>
          <div className="row">
            <h3 className="grow">{day === today ? "Today" : dayLabel(day)}</h3>
            <span className="tiny mute">
              {formatMoney(
                list.reduce(
                  (n, s) => n + (s.currency === data.settings.spendingCurrency ? s.amountMinor : 0),
                  0,
                ),
                data.settings.spendingCurrency,
              )}
            </span>
          </div>
          {list.map((s) => (
            <SpendRow
              key={s.id}
              spend={s}
              pot={potName(data, s)}
              card={cardName(data, s)}
              split={partOf(data, s.splitId)}
              onOpen={() => onOpen(s, today)}
            />
          ))}
        </section>
      ))}
    </>
  );
}
