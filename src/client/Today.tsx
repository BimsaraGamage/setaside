import type { CSSProperties, ReactNode } from "react";
import {
  countedMinor,
  formatMoney,
  freeBeforeGoals,
  hasNoAmount,
  isSalaryLate,
  nextUp,
  noAmountCount,
  noAmountLine,
  otherCurrency,
  paymentsMade,
  potVerdict,
  setAsideMinor,
  stillToPayMinor,
  todayView,
  toFinishLabel,
} from "../money";
import { dayLabel, entriesOf, inDaysLabel, potEntry, type Ready, type Spend, useToday } from "./data";
import { canSend } from "./FreeMoney";
import { TodayGoalsOver } from "./Goals";
import { agoLabel } from "./offline-copy";
import { Envelope, Money, Postmark, paperOf } from "./Paper";
import { lookB, PaidSum, PaymentRows } from "./PaymentsMade";
import { TodayCoverLine, TodayPlacesLine } from "./Places";
import { commitmentNote, notInBillNote } from "./Plan";
import { PotEnvelope } from "./Pots";
import { TodayPutToward } from "./PutToward";
import { type ReminderActions, RemindersCard } from "./Reminders";
import { cardName, partOf, potName, SpendRow } from "./Spends";
import { type CycleActions, LateSalaryCard } from "./ThisCycle";
import { type DayChoiceActions, UnderspendCard } from "./Underspend";
import { VerdictChip } from "./Verdict";
import { type ZoneActions, ZoneSwitchCard } from "./ZoneSwitch";

/** "Speed Rs 2,300 a day · Tomorrow Rs 4,800" (spec 10); the speed is left out while it is too early to tell. */
function speedLine(view: ReturnType<typeof todayView>): string {
  const money = (m: number) => formatMoney(m, view.currency);
  const parts: string[] = [];
  if (view.speedPerDayMinor !== null) {
    parts.push(
      `Speed ${money(view.speedPerDayMinor)} a day${view.speedFromLastCycle ? " (last cycle)" : ""}`,
    );
  }
  if (view.tomorrowMinor !== null) parts.push(`Tomorrow ${money(view.tomorrowMinor)}`);
  return parts.join(" · ");
}

/**
 * One Next up envelope: its day on a postmark, the name, the weekday and "in N days", an optional note, the
 * amount. A commitment's opens its page, where Pay is (SAB-96). "coming" is next cycle's: only an outline,
 * nothing is in it yet. The salary's is a plain slip that opens nothing.
 */
function NextUpRow({
  name,
  day,
  inDays,
  amount,
  note,
  kind = "bill",
  href,
}: {
  name: string;
  day: string;
  inDays: number;
  amount?: string;
  note?: string;
  kind?: "bill" | "salary" | "coming";
  href?: string;
}) {
  const [weekday, date, month = ""] = dayLabel(day).split(" ");
  const look = { bill: `paper ${paperOf(name)}`, salary: "plain", coming: "paper off" }[kind];
  const inner = (
    <>
      <Postmark day={date} word={month} />
      <span className="grow">
        <b>{name}</b>
        <span className="tiny block">
          {weekday}, <span className={inDays < 0 ? "bad" : undefined}>{inDaysLabel(inDays)}</span>
        </span>
        {note && <span className="tiny mute block">{note}</span>}
      </span>
      {amount && (
        <b>
          <Money>{amount}</Money>
        </b>
      )}
    </>
  );
  return href ? (
    <a className={`env-row ${look}`} href={href}>
      {inner}
    </a>
  ) : (
    <div className={`env-row ${look}`}>{inner}</div>
  );
}

/**
 * "Free before goals" (SAB-137), above Free money and quieter than it: what would be free with nothing
 * put into goals, and that goals still need part of it. Hidden when no goal share is still to move.
 */
function BeforeGoalsLine({ data }: { data: Ready }) {
  const before = freeBeforeGoals(entriesOf(data));
  if (!before) return null;
  const need = before.stillToMove.map((s) => formatMoney(s.minor, s.currency)).join(" and ");
  return (
    <div className="li" data-testid="free-before-goals">
      <span className="grow mute">
        Free before goals
        <span className="tiny block">Not to spend: goals still need {need}</span>
      </span>
      <span className="mute" data-testid="free-before-goals-amount">
        <Money>{formatMoney(before.freeMinor, data.settings.spendingCurrency)}</Money>
      </span>
    </div>
  );
}

/** "2 spends to finish" (SAB-76): this cycle's spends to finish, each opening the spend sheet; hidden when none. */
function ToFinishCard({ data, onOpen }: { data: Ready; onOpen: (spend: Spend) => void }) {
  const list = data.spends.filter((s) => s.toFinish);
  if (list.length === 0) return null;
  return (
    <section className="card" aria-labelledby="to-finish-h" data-testid="to-finish">
      <h3 id="to-finish-h">{toFinishLabel(list.length)}</h3>
      {list.map((s) => (
        <button key={s.id} type="button" className="li tap" onClick={() => onOpen(s)}>
          <span className="grow">
            {dayLabel(s.spentOn)}
            <span className="tiny mute block">{s.note || "no note"}</span>
          </span>
          <b>{hasNoAmount(s) ? "No amount" : <Money>{formatMoney(s.amountMinor, s.currency)}</Money>}</b>
        </button>
      ))}
    </section>
  );
}

/**
 * Today (spec 10) in the Envelopes look: header, the cards that ask something, the plum envelope with the
 * daily allowance on its note and Add a spend, today's spends, free money and the speed line, whether the
 * places cover it, Next up as a pile of envelopes, the pots with their verdicts.
 */
export function Today({
  data,
  onAdd,
  onEdit,
  dayChoices,
  cycle: cycleActions,
  zone,
  reminders,
  staleSince = null,
  children,
}: {
  data: Ready;
  /** The saved copy is shown: when it was saved (spec 11). */
  staleSince?: number | null;
  /** Cards about unsent items (item 24): needs a look, spends moved. */
  children?: ReactNode;
  onAdd: (today: string) => void;
  onEdit: (spend: Spend, today: string) => void;
  dayChoices: DayChoiceActions;
  cycle: CycleActions;
  zone: ZoneActions;
  reminders: ReminderActions;
}) {
  const { settings, cycle } = data;
  const today = useToday(settings.homeTimeZone);
  const view = todayView(entriesOf(data), today);
  const up = nextUp(data.commitments, today, cycle.expectedSalaryOn, settings.spendingCurrency);
  // Two currencies (spec 8): the salary currency's set-asides count at the counting rate.
  const other = otherCurrency(entriesOf(data));
  const nextUpTotal =
    up.totalMinor +
    (other
      ? countedMinor(entriesOf(data), setAsideMinor(data.commitments, cycle.expectedSalaryOn, other))
      : 0);
  const money = (m: number) => formatMoney(m, view.currency);
  const pots = data.pots.filter((p) => !p.archived);
  const over = view.leftTodayMinor < 0;
  const allowance = money(view.allowanceMinor);
  const spentToday = data.spends.filter((s) => s.spentOn === today);
  // Paid from money already set aside (SAB-171): shown beside "Spent", never part of it.
  const paidToday = paymentsMade(data.commitments, today);
  // Spends to finish with no amount count as zero meanwhile (SAB-83): the numbers may be lower.
  const noAmount = noAmountCount(data.spends);

  return (
    <>
      <header className="top">
        <div>
          <h1>Setaside</h1>
          <p className="tiny mute">
            Cycle {dayLabel(cycle.startedOn, false)} → salary {dayLabel(cycle.expectedSalaryOn)}
          </p>
        </div>
        <a className="btn link" href="#SalaryDay">
          Salary arrived
        </a>
      </header>

      <ZoneSwitchCard home={settings.homeTimeZone} asked={settings.askedTimeZone} actions={zone} />

      {children}

      <RemindersCard data={data} today={today} actions={reminders} />

      {isSalaryLate(today, cycle.expectedSalaryOn) && (
        <LateSalaryCard data={data} today={today} actions={cycleActions} />
      )}

      {view.underspend && (
        <UnderspendCard
          question={view.underspend}
          currency={view.currency}
          today={today}
          actions={dayChoices}
        />
      )}

      <ToFinishCard data={data} onOpen={(s) => onEdit(s, today)} />

      <section aria-labelledby="today-h">
        <Envelope
          paper="plum"
          size="hero"
          note={
            <>
              <h3 id="today-h">You can spend today</h3>
              <div className="fit">
                {/* A long amount is written smaller, so it stays on one line. */}
                <p
                  className="big"
                  data-testid="allowance"
                  style={{ "--chars": allowance.length } as CSSProperties}
                >
                  <Money>{allowance}</Money>
                </p>
              </div>
              {staleSince !== null && (
                <p className="tiny mute" data-testid="last-updated">
                  Last updated {agoLabel(staleSince)}
                </p>
              )}
              <VerdictChip verdict={view.verdict} currency={view.currency} />
              {noAmount > 0 && (
                <p className="tiny bad" data-testid="no-amount">
                  {noAmountLine(noAmount)}
                </p>
              )}
            </>
          }
        >
          <div className="today-do">
            <p className="grow" data-testid="spent-today">
              <span className={`lg block${over ? " bad" : ""}`}>
                {over ? (
                  <>
                    Over by <Money>{money(-view.leftTodayMinor)}</Money>
                  </>
                ) : (
                  <>
                    <Money>{money(view.leftTodayMinor)}</Money> left today
                  </>
                )}
              </span>{" "}
              Spent <Money>{money(view.spentTodayMinor)}</Money>
            </p>
            <button type="button" className="btn pri" onClick={() => onAdd(today)}>
              + Add a spend
            </button>
          </div>
          {!lookB() && paidToday.length > 0 && (
            <p data-testid="paid-today">
              Bills paid today <PaidSum made={paidToday} first={view.currency} />
            </p>
          )}
        </Envelope>
      </section>

      {(spentToday.length > 0 || (!lookB() && paidToday.length > 0)) && (
        <section
          className="card"
          aria-label={!lookB() && paidToday.length ? "Today's spends and bills paid" : "Today's spends"}
        >
          {spentToday.map((s) => (
            <SpendRow
              key={s.id}
              spend={s}
              pot={potName(data, s)}
              card={cardName(data, s)}
              split={partOf(data, s.splitId)}
              onOpen={() => onEdit(s, today)}
            />
          ))}
          {!lookB() && <PaymentRows made={paidToday} />}
        </section>
      )}

      {lookB() && paidToday.length > 0 && (
        <section className="card" aria-labelledby="paid-today-h">
          <div className="row">
            <h3 id="paid-today-h" className="grow">
              Bills paid today
            </h3>
            <b data-testid="paid-today">
              <PaidSum made={paidToday} first={view.currency} />
            </b>
          </div>
          <PaymentRows made={paidToday} />
        </section>
      )}

      <section className="rows" aria-label="Free money">
        <BeforeGoalsLine data={data} />
        <div className="li">
          <span className="grow">Free money</span>
          <b className="lg" data-testid="free-money">
            <Money>{money(view.freeMinor)}</Money>
          </b>
        </div>
        <TodayGoalsOver data={data} />
        <TodayPutToward data={data} />
        <TodayPlacesLine data={data} />
        <div className="li">
          <span className="grow">Days to salary</span>
          <b data-testid="days-left">{view.daysLeft}</b>
        </div>
        {speedLine(view) && (
          <p className="tiny mute" data-testid="speed-line">
            {speedLine(view)}
          </p>
        )}
        {canSend(data) && (
          <a className="btn link add" href="#UseFreeMoney">
            Use free money
          </a>
        )}
      </section>

      <TodayCoverLine data={data} />

      <section aria-labelledby="next-h">
        <div className="row head">
          <h3 id="next-h" className="grow">
            Next up · already set aside
          </h3>
          <b data-testid="next-up-total">
            <Money>{money(nextUpTotal)}</Money>
          </b>
        </div>
        {up.items.length === 0 && (
          <p className="tiny mute">
            Nothing set aside yet. Add bills on <a href="#Plan">Plan</a>.
          </p>
        )}
        <div className="pile next-up">
          {up.items.map(({ commitment: c, inDays }) => (
            <NextUpRow
              key={c.id}
              name={c.name}
              day={c.dueOn}
              inDays={inDays}
              amount={formatMoney(stillToPayMinor(c), c.currency)}
              note={commitmentNote(data, c)}
              href={`#Commitment/${encodeURIComponent(c.id)}`}
            />
          ))}
          <NextUpRow
            name="Salary expected"
            day={cycle.expectedSalaryOn}
            inDays={up.salaryInDays}
            kind="salary"
          />
          {up.comingUp.map(({ commitment: c, inDays }) => (
            <NextUpRow
              key={c.id}
              name={c.name}
              day={c.dueOn}
              inDays={inDays}
              amount={formatMoney(c.plannedMinor, c.currency)}
              note={[
                "Coming up · next cycle",
                (c.keptMinor ?? 0) > 0 ? `${formatMoney(c.keptMinor ?? 0, c.currency)} kept` : "",
                notInBillNote(data, c),
              ]
                .filter(Boolean)
                .join(" · ")}
              kind="coming"
              href={`#Commitment/${encodeURIComponent(c.id)}`}
            />
          ))}
        </div>
      </section>

      {pots.length > 0 && (
        <section aria-labelledby="pots-today-h">
          <h3 id="pots-today-h" className="head">
            Pots
          </h3>
          <div className="pair">
            {pots.map((p) => (
              <PotEnvelope
                key={p.id}
                pot={p}
                spends={data.spends}
                verdict={potVerdict(potEntry(p), data.spends, {
                  startedOn: cycle.startedOn,
                  today,
                  daysLeft: view.daysLeft,
                  lastSpeed: data.lastCycle?.pots[p.id] ?? null,
                })}
              />
            ))}
          </div>
        </section>
      )}
    </>
  );
}
