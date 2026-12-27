import { Fragment, useState } from "react";
import {
  byPerson,
  checkGotBackChange,
  checkPayback,
  checkPersonChange,
  checkPersonDebt,
  debtProgress,
  formatMoney,
  type OwedTotal,
  owedTotals,
  PERSON_NAME_MAX,
  type PersonGroup,
  parseAmount,
  paybackFillMinor,
  type SamePersonAsk,
  samePersonAsks,
  stillToPayMinor,
  todayView,
} from "../money";
import { api } from "./api";
import { CurrencyChoice, currenciesOf, currencyContext } from "./CurrencyChoice";
import {
  type Commitment,
  dayLabel,
  entriesOf,
  type Person,
  type Ready,
  type SplitRow,
  useToday,
} from "./data";
import { type KeepAsk, keepGoals, raise, unlessKept } from "./GoalsKept";
import { newId, savedOnce } from "./id";
import { BackLink, moveOn } from "./nav";
import { Money, paperOf, Sum } from "./Paper";
import { PlaceChoice, usePlaceChoice } from "./PlaceChoice";
import { notSame, openedEntry, rememberNotSame, rememberOpened } from "./people-kept";
import { removeIncome } from "./Savings";
import { toText } from "./SpendSheet";
import { partOf } from "./Spends";
import type { Toaster } from "./toast";

const ok = async (res: Promise<Response | { ok: boolean }>) => (await res.catch(() => null))?.ok ?? false;

/** Money got back kept for a coming-up payback (SAB-100). */
export interface Keep {
  commitmentId: string;
  minor: number;
}

/** What I lent money and I borrowed send (spec 9). */
export interface PersonDraft {
  direction: "lent" | "borrowed";
  personName: string;
  currency: string;
  amountMinor: number;
  /** Borrowed: the part sent to savings. */
  toSavingsMinor: number;
  /** Borrowed: the payback, when a date is given. */
  payback: { plannedMinor: number; dueOn: string } | null;
  /** Lent: the place the money came out of. Borrowed: the place it landed in (spec 6). */
  placeId?: string | null;
  /** Lent: when they should pay it back (SAB-91); none for no date. */
  backBy?: string | null;
}

const add = (id: string, d: PersonDraft, incomeId = newId()) =>
  savedOnce(
    api.api.people.$post({
      json: {
        id,
        ...d,
        incomeId: d.direction === "borrowed" ? incomeId : undefined,
        payback: d.payback ? { id: newId(), ...d.payback } : null,
      },
    }),
  );
/** Borrowed money's sent-to-savings part goes with it, so it may ask first (SAB-135). */
const remove = async (id: string, ask: KeepAsk) =>
  (await keepGoals(ask, (lower) => api.api.people[":id"].$delete({ param: { id }, json: { lower } }))).ok;
const addBack = (
  personId: string,
  id: string,
  amountMinor: number,
  toSavingsMinor: number,
  placeId: string | null,
  keep: Keep | null,
) =>
  savedOnce(
    api.api.people[":id"].back.$post({
      param: { id: personId },
      json: { id, amountMinor, toSavingsMinor, placeId, keep },
    }),
  );
const addPayback = (personId: string, id: string, plannedMinor: number, dueOn: string) =>
  ok(api.api.people[":id"].payback.$post({ param: { id: personId }, json: { id, plannedMinor, dueOn } }));
const removeCommitment = (id: string) => ok(api.api.commitments[":id"].$delete({ param: { id }, json: {} }));
/** What a fix to an entry sends (SAB-122): direction and currency stay. */
export interface PersonChange {
  personName: string;
  amountMinor: number;
  madeOn: string;
  placeId: string | null;
  backBy: string | null;
}
const change = (id: string, json: PersonChange) => ok(api.api.people[":id"].$put({ param: { id }, json }));
/** What a fix to one Got it back sends (SAB-122): its day and kept part stay. */
export interface BackChange {
  amountMinor: number;
  toSavingsMinor: number;
  placeId: string | null;
}
const changeBack = (id: string, incomeId: string, json: BackChange, ask: KeepAsk) =>
  keepGoals(ask, (lower) =>
    api.api.people[":id"].back[":incomeId"].$patch({ param: { id, incomeId }, json: { ...json, lower } }),
  );
/** An entry as it is now, as a fix sends it (its Undo). */
const asChange = (p: Person): PersonChange => ({
  personName: p.personName,
  amountMinor: p.amountMinor,
  madeOn: p.madeOn,
  placeId: p.placeId ?? null,
  backBy: p.backBy,
});
/** New names for entries, nothing else (SAB-149). */
const rename = (entries: Pick<Person, "id" | "personName">[]) =>
  ok(
    api.api.people.names.$put({
      json: { names: entries.map(({ id, personName }) => ({ id, personName })) },
    }),
  );
const settle = (id: string, settled: boolean) =>
  ok(api.api.people[":id"].$patch({ param: { id }, json: { settled } }));

/** Lend, borrow, Got it back, add a payback, Settled and delete; each success shows a toast with Undo. */
export function peopleActions({ done }: Toaster) {
  return {
    /** `id` and `incomeId` made earlier (a Tell it card, SAB-189): saved twice, it is there once. */
    add: (d: PersonDraft, id = newId(), incomeId = newId()) => {
      return add(id, d, incomeId).then((ok) =>
        done(ok, {
          text:
            d.direction === "lent"
              ? `Lent ${formatMoney(d.amountMinor, d.currency)} to ${d.personName}`
              : `Borrowed ${formatMoney(d.amountMinor, d.currency)} from ${d.personName}`,
          undo: () => remove(id, { title: "Undo this entry?", yes: "Undo" }),
        }),
      );
    },
    /** Fixes name, amount, day, place or back-by in place (SAB-122); Undo puts the old values back. */
    change: (p: Person, next: PersonChange) =>
      change(p.id, next).then((ok) =>
        done(ok, { text: `${next.personName} changed`, undo: () => change(p.id, asChange(p)) }),
      ),
    /** Fixes one Got it back in place (SAB-122): its day stays; Undo puts the old values back. */
    changeBack: (p: Person, old: BackChange & { id: string }, next: BackChange) =>
      changeBack(p.id, old.id, next, { title: "Save this change?", yes: "Save" }).then(({ ok, lowered }) =>
        done(ok, {
          text: `Got back from ${p.personName} changed`,
          undo: async () => {
            const { amountMinor, toSavingsMinor, placeId } = old;
            const back = { amountMinor, toSavingsMinor, placeId };
            const undone = await changeBack(p.id, old.id, back, { title: "Undo this change?", yes: "Undo" });
            return undone.ok && raise(lowered);
          },
        }),
      ),
    /** Only in the cycle it was made, while nothing is back. */
    remove: (p: Person) =>
      remove(p.id, { title: `Delete ${p.personName}?`, yes: "Delete" }).then((ok) =>
        done(ok, { text: `${p.personName} deleted` }),
      ),
    gotBack: (
      p: Person,
      amountMinor: number,
      toSavingsMinor: number,
      placeId: string | null = null,
      keep: (Keep & { name: string }) | null = null,
      id = newId(),
    ) => {
      const kept = keep ? { commitmentId: keep.commitmentId, minor: keep.minor } : null;
      return addBack(p.id, id, amountMinor, toSavingsMinor, placeId, kept).then((ok) =>
        done(ok, {
          text:
            `Got ${formatMoney(amountMinor, p.currency)} back from ${p.personName}` +
            (keep ? ` · ${formatMoney(keep.minor, p.currency)} kept for ${keep.name}` : ""),
          undo: async () => (await removeIncome(id, { title: "Undo this Got it back?", yes: "Undo" })).ok,
        }),
      );
    },
    /** After the expected salary day it is only coming up, not set aside yet (SAB-100 snag). */
    payback: (p: Person, plannedMinor: number, dueOn: string, expectedSalaryOn: string) => {
      const id = newId();
      return addPayback(p.id, id, plannedMinor, dueOn).then((ok) =>
        done(ok, {
          text:
            dueOn > expectedSalaryOn
              ? `Payback to ${p.personName} added · coming up next cycle`
              : `Payback to ${p.personName} set aside`,
          undo: () => removeCommitment(id),
        }),
      );
    },
    /** Two names that are one person (SAB-149): `other`'s entries take the name of `keep`. */
    join: ({ keep, other }: SamePersonAsk<Person>) => {
      const old = [...other.open, ...other.finished];
      return rename(old.map(({ id }) => ({ id, personName: keep.name }))).then((ok) =>
        done(ok, { text: `${other.name} is now ${keep.name}`, undo: () => rename(old) }),
      );
    },
    settle: (p: Person) =>
      settle(p.id, true).then((ok) =>
        done(ok, { text: `${p.personName} settled`, undo: () => settle(p.id, false) }),
      ),
  };
}

export type PeopleActions = ReturnType<typeof peopleActions>;

/** "Lent · 5 Nov" or "Borrowed · 5 Nov". */
const whatLabel = (p: Person) => `${p.direction === "lent" ? "Lent" : "Borrowed"} · ${dayLabel(p.madeOn)}`;

/** A borrowed entry's open paybacks in this cycle. */
const openPaybacks = (data: Pick<Ready, "commitments">, p: Person) =>
  data.commitments.filter((c) => c.personDebtId === p.id && c.state === "open");

/** A payback's note on Plan and Next up (spec 10): "Borrowed from Nimal", with "Part of <split>" (SAB-100). */
export function paybackNote(
  data: Pick<Ready, "people" | "splits">,
  c: Pick<Commitment, "personDebtId">,
): string | undefined {
  const p = c.personDebtId ? data.people.find((x) => x.id === c.personDebtId) : undefined;
  return p
    ? [partOf(data, p.splitId), `Borrowed from ${p.personName}`].filter(Boolean).join(" · ")
    : undefined;
}

/** Money's People row (spec 10): how many owe or are owed. */
export function MoneyPeople({ data }: { data: Ready }) {
  const open = data.people.filter((p) => !debtProgress(p).closed);
  return (
    <div className="pile">
      <a className="env-row paper clay link" href="#People">
        <span className="grow">People</span>
        <b className="small" data-testid="money-people">
          {open.length ? `${open.length} open` : ""}
        </b>
      </a>
    </div>
  );
}

export function AmountField({
  label,
  text,
  currency,
  hint,
  onChange,
}: {
  label: string;
  text: string;
  currency: string;
  hint?: string;
  onChange: (t: string) => void;
}) {
  return (
    <label className="field">
      {label} ({currency})
      <input
        value={text}
        inputMode="decimal"
        placeholder="0"
        onChange={(e) => {
          const t = e.target.value;
          if (t === "" || parseAmount(t.replace(/\.$/, ""), currency) !== null) onChange(t);
        }}
      />
      {hint && <span className="tiny mute">{hint}</span>}
    </label>
  );
}

const back = (to: string) => (
  <div className="row">
    <BackLink parent={to} />
  </div>
);

const owes = (d: Pick<OwedTotal, "direction">) => (d.direction === "lent" ? "Owes you" : "You owe");
const peopleCount = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

/** A person's stamp: the first letter of their name. */
function Stamp({ name }: { name: string }) {
  return (
    <span className="stamp" aria-hidden="true">
      {[...name.trim()][0]?.toUpperCase() ?? "?"}
    </span>
  );
}

/** One entry on a person's slip. */
function EntryRow({ data, p, bothWays }: { data: Ready; p: Person; bothWays?: boolean }) {
  const g = debtProgress(p);
  const due = openPaybacks(data, p)[0]?.dueOn;
  const more = [
    partOf(data, p.splitId),
    due && !g.closed ? `pay back ${dayLabel(due)}` : "",
    p.backBy && !g.closed ? `back by ${dayLabel(p.backBy)}` : "",
  ].filter(Boolean);
  return (
    <a
      className="li tap link"
      href={`#Person/${p.id}`}
      data-testid="person-entry"
      onClick={() => rememberOpened(p.id)}
    >
      <span className="grow">
        {whatLabel(p)}
        {more.length > 0 && <span className="tiny mute block">{more.join(" · ")}</span>}
      </span>
      {g.closed ? (
        <span className="small mute">
          {p.settledOn ? "Settled" : "Paid back"} · {formatMoney(p.amountMinor, p.currency)} ›
        </span>
      ) : (
        <span className="small">
          {bothWays && <span className="tiny mute">{owes(p).toLowerCase()} </span>}
          <b>{formatMoney(g.owedMinor, p.currency)}</b> ›
        </span>
      )}
    </a>
  );
}

/** Money both ways in one currency: what is left if both were paid. Only words, nothing is taken off. */
function bothWaysWords(totals: OwedTotal[]): string[] {
  return totals.flatMap((t) => {
    const mine = totals.find((x) => x.direction === "borrowed" && x.currency === t.currency);
    if (t.direction !== "lent" || !mine) return [];
    const net = t.owedMinor - mine.owedMinor;
    if (net === 0) return ["Both ways it is the same amount."];
    return [
      `Both ways together: ${net > 0 ? "owes you" : "you owe"} ${formatMoney(Math.abs(net), t.currency)}.`,
    ];
  });
}

/** One person (SAB-149): an envelope with their total; a tap opens the slip with their entries. */
function PersonEnvelope({
  data,
  person: g,
  opened,
  onOpen,
}: {
  data: Ready;
  person: PersonGroup<Person>;
  /** The entry whose person is open. */
  opened: string | null;
  onOpen: (id: string | null) => void;
}) {
  const all = [...g.open, ...g.finished];
  const isOpen = all.some((p) => p.id === opened);
  const settled = g.open.length === 0;
  // Coming back from a finished entry finds it still unfolded.
  const [unfolded] = useState(g.finished.some((p) => p.id === opened));
  const lent = g.open.filter((p) => p.direction === "lent");
  const borrowed = g.open.filter((p) => p.direction === "borrowed");
  // With more than one, each entry has its own button on its page.
  const gotBack = lent.length === 1 ? lent[0] : undefined;
  const payBack = borrowed.length === 1 ? borrowed[0] : undefined;
  const payback = payBack && openPaybacks(data, payBack)[0];
  const keep = (id: string | undefined) => () => rememberOpened(id ?? null);
  return (
    <>
      <button
        type="button"
        className={`env-row paper ${paperOf(g.name)}${settled ? " off" : ""}`}
        aria-expanded={isOpen}
        onClick={() => onOpen(isOpen ? null : (all[0]?.id ?? null))}
      >
        <Stamp name={g.name} />
        <span className="grow">
          {g.name}
          <span className="tiny block">
            {all.length === 1 ? "1 entry" : `${all.length} entries`}
            {!settled && g.finished.length > 0 ? `, ${g.open.length} open` : ""}
          </span>
        </span>
        <span className="person-owed" data-testid={`person-owed-${g.name}`}>
          {settled
            ? "Settled"
            : g.totals.map((t, i) => (
                <span key={`${t.direction} ${t.currency}`} className="block">
                  <span className="tiny">{owes(t)}</span>{" "}
                  <b className={i === 0 ? "lg" : ""}>
                    <Money>{formatMoney(t.owedMinor, t.currency)}</Money>
                  </b>
                </span>
              ))}
        </span>
      </button>
      {isOpen && (
        <section className="card in" aria-label={g.name}>
          {g.open.map((p) => (
            <EntryRow key={p.id} data={data} p={p} bothWays={lent.length > 0 && borrowed.length > 0} />
          ))}
          {bothWaysWords(g.totals).map((w) => (
            <p key={w} className="small mute">
              {w}
            </p>
          ))}
          {settled
            ? g.finished.map((p) => <EntryRow key={p.id} data={data} p={p} />)
            : g.finished.length > 0 && (
                <details className="li group" open={unfolded}>
                  <summary className="small">Finished · {g.finished.length}</summary>
                  {g.finished.map((p) => (
                    <EntryRow key={p.id} data={data} p={p} />
                  ))}
                </details>
              )}
          {(gotBack || payBack) && (
            <div className="row">
              {gotBack && (
                <a
                  className="btn pri link grow"
                  href={`#AddIncome/paid_back/${gotBack.id}`}
                  onClick={keep(gotBack.id)}
                >
                  Got it back
                </a>
              )}
              {payBack && (
                <a
                  className={`btn link grow${gotBack ? "" : " pri"}`}
                  href={payback ? `#Commitment/${payback.id}` : `#Person/${payBack.id}`}
                  onClick={keep(payBack.id)}
                >
                  Pay back
                </a>
              )}
            </div>
          )}
        </section>
      )}
    </>
  );
}

/** What is owed one way, all people: each currency on its own line. */
function OwedCard({
  title,
  open,
  direction,
}: {
  title: string;
  open: Person[];
  direction: Person["direction"];
}) {
  const own = open.filter((p) => p.direction === direction);
  const totals = owedTotals(own);
  const n = new Set(own.map((p) => p.personName)).size;
  return (
    <section className="card owed" aria-label={title}>
      <span className="small mute block">{title}</span>
      {totals.map((t) => (
        <Sum key={t.currency}>{formatMoney(t.owedMinor, t.currency)}</Sum>
      ))}
      {n === 0 && <b className="lg block">Nothing</b>}
      {n > 0 && (
        <span className="small mute block">
          {direction === "lent" ? "by" : "to"} {peopleCount(n)}
        </span>
      )}
    </section>
  );
}

/**
 * People (spec 9, 10): one envelope per person with their total (SAB-149), each way and each currency apart;
 * the ones with nothing open are folded at the end. Asks once about two names that look like one person.
 */
export function PeoplePage({ data, actions }: { data: Ready; actions: PeopleActions }) {
  const groups = byPerson(data.people);
  const active = groups.filter((g) => g.open.length > 0);
  const settled = groups.filter((g) => g.open.length === 0);
  const open = active.flatMap((g) => g.open);
  const [opened, setOpened] = useState(openedEntry);
  const [no, setNo] = useState(notSame);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [unfolded] = useState(settled.some((g) => g.finished.some((p) => p.id === opened)));
  const asks = samePersonAsks(groups, no);
  // Split bills with someone still owing or owed (SAB-100), newest first.
  const bills = [...(data.splits ?? [])].reverse().filter((b) => open.some((p) => p.splitId === b.id));

  const onOpen = (id: string | null) => {
    rememberOpened(id);
    setOpened(id);
  };
  async function join(ask: SamePersonAsk<Person>) {
    setBusy(true);
    setFailed(false);
    setFailed(!(await actions.join(ask)));
    setBusy(false);
  }
  function apart({ keep, other }: SamePersonAsk<Person>) {
    const first = (g: PersonGroup<Person>) => (g.open[0] ?? g.finished[0])?.id ?? "";
    rememberNotSame([first(keep), first(other)]);
    setNo([...no, [first(keep), first(other)]]);
  }

  const row = (g: PersonGroup<Person>) => {
    // Under the one that stays, or under the other when that one is folded away.
    const ask = asks.find((x) => (x.keep.open.length > 0 ? x.keep : x.other) === g);
    return (
      <div key={g.name} className="person">
        <PersonEnvelope data={data} person={g} opened={opened} onOpen={onOpen} />
        {ask && (
          <div className="card in ask" data-testid="same-person">
            <span className="small grow">
              Is “{(ask.keep === g ? ask.other : ask.keep).name}” the same person?
            </span>
            <span className="row">
              <button type="button" className="btn" disabled={busy} onClick={() => join(ask)}>
                Yes
              </button>
              <button type="button" className="btn" disabled={busy} onClick={() => apart(ask)}>
                No
              </button>
            </span>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="money-tab stack">
      {back("Money")}
      <h1>People</h1>
      {open.length > 0 ? (
        <div className="usual-pots">
          <OwedCard title="Owed to you" open={open} direction="lent" />
          <OwedCard title="You owe" open={open} direction="borrowed" />
        </div>
      ) : (
        <p className="env-none">Nobody owes you and you owe nobody.</p>
      )}
      <div className="row people-do">
        <a className="btn link grow" href="#Lend">
          I lent money
        </a>
        <a className="btn link grow" href="#AddIncome/borrowed">
          I borrowed
        </a>
        <a className="btn link grow" href="#Split">
          Split a bill
        </a>
      </div>
      {failed && <p className="error">Not saved. Check the connection and try again.</p>}
      {active.length > 0 && (
        <section className="people" aria-label="Open">
          {active.map(row)}
        </section>
      )}
      {bills.length > 0 && (
        <section className="card" aria-labelledby="people-splits-h">
          <h3 id="people-splits-h">Split bills</h3>
          {bills.map((b) => (
            <a key={b.id} className="li tap link" href={`#SplitBill/${b.id}`}>
              <span className="grow">
                {b.what}
                <span className="tiny mute block">{dayLabel(b.madeOn)}</span>
              </span>
              <span className="small mute">
                {b.totalMinor === null ? "" : formatMoney(b.totalMinor, b.currency)} ›
              </span>
            </a>
          ))}
        </section>
      )}
      {settled.length > 0 && (
        <details className="li group settled" open={unfolded}>
          <summary>All settled · {peopleCount(settled.length)}</summary>
          <section className="people" aria-label="Settled">
            {settled.map(row)}
          </section>
        </details>
      )}
    </div>
  );
}

/** I lent money (spec 9): name, currency, amount and the place it came out of; it comes out of free money now. */
export function LendPage({ data, actions }: { data: Ready; actions: PeopleActions }) {
  const spendCur = data.settings.spendingCurrency;
  const today = useToday(data.settings.homeTimeZone);
  const [name, setName] = useState("");
  const [cur, setCur] = useState(spendCur);
  const [text, setText] = useState("");
  /** When they should pay it back (SAB-91); "" for no date. */
  const [backBy, setBackBy] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const amountMinor = parseAmount(text, cur) ?? 0;
  const place = usePlaceChoice(data.places, cur, "out");
  const draft: PersonDraft = {
    direction: "lent",
    personName: name.trim(),
    currency: cur,
    amountMinor,
    toSavingsMinor: 0,
    payback: null,
    placeId: place.placeId,
    backBy: backBy || null,
  };
  const problems = checkPersonDebt(draft, { ...currencyContext(data), cycleStartedOn: data.cycle.startedOn });
  const entries = entriesOf(data);
  const after = todayView(
    amountMinor > 0 ? { ...entries, lent: [...entries.lent, { currency: cur, amountMinor }] } : entries,
    today,
  );

  async function save() {
    setBusy(true);
    setFailed(false);
    place.remember();
    const done = await actions.add(draft);
    setBusy(false);
    if (done) moveOn("People");
    else setFailed(true);
  }

  return (
    <>
      {back("People")}
      <div className="usual-open">
        <div className="env-row paper clay">
          <Stamp name={name.trim() || "+"} />
          <h1 className="grow">I lent money</h1>
        </div>
        <section className="card stack">
          <label className="field">
            To whom
            <input
              value={name}
              maxLength={PERSON_NAME_MAX}
              placeholder="Name"
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <CurrencyChoice
            currencies={currenciesOf(data.settings)}
            value={cur}
            onChange={(c) => {
              setCur(c);
              setText("");
            }}
          />
          <AmountField label="Amount" text={text} currency={cur} onChange={setText} />
          <PlaceChoice label="Paid from" choice={place} />
          <label className="field">
            Back by (optional)
            <input
              type="date"
              value={backBy}
              min={data.cycle.startedOn}
              onChange={(e) => setBackBy(e.target.value)}
            />
            <span className="tiny mute">A reminder shows on Today if it is not back by then.</span>
          </label>
          <p className="small" data-testid="lend-after">
            It comes out of free money now. You can spend today after this:{" "}
            <b>{formatMoney(after.allowanceMinor, spendCur)}</b>
          </p>
        </section>
      </div>
      {failed && <p className="error">Not saved. Check the connection and try again.</p>}
      <button type="button" className="btn pri" disabled={busy || problems.length > 0} onClick={save}>
        Lend
      </button>
    </>
  );
}

/**
 * One person entry (spec 9): what is owed; lent: Got it back (opens Add income)
 * and what came back; borrowed: this cycle's paybacks and Add a payback;
 * Settled; Delete while nothing is back, in the cycle it was made.
 */
export function PersonPage({
  data,
  person: p,
  actions,
  deleteIncome,
}: {
  data: Ready;
  person: Person;
  actions: PeopleActions;
  /** Deletes a Got it back with Undo (the Income list's delete, SAB-90). */
  deleteIncome: (i: Ready["incomes"][number]) => Promise<boolean>;
}) {
  const g = debtProgress(p);
  const money = (m: number) => formatMoney(m, p.currency);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const paybacks = data.commitments.filter((c) => c.personDebtId === p.id);
  const removable = p.cycleId === data.cycle.id && p.backMinor === 0 && p.gotBack.length === 0;
  /** Fixed in place in the cycle it was made; a split's entries go with the split (SAB-122). */
  const editable = p.cycleId === data.cycle.id && !p.splitId;
  const [editing, setEditing] = useState(false);
  const [openBack, setOpenBack] = useState<string | null>(null);
  const [editBack, setEditBack] = useState<string | null>(null);

  async function run(f: () => Promise<boolean>, to?: string) {
    setBusy(true);
    setFailed(false);
    const done = await unlessKept(f);
    setBusy(false);
    if (done === "kept") return;
    if (!done) setFailed(true);
    else if (to) moveOn(to);
  }

  return (
    <>
      {back("People")}
      <div className="usual-open money-tab">
        <div className={`env-row paper ${paperOf(p.personName)}${g.closed ? " off" : ""}`}>
          <Stamp name={p.personName} />
          <h1 className="grow">{p.personName}</h1>
          <span className="person-owed" data-testid="person-owed">
            {g.closed ? (
              p.settledOn ? (
                `Settled ${dayLabel(p.settledOn)}`
              ) : (
                "Paid back in full"
              )
            ) : (
              <>
                <span className="tiny">{owes(p)}</span>{" "}
                <b className="lg">
                  <Money>{money(g.owedMinor)}</Money>
                </b>
              </>
            )}
          </span>
        </div>
        <section className="card stack">
          <p className="small mute">
            {whatLabel(p)}: {money(p.amountMinor)} · {p.direction === "lent" ? "got back" : "paid back"}{" "}
            {money(p.backMinor)}
          </p>
          {p.splitId && partOf(data, p.splitId) && (
            <a className="small link" href={`#SplitBill/${p.splitId}`} data-testid="person-split">
              {partOf(data, p.splitId)} ›
            </a>
          )}
          {p.direction === "lent" && !g.closed && (
            <a className="btn pri link" href={`#AddIncome/paid_back/${p.id}`}>
              Got it back
            </a>
          )}
          {editable && !editing && (
            <button type="button" className="btn" onClick={() => setEditing(true)}>
              Edit
            </button>
          )}
        </section>
      </div>

      {editing && <EditPerson data={data} person={p} actions={actions} onClose={() => setEditing(false)} />}

      {p.gotBack.length > 0 && (
        <section className="card" aria-labelledby="person-back-h">
          <h3 id="person-back-h">Got back</h3>
          {p.gotBack.map((b) => {
            const line = (
              <>
                <span className="grow">
                  {dayLabel(b.on)}
                  {b.toSavingsMinor > 0 && (
                    <span className="tiny mute block">{money(b.toSavingsMinor)} to savings</span>
                  )}
                  {(b.keptMinor ?? 0) > 0 && (
                    <span className="tiny mute block">
                      {money(b.keptMinor ?? 0)} kept for{" "}
                      {data.commitments.find((c) => c.id === b.keptForId)?.name ?? "a payback"}
                    </span>
                  )}
                </span>
                <b className="small">{money(b.amountMinor)}</b>
              </>
            );
            // This cycle's only (ended cycles are locked): tap for Delete, with Undo (SAB-122).
            const income = data.incomes.find((i) => i.id === b.id);
            if (!income) {
              return (
                <div key={b.id} className="li">
                  {line}
                </div>
              );
            }
            return (
              <Fragment key={b.id}>
                <button
                  type="button"
                  className="li tap"
                  aria-expanded={openBack === b.id}
                  onClick={() => setOpenBack(openBack === b.id ? null : b.id)}
                  data-testid="got-back"
                >
                  {line}
                </button>
                {openBack === b.id && editBack === b.id && (
                  <EditBack
                    data={data}
                    person={p}
                    back={{ ...b, placeId: income.placeId ?? null }}
                    actions={actions}
                    onClose={() => {
                      setEditBack(null);
                      setOpenBack(null);
                    }}
                  />
                )}
                {openBack === b.id && editBack !== b.id && (
                  <div className="row">
                    <span className="tiny mute grow">
                      Edit changes it in place, same day. Delete takes it back off free money, savings and its
                      place.
                    </span>
                    <button
                      type="button"
                      className="btn"
                      aria-label="Edit got back"
                      onClick={() => setEditBack(b.id)}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() =>
                        run(async () => {
                          const done = await deleteIncome(income);
                          setOpenBack(null);
                          return done;
                        })
                      }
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

      {p.direction === "borrowed" && (
        <section className="card" aria-labelledby="person-paybacks-h">
          <h3 id="person-paybacks-h">Paying back</h3>
          {paybacks.length === 0 && <p className="tiny mute">No payback this cycle.</p>}
          {paybacks.map((c) => (
            <a key={c.id} className="li tap link" href={`#Commitment/${c.id}`}>
              <span className="date">
                <b>{dayLabel(c.dueOn)}</b>
              </span>
              <span className="grow">
                {c.name}
                {c.state !== "open" && <span className="tiny mute block">{c.state}</span>}
              </span>
              <b className="small">{money(c.state === "open" ? stillToPayMinor(c) : c.plannedMinor)}</b>
            </a>
          ))}
          {!g.closed && <AddPayback data={data} person={p} actions={actions} />}
        </section>
      )}

      {failed && <p className="error">Not done. Check the connection and try again.</p>}
      <div className="row">
        {!g.closed && (
          <button
            type="button"
            className="btn grow"
            disabled={busy}
            onClick={() => run(() => actions.settle(p))}
          >
            Settled
          </button>
        )}
        {removable && (
          <button
            type="button"
            className="btn grow"
            disabled={busy}
            onClick={() => run(() => actions.remove(p), "People")}
          >
            Delete
          </button>
        )}
      </div>
      {!g.closed && (
        <p className="tiny mute">
          Settled closes it, whatever is still owed. This cycle's paybacks are finished.
        </p>
      )}
    </>
  );
}

/**
 * Fix an entry in place (SAB-122): name, amount, day, place and, lent, back-by.
 * Free money and the place move by the difference only; the amount can't go
 * below what is back (borrowed: plus what open paybacks set aside).
 */
function EditPerson({
  data,
  person: p,
  actions,
  onClose,
}: {
  data: Ready;
  person: Person;
  actions: PeopleActions;
  onClose: () => void;
}) {
  const today = useToday(data.settings.homeTimeZone);
  const [name, setName] = useState(p.personName);
  const [text, setText] = useState(toText(p.amountMinor, p.currency));
  const [madeOn, setMadeOn] = useState(p.madeOn);
  const [backBy, setBackBy] = useState(p.backBy ?? "");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const lent = p.direction === "lent";
  const place = usePlaceChoice(data.places, p.currency, lent ? "out" : "in", false, p.placeId ?? null);
  const amountMinor = parseAmount(text, p.currency) ?? 0;
  const setAsideMinor = openPaybacks(data, p).reduce((t, c) => t + stillToPayMinor(c), 0);
  const next: PersonChange = {
    personName: name.trim(),
    amountMinor,
    madeOn,
    placeId: place.placeId,
    backBy: lent ? backBy || null : null,
  };
  const problems = checkPersonChange(next, p, {
    cycleStartedOn: data.cycle.startedOn,
    today,
    setAsideMinor,
    toSavingsMinor: p.toSavingsMinor ?? 0,
  });
  const floor = p.backMinor + (lent ? 0 : setAsideMinor);

  async function save() {
    setBusy(true);
    setFailed(false);
    const done = await actions.change(p, next);
    setBusy(false);
    if (done) onClose();
    else setFailed(true);
  }

  return (
    <section className="card stack" aria-labelledby="person-edit-h">
      <h3 id="person-edit-h">Edit</h3>
      <label className="field">
        {lent ? "To whom" : "From whom"}
        <input value={name} maxLength={PERSON_NAME_MAX} onChange={(e) => setName(e.target.value)} />
      </label>
      <AmountField
        label="Amount"
        text={text}
        currency={p.currency}
        hint={
          floor > 0
            ? `At least ${formatMoney(floor, p.currency)}: already ${lent ? "back" : "paid back or set aside"}.`
            : undefined
        }
        onChange={setText}
      />
      <label className="field">
        {lent ? "Lent on" : "Borrowed on"}
        <input
          type="date"
          value={madeOn}
          min={data.cycle.startedOn}
          max={today}
          onChange={(e) => setMadeOn(e.target.value)}
        />
      </label>
      <PlaceChoice label={lent ? "Paid from" : "Received in"} choice={place} />
      {lent && (
        <label className="field">
          Back by (optional)
          <input
            type="date"
            value={backBy}
            min={data.cycle.startedOn}
            onChange={(e) => setBackBy(e.target.value)}
          />
        </label>
      )}
      <p className="tiny mute">Free money and the place change by the difference only.</p>
      {failed && <p className="error">Not saved. Check the connection and try again.</p>}
      <div className="row">
        <button type="button" className="btn grow" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn pri grow" disabled={busy || problems.length > 0} onClick={save}>
          Save change
        </button>
      </div>
    </section>
  );
}

/** Fix one Got it back in place (SAB-122): amount, the part to savings and the place; its day stays. */
function EditBack({
  data,
  person: p,
  back,
  actions,
  onClose,
}: {
  data: Ready;
  person: Person;
  back: Person["gotBack"][number] & { placeId: string | null };
  actions: PeopleActions;
  onClose: () => void;
}) {
  const [text, setText] = useState(toText(back.amountMinor, p.currency));
  const [savingsText, setSavingsText] = useState(
    back.toSavingsMinor ? toText(back.toSavingsMinor, p.currency) : "",
  );
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const place = usePlaceChoice(data.places, p.currency, "in", false, back.placeId);
  const next: BackChange = {
    amountMinor: parseAmount(text, p.currency) ?? 0,
    toSavingsMinor: savingsText.trim() ? (parseAmount(savingsText, p.currency) ?? -1) : 0,
    placeId: place.placeId,
  };
  const problems = checkGotBackChange(next, p, {
    amountMinor: back.amountMinor,
    keptMinor: back.keptMinor ?? 0,
  });

  async function save() {
    setBusy(true);
    setFailed(false);
    const done = await unlessKept(() => actions.changeBack(p, back, next));
    setBusy(false);
    if (done === "kept") return;
    if (done) onClose();
    else setFailed(true);
  }

  return (
    <section className="card stack" aria-labelledby="back-edit-h">
      <h3 id="back-edit-h">Edit got back · {dayLabel(back.on)}</h3>
      <AmountField label="Amount" text={text} currency={p.currency} onChange={setText} />
      <AmountField label="To savings" text={savingsText} currency={p.currency} onChange={setSavingsText} />
      <PlaceChoice label="Received in" choice={place} />
      {failed && <p className="error">Not saved. Check the connection and try again.</p>}
      <div className="row">
        <button type="button" className="btn grow" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn pri grow" disabled={busy || problems.length > 0} onClick={save}>
          Save change
        </button>
      </div>
    </section>
  );
}

/** Add a payback on money borrowed (spec 9): filled with what is owed past the open paybacks. */
function AddPayback({ data, person: p, actions }: { data: Ready; person: Person; actions: PeopleActions }) {
  const today = useToday(data.settings.homeTimeZone);
  const setAsideMinor = openPaybacks(data, p).reduce((t, c) => t + stillToPayMinor(c), 0);
  const fill = paybackFillMinor(debtProgress(p).owedMinor, setAsideMinor);
  const [text, setText] = useState(fill > 0 ? toText(fill, p.currency) : "");
  const [dueOn, setDueOn] = useState(
    data.cycle.expectedSalaryOn > today ? data.cycle.expectedSalaryOn : today,
  );
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (fill <= 0) return null;
  const plannedMinor = parseAmount(text, p.currency) ?? 0;
  const problems = checkPayback({ plannedMinor, dueOn }, p, {
    cycleStartedOn: data.cycle.startedOn,
    setAsideMinor,
  });

  async function save() {
    setBusy(true);
    setFailed(false);
    const done = await actions.payback(p, plannedMinor, dueOn, data.cycle.expectedSalaryOn);
    setBusy(false);
    if (!done) setFailed(true);
  }

  return (
    <div className="stack">
      <AmountField
        label="Pay back"
        text={text}
        currency={p.currency}
        hint={`At most ${formatMoney(fill, p.currency)}.`}
        onChange={setText}
      />
      <label className="field">
        On
        <input
          type="date"
          value={dueOn}
          min={data.cycle.startedOn}
          onChange={(e) => setDueOn(e.target.value)}
        />
        <span className="tiny mute">
          {dueOn > data.cycle.expectedSalaryOn
            ? "After the next salary day: coming up only, set aside then."
            : "Set aside now."}
        </span>
      </label>
      {failed && <p className="error">Not saved. Check the connection and try again.</p>}
      <button type="button" className="btn" disabled={busy || problems.length > 0} onClick={save}>
        Add a payback
      </button>
    </div>
  );
}

/**
 * One split bill (SAB-100): the total, who paid, my share, who owes me and what
 * I owe whom, each person linking to their entry.
 */
export function SplitBillPage({ data, bill }: { data: Ready; bill: SplitRow }) {
  const money = (m: number) => formatMoney(m, bill.currency);
  const people = data.people.filter((p) => p.splitId === bill.id);
  const lent = people.filter((p) => p.direction === "lent");
  const borrowed = people.filter((p) => p.direction === "borrowed");
  const mine = data.spends.find((s) => s.splitId === bill.id);
  const lentMinor = lent.reduce((n, p) => n + p.amountMinor, 0);
  const myShareMinor =
    mine?.amountMinor ??
    (borrowed.length === 1 && lent.length === 0 ? borrowed[0]?.amountMinor : undefined) ??
    (bill.totalMinor === null ? null : bill.totalMinor - lentMinor);
  const row = (p: Person, text: string) => (
    <a key={p.id} className="li tap link" href={`#Person/${p.id}`}>
      <span className="grow">{p.personName}</span>
      <span className="small mute">{text} ›</span>
    </a>
  );
  const owed = (p: Person) => {
    const g = debtProgress(p);
    return g.closed ? (p.settledOn ? "Settled" : "Paid back") : money(g.owedMinor);
  };
  return (
    <>
      <BackLink parent="People" />
      <div className="usual-open money-tab">
        <div className={`env-row paper ${paperOf(bill.what)}`}>
          <h1 className="grow">{bill.what}</h1>
          <span className="person-owed" data-testid="split-total">
            {bill.totalMinor === null ? (
              "Split bill"
            ) : (
              <>
                <span className="tiny">Total</span>{" "}
                <b className="lg">
                  <Money>{money(bill.totalMinor)}</Money>
                </b>
              </>
            )}
          </span>
        </div>
        <section className="card">
          <p className="small mute">
            {dayLabel(bill.madeOn)}
            {myShareMinor !== null ? ` · my share ${money(myShareMinor)}` : ""}
          </p>
        </section>
      </div>
      <section className="card" aria-labelledby="split-paid-h">
        <h3 id="split-paid-h">Who paid</h3>
        {borrowed.length === 0 ? (
          <p className="small">You paid{bill.totalMinor === null ? "" : ` ${money(bill.totalMinor)}`}.</p>
        ) : (
          borrowed.map((p) => row(p, money(p.amountMinor)))
        )}
      </section>
      {lent.length > 0 && (
        <section className="card" aria-labelledby="split-owe-me-h">
          <h3 id="split-owe-me-h">Who owes me</h3>
          {lent.map((p) => row(p, owed(p)))}
        </section>
      )}
      {borrowed.length > 0 && (
        <section className="card" aria-labelledby="split-i-owe-h">
          <h3 id="split-i-owe-h">What I owe</h3>
          {borrowed.map((p) => row(p, owed(p)))}
        </section>
      )}
    </>
  );
}
