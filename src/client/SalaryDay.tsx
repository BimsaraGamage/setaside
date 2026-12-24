import { useState } from "react";
import {
  addDays,
  broughtIn,
  broughtInSalary,
  type CloseInput,
  type ComingUpEntry,
  cardBalanceMinor,
  cardBillFillMinor,
  checkCycleClose,
  checkSalaryDay,
  commitmentRoomMinor,
  countedMinor,
  cycleSpeeds,
  formatMoney,
  goalDrafts,
  goalRoomMinor,
  heldForCardsMinor,
  ignoredGapMinor,
  inHandFromPlaces,
  isComingUp,
  keptMinor,
  leftoverOf,
  noAmountCount,
  noAmountInHandNote,
  type OverspendChoice,
  parseAmount,
  parseRate,
  paybackDrafts,
  planDrafts,
  type SalaryDayInput,
  salaryCarriedOf,
  salaryDayDrafts,
  salaryDayView,
  salaryLeftoverOf,
  staysInPlaces,
  stillToPayMinor,
  suggestNextSalaryDay,
  type UnpaidChoice,
  unpaidAtEnd,
} from "../money";
import { api } from "./api";
import { currenciesOf, currencyContext } from "./CurrencyChoice";
import {
  CommitmentsStep,
  DayFlap,
  type PotRow,
  PotsStep,
  type Row,
  StepsDone,
  SumInput,
  typedOk,
} from "./CycleSteps";
import { dayLabel, entriesOf, potEntry, type Ready, useToday } from "./data";
import { goalEntry } from "./Goals";
import { newId } from "./id";
import { lastPlace, placesFor, rememberPlace } from "./last-place";
import { BackLink, moveOn } from "./nav";
import { Envelope, Money, paperOf, Sum } from "./Paper";
import { PlaceChoice, usePlaceChoice } from "./PlaceChoice";
import { placesOf } from "./Places";
import { toText } from "./SpendSheet";
import { undoSalaryDay } from "./ThisCycle";
import type { Toaster } from "./toast";
import { VerdictChip } from "./Verdict";

const ok = async (res: Promise<Response | { ok: boolean }>) => (await res.catch(() => null))?.ok ?? false;

type Body = Parameters<(typeof api.api)["salary-day"]["$post"]>[0]["json"];

/** Start new cycle; on success a toast with Undo salary day (item 13; also on Plan while allowed). */
export function salaryDayActions({ done }: Toaster) {
  return {
    start: (body: Body) =>
      ok(api.api["salary-day"].$post({ json: body })).then((started) =>
        done(started, {
          text: "New cycle started",
          undo: () => undoSalaryDay(body.cycleId),
        }),
      ),
  };
}

export type SalaryDayActions = ReturnType<typeof salaryDayActions>;

const STEPS = [1, 2, 3, 4, 5, 6, 7] as const;
type Step = (typeof STEPS)[number];
const TITLES: Record<Step, string> = {
  1: "Salary",
  2: "Last cycle's unpaid commitments",
  3: "Last cycle's leftover",
  4: "This cycle's commitments",
  5: "Pots",
  6: "Next salary day",
  7: "Summary",
};

const CHOICES: { choice: UnpaidChoice; label: string }[] = [
  { choice: "paid", label: "Paid it" },
  { choice: "carry", label: "Carry to new cycle" },
  { choice: "drop", label: "Drop" },
];

/** Why "actually have in hand" starts where it does: the places against what the app counts (spec 6). */
function placesStartNote(differenceMinor: number, currency: string, what = "leftover"): string {
  const by = formatMoney(Math.abs(differenceMinor), currency);
  const than = differenceMinor < 0 ? "less" : "more";
  return `From your places: they hold ${by} ${than} than the app counts. Clear it to keep the ${what}.`;
}

/** Under "Ignore it" (SAB-167): what it does to the count; no amount when the places can't tell. */
function ignoreNote(gapMinor: number | null, currency: string): string {
  if (gapMinor === null) return "Ignore it: the overspend won't be taken off the new cycle.";
  if (gapMinor === 0) return "Ignore it: the new cycle will count what your places hold.";
  const by = formatMoney(Math.abs(gapMinor), currency);
  return `Ignore it: the new cycle will count ${by} ${gapMinor > 0 ? "more" : "less"} than your places hold.`;
}

const OVERSPEND: { choice: OverspendChoice; label: string }[] = [
  { choice: "take", label: "Take it from the new cycle" },
  { choice: "ignore", label: "Ignore it" },
];

/** Still an overspend once corrected: take it from the new cycle or ignore it, each currency its own (SAB-170). */
function OverspendPick({
  label,
  picked,
  pick,
  gapMinor,
  currency,
}: {
  label: string;
  picked: OverspendChoice | null;
  pick: (choice: OverspendChoice) => void;
  gapMinor: number | null;
  currency: string;
}) {
  return (
    <>
      <div className="row wrap" role="radiogroup" aria-label={label}>
        {OVERSPEND.map((o) => (
          <button
            key={o.choice}
            type="button"
            role="radio"
            aria-checked={picked === o.choice}
            className={picked === o.choice ? "btn pri grow" : "btn grow"}
            onClick={() => pick(o.choice)}
          >
            {o.label}
          </button>
        ))}
      </div>
      <p className="tiny mute" data-testid="ignore-note">
        {ignoreNote(gapMinor, currency)}
      </p>
    </>
  );
}

/** Something the leftover can go to in step 3 (SAB-128); null room: as much as there is. */
interface Thing {
  key: string;
  name: string;
  what: string;
  currency: string;
  roomMinor: number | null;
}

/** A step 4 row's key while it is not filled yet: what it is filled from. */
const billKey = (r: Pick<Row, "carriedFromId" | "recurringId">) => `bill:${r.carriedFromId ?? r.recurringId}`;

/** Whether a filled row can take part of the leftover: a bill or plain savings set-aside due this cycle. */
const takesPart = (r: Row, expected: string) =>
  (r.carriedFromId ?? r.recurringId) !== null &&
  commitmentRoomMinor({ ...r, plannedMinor: 0, state: "open" }, expected) === null;

/** Step 3: parts of one currency's leftover sent to goals, bills and pots (SAB-128). */
function LeftoverParts({
  currency,
  things,
  parts,
  setParts,
  leftMinor,
}: {
  currency: string;
  things: Thing[];
  parts: Record<string, string>;
  setParts: (f: (parts: Record<string, string>) => Record<string, string>) => void;
  /** What is left after savings: with none, there is nothing to send. */
  leftMinor: number;
}) {
  const picked = things.filter((t) => t.key in parts);
  const rest = things.filter((t) => !(t.key in parts));
  const set = (key: string, text: string) => setParts((ps) => ({ ...ps, [key]: text }));
  if (picked.length === 0 && (leftMinor <= 0 || rest.length === 0)) return null;
  return (
    <>
      {picked.map((t) => (
        <div key={t.key} className="stack" data-testid="leftover-part">
          <label className="field">
            To {t.name} ({currency})
            <input
              value={parts[t.key]}
              inputMode="decimal"
              autoComplete="off"
              placeholder="0"
              onChange={(e) => typedOk(e.target.value, currency) && set(t.key, e.target.value)}
            />
            {t.roomMinor === null ? (
              <span className="tiny mute">Set aside on top of its amount, this cycle only.</span>
            ) : (
              <span
                className={
                  (parseAmount(parts[t.key] ?? "", currency) ?? 0) > t.roomMinor ? "tiny bad" : "tiny mute"
                }
              >
                At most {formatMoney(t.roomMinor, currency)}: what is still to save.
              </span>
            )}
          </label>
          <button
            type="button"
            className="btn ghost"
            onClick={() =>
              setParts((ps) => Object.fromEntries(Object.entries(ps).filter(([k]) => k !== t.key)))
            }
          >
            Don't send to {t.name}
          </button>
        </div>
      ))}
      {rest.length > 0 && (
        <label className="field">
          Send some to a goal, bill or pot
          <select value="" onChange={(e) => e.target.value && set(e.target.value, "")}>
            <option value="">Pick one</option>
            {rest.map((t) => (
              <option key={t.key} value={t.key}>
                {t.name} ({t.what})
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  );
}

/**
 * Salary day (spec 6): Salary → last cycle's unpaid commitments (Paid it ·
 * Carry · Drop) → its leftover, dropped ones' money included (correct and
 * split between savings, things picked and the new cycle, or the overspend choice) → this cycle's commitments (filled from the recurring ones and last cycle's
 * coming-up ones) → pots → expected next salary day and counting rate → summary with the gap
 * warning → Start new cycle. One step per screen.
 * With places (spec 6): the salary names the place it landed in, a Paid it the
 * place it was paid from, and "actually have in hand" starts from the places.
 */
export function SalaryDayPage({ data, actions }: { data: Ready; actions: SalaryDayActions }) {
  const cur = data.settings.spendingCurrency;
  // The salary is in the salary currency (spec 2, 8).
  const salaryCur = data.settings.salaryCurrency;
  const currencyList = currenciesOf(data.settings);
  const today = useToday(data.settings.homeTimeZone);
  const [step, setStep] = useState<Step>(1);
  const [salaryText, setSalaryText] = useState("");
  const [receivedOn, setReceivedOn] = useState(today);
  // The place the salary landed in (spec 6), in the salary currency.
  const salaryPlace = usePlaceChoice(data.places, salaryCur, "in");
  // Step 2: the place each Paid it was paid from, once picked; else the one paid from last.
  const [paidPlaces, setPaidPlaces] = useState<Record<string, string | null>>({});
  const [rows, setRows] = useState<Row[] | null>(null);
  // Step 4: templates of filled ones removed with Every cycle off: they stop repeating (SAB-126).
  const [stopRepeating, setStopRepeating] = useState<string[]>([]);
  const [pots, setPots] = useState<PotRow[]>(() =>
    data.pots
      .filter((p) => !p.archived)
      .map((p) => ({
        id: p.id,
        allocationId: newId(),
        name: p.name,
        currency: p.currency,
        text: toText(p.usualAmountMinor, p.currency),
        isNew: false,
      })),
  );
  const [expected, setExpected] = useState(() =>
    suggestNextSalaryDay(today, data.cycle.expectedSalaryOn, data.settings.usualPayDay),
  );
  // Step 6, two currencies (spec 6, 8): the counting rate, the current one by default.
  const two = salaryCur !== cur;
  const nowRate = data.settings.countingRate;
  const [rateText, setRateText] = useState(nowRate ?? "");
  const [rateId] = useState(newId);
  const typedRate = two ? parseRate(rateText) : null;
  const rateBad = two && typedRate === null && !(rateText === "" && nowRate === null);
  /** The rate the new cycle counts dollars at, and keeps as its reserve rate. */
  const rate = typedRate ?? nowRate;
  const newRate = typedRate !== null && typedRate !== nowRate ? typedRate : null;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // Steps 2 and 3.
  const [closeIds] = useState(() => ({
    closeId: newId(),
    leftoverIncomeId: newId(),
    salaryLeftoverIncomeId: newId(),
    salaryCloseId: newId(),
  }));
  const [choices, setChoices] = useState<Record<string, { choice: UnpaidChoice; newId: string }>>({});
  // Null until typed in: the field starts from the places, when they differ from the app (spec 6).
  const [inHandEdit, setInHandEdit] = useState<{ text: string; over: boolean } | null>(null);
  /** The places show a leftover is really an overspend, but the user has money in hand (SAB-169). */
  const [hasMoney, setHasMoney] = useState(false);
  const [toSavingsText, setToSavingsText] = useState("");
  const [salaryInHandEdit, setSalaryInHandEdit] = useState<{ text: string; over: boolean } | null>(null);
  /** The same for dollars (SAB-170). */
  const [hasSalaryMoney, setHasSalaryMoney] = useState(false);
  const [salaryToSavingsText, setSalaryToSavingsText] = useState("");
  /** Step 3: what is sent to each thing, as typed (SAB-128). */
  const [parts, setParts] = useState<Record<string, string>>({});
  /** The goal sends step 4's shares were worked out with. */
  const [filledWith, setFilledWith] = useState("");
  /** Null until picked: "Take it" is picked already when the places show the overspend is real. */
  const [overspendPicked, setOverspend] = useState<OverspendChoice | null>(null);
  const [salaryOverspendPicked, setSalaryOverspend] = useState<OverspendChoice | null>(null);

  const money = (m: number) => formatMoney(m, cur);
  const amount = (t: string, c: string) => parseAmount(t, c) ?? -1;
  // Steps 2 and 3: the cycle that ends is still the current one.
  const unpaid = unpaidAtEnd(data.commitments, data.cycle.expectedSalaryOn);
  /** The places a Paid it of this commitment can come out of: none for a set-aside moved to savings. */
  const paidChoices = (k: { kind?: string; currency: string }) =>
    staysInPlaces(k.kind ?? "bill") ? [] : placesFor(data.places, k.currency);
  const paidPlace = (k: { id: string; kind?: string; currency: string }) => {
    const offered = paidChoices(k);
    if (offered.length === 0) return null;
    const picked = paidPlaces[k.id];
    return picked === null || offered.some((p) => p.id === picked)
      ? (picked as string | null)
      : lastPlace(data.places, k.currency);
  };
  const chosen = unpaid.flatMap((k) => {
    const c = choices[k.id];
    if (!c) return [];
    const paid = c.choice === "paid" && stillToPayMinor(k) > 0;
    return [{ id: k.id, choice: c.choice, newId: c.newId, ...(paid ? { placeId: paidPlace(k) } : {}) }];
  });
  const leftover = leftoverOf(entriesOf(data), chosen);
  // Two currencies: the salary currency's leftover, split into dollar savings and the new cycle (item 16).
  const salaryLeftover = salaryLeftoverOf(entriesOf(data), chosen);
  /** The app counts an overspend; step 3 can correct it (SAB-167). */
  const appOverspent = leftover.leftoverMinor < 0;
  // Step 3 starts "actually have in hand" from the places, where they differ from what the app counts.
  const placeTotals = placesOf(data).totals;
  const placesOwn = placeTotals.find((t) => t.currency === cur);
  const placesSalary = two ? placeTotals.find((t) => t.currency === salaryCur) : undefined;
  // Rupees short covered from the dollars: the two leftovers lean on each other, so nothing is started.
  const mixed = leftover.fromSalaryMinor > 0;
  const fromPlaces = mixed ? null : inHandFromPlaces(leftover.leftoverMinor, placesOwn);
  // Dollars the app itself counts below zero carry over whole: nothing to correct.
  const salaryFromPlaces =
    mixed || salaryLeftover === null || salaryLeftover < 0
      ? null
      : inHandFromPlaces(salaryLeftover, placesSalary);
  /** Dollars left (or none) as counted, but the places show an overspend (SAB-170). */
  const salaryReallyOver = salaryFromPlaces !== null && salaryFromPlaces < 0;
  const dollarsToSplit = salaryLeftover !== null && (salaryLeftover > 0 || salaryReallyOver);
  const salaryInHandStart = salaryReallyOver && hasSalaryMoney ? null : salaryFromPlaces;
  const salaryAsksOver = salaryInHandStart !== null && salaryInHandStart < 0;
  /** A leftover as the app counts it, but the places show an overspend (SAB-169): the user can say otherwise. */
  const reallyOver = !appOverspent && fromPlaces !== null && fromPlaces < 0;
  const inHandStart = reallyOver && hasMoney ? null : fromPlaces;
  /** The field asks how much was really overspent; money in hand when there is some after all. */
  const asksOver = inHandStart === null ? appOverspent : inHandStart < 0;
  // Step 2 changed since can turn one question into the other: what was typed for that one is dropped.
  const inHandTyped = inHandEdit?.over === asksOver ? inHandEdit.text : null;
  const inHandText = inHandTyped ?? (inHandStart === null ? "" : toText(Math.abs(inHandStart), cur));
  const inHandAmount = parseAmount(inHandText, cur);
  const inHandBad = inHandText !== "" && inHandAmount === null;
  // `0 -`, not `-`: no -0 for "overspent by 0".
  const inHandMinor = inHandAmount !== null && asksOver ? 0 - inHandAmount : inHandAmount;
  const kept = keptMinor({ inHandMinor }, leftover.leftoverMinor);
  /** Still an overspend once corrected: nothing to split, take it or ignore it. */
  const overspent = kept < 0;
  const ignoredGap = mixed ? null : ignoredGapMinor(leftover.leftoverMinor, placesOwn);
  const overspend = overspendPicked ?? (ignoredGap !== null && ignoredGap > 0 ? "take" : null);
  const salaryInHandTyped = salaryInHandEdit?.over === salaryAsksOver ? salaryInHandEdit.text : null;
  const salaryInHandText =
    salaryInHandTyped ?? (salaryInHandStart === null ? "" : toText(Math.abs(salaryInHandStart), salaryCur));
  const salaryInHandAmount = parseAmount(salaryInHandText, salaryCur);
  const salaryInHandBad = dollarsToSplit && salaryInHandText !== "" && salaryInHandAmount === null;
  const salaryInHandMinor = !dollarsToSplit
    ? null
    : salaryInHandAmount !== null && salaryAsksOver
      ? 0 - salaryInHandAmount
      : salaryInHandAmount;
  const salaryKept = salaryInHandMinor ?? salaryLeftover ?? 0;
  /** Dollars really overspent once corrected: nothing to split, take it or ignore it. */
  const salaryOverspent = dollarsToSplit && salaryKept < 0;
  const salaryIgnoredGap =
    mixed || salaryLeftover === null ? null : ignoredGapMinor(salaryLeftover, placesSalary);
  const salaryOverspend =
    salaryOverspendPicked ?? (salaryIgnoredGap !== null && salaryIgnoredGap > 0 ? "take" : null);
  const carried = unpaid
    .filter((k) => choices[k.id]?.choice === "carry")
    .map((k) => ({ ...k, plannedMinor: stillToPayMinor(k), payments: [] }));
  /** Card bills Paid it in step 2: paid from the money held for the card (item 18). */
  const paidCardBills = unpaid.filter((k) => k.kind === "card_bill" && choices[k.id]?.choice === "paid");
  /**
   * A card bill's amount in step 4 (item 18): the card balance after step 2's
   * Paid it, less what its bills going to the new cycle (carried, coming up) still owe.
   */
  const cardFill = (comingUp: ComingUpEntry[]) => (cardId: string) => {
    const card = data.cards.find((k) => k.id === cardId);
    if (!card) return 0;
    const ofCard = (k: { kind?: string; cardId?: string | null }) =>
      k.kind === "card_bill" && k.cardId === cardId;
    const paidNow = paidCardBills.filter(ofCard).reduce((n, k) => n + stillToPayMinor(k), 0);
    const going = [...carried.filter(ofCard), ...comingUp.filter(ofCard)];
    return cardBillFillMinor(cardBalanceMinor(card, data.spends, data.commitments) - paidNow, going);
  };

  // Step 3 (SAB-128): parts of the leftover sent to goals, pots and this cycle's commitments.
  const goalThings: Thing[] = data.goals.flatMap((g) => {
    const shares = data.commitments.filter(
      (k) => k.goalId === g.id && k.state === "open" && choices[k.id]?.choice !== "drop",
    );
    const roomMinor = goalRoomMinor(
      goalEntry(data, g),
      shares.reduce((n, k) => n + stillToPayMinor(k), 0),
    );
    return roomMinor > 0
      ? [{ key: `goal:${g.id}`, name: g.name, what: "goal", currency: g.currency, roomMinor }]
      : [];
  });
  /** What was sent to a thing: nothing while its leftover can't be split. */
  const sentTo = (key: string, currency: string) =>
    (currency === cur ? overspent : !dollarsToSplit || salaryOverspent)
      ? 0
      : Math.max(0, parseAmount(parts[key] ?? "", currency) ?? 0);
  const goalSends = goalThings.flatMap((t) => {
    const amountMinor = sentTo(t.key, t.currency);
    return amountMinor > 0 ? [{ ...t, goalId: t.key.slice("goal:".length), amountMinor }] : [];
  });
  // Not filled yet at step 3: what step 4 would start with.
  const billRows = rows ?? (step === 3 ? fill() : []);
  const extraFor = (r: Row) => (takesPart(r, expected) ? sentTo(billKey(r), r.currency) : 0);
  const potExtra = (p: PotRow) => sentTo(`pot:${p.id}`, p.currency);
  const things: Thing[] = [
    ...goalThings,
    ...billRows
      .filter((r) => takesPart(r, expected))
      .map((r) => ({
        key: billKey(r),
        name: r.name,
        what: r.kind === "savings" ? "set-aside" : "bill",
        currency: r.currency,
        roomMinor: null,
      })),
    ...pots.map((p) => ({
      key: `pot:${p.id}`,
      name: p.name,
      what: "pot",
      currency: p.currency,
      roomMinor: null,
    })),
  ];
  const sentIn = (currency: string) =>
    things.reduce((n, t) => (t.currency === currency ? n + sentTo(t.key, currency) : n), 0);
  const partProps = (currency: string, leftMinor: number) => ({
    currency,
    things: things.filter((t) => t.currency === currency),
    parts,
    setParts,
    leftMinor,
  });
  const extraWords = (extra: number, currency: string) =>
    extra > 0 ? `+ ${formatMoney(extra, currency)} from the leftover, this cycle only.` : null;

  // This cycle's amounts: what is typed, and what the leftover adds.
  const plus = (typedMinor: number, extra: number) => (typedMinor < 0 ? typedMinor : typedMinor + extra);
  const input: SalaryDayInput = {
    salaryMinor: parseAmount(salaryText, salaryCur) ?? 0,
    receivedOn,
    expectedSalaryOn: expected,
    commitments: (rows ?? []).map((r) => ({
      name: r.name,
      kind: r.kind,
      currency: r.currency,
      plannedMinor: plus(amount(r.text, r.currency), extraFor(r)),
      dueOn: r.dueOn,
    })),
    countingRate: newRate,
    pots: pots.map((p) => ({
      name: p.name,
      currency: p.currency,
      usualAmountMinor: amount(p.text, p.currency),
      amountMinor: plus(amount(p.text, p.currency), potExtra(p)),
    })),
  };
  const problems: string[] = checkSalaryDay(input, {
    today,
    cycleStartedOn: data.cycle.startedOn,
    ...currencyContext(data),
  });
  if (rateBad) problems.push("counting_rate");
  if (goalSends.some((s) => s.amountMinor > (s.roomMinor ?? 0))) problems.push("goal_send");

  const closeInput: CloseInput = {
    unpaid: chosen.map(({ id, choice }) => ({ id, choice })),
    inHandMinor,
    toSavingsMinor: overspent || toSavingsText === "" ? 0 : (parseAmount(toSavingsText, cur) ?? -1),
    overspend: overspent ? overspend : null,
    salaryInHandMinor,
    salaryToSavingsMinor:
      !dollarsToSplit || salaryOverspent || salaryToSavingsText === ""
        ? 0
        : (parseAmount(salaryToSavingsText, salaryCur) ?? -1),
    salaryOverspend: salaryOverspent ? salaryOverspend : null,
  };
  const closeCtx = {
    unpaidIds: unpaid.map((k) => k.id),
    leftover,
    salaryLeftoverMinor: salaryLeftover,
    sentMinor: sentIn(cur),
    salarySentMinor: two ? sentIn(salaryCur) : 0,
  };
  for (const p of checkCycleClose(closeInput, closeCtx)) {
    problems.push(`close.${p}`);
  }
  if (inHandBad) problems.push("close.in_hand");
  if (salaryInHandBad) problems.push("close.salary_in_hand");
  const brought = broughtIn(closeInput, leftover);
  const salaryBrought =
    salaryLeftover === null
      ? null
      : broughtInSalary(closeInput, salaryLeftover, salaryCarriedOf(entriesOf(data), chosen));
  const has = (prefix: string) => problems.some((p) => p.startsWith(prefix));

  const heldMinor =
    heldForCardsMinor(data.cards, data.spends, data.commitments, cur) -
    paidCardBills.filter((k) => k.currency === cur).reduce((n, k) => n + stillToPayMinor(k), 0);
  // Spends to finish with no amount count as zero in the leftover (SAB-83): in hand may be less.
  const noAmount = noAmountCount(data.spends);

  /** Step 4's rows, filled once the day received is known. */
  function fill(): Row[] {
    const comingUp: ComingUpEntry[] = data.commitments
      .filter(
        (c) =>
          isComingUp(c, data.cycle.expectedSalaryOn) &&
          (c.kind === "bill" ||
            c.kind === "savings" ||
            c.kind === "savings_payback" ||
            c.kind === "card_bill" ||
            c.kind === "plan_payment" ||
            c.kind === "person_payback"),
      )
      .map((c) => ({ ...c, kind: c.kind as ComingUpEntry["kind"] }));
    const drafts = salaryDayDrafts({
      recurring: data.recurring,
      comingUp,
      startedOn: receivedOn,
      cardFill: cardFill(comingUp),
    });
    // Paybacks (item 14): what step 2 paid or carried, and coming-up ones carried, count first.
    const paid: Record<string, number> = {};
    const planned: Record<string, number> = {};
    const add = (to: Record<string, number>, id: string | null | undefined, m: number) => {
      if (id) to[id] = (to[id] ?? 0) + m;
    };
    // Plan payments (item 19) the same way, by plan.
    const planPaid: Record<string, number> = {};
    const planPlanned: Record<string, number> = {};
    // Goal shares (SAB-68) the same way, by goal: what step 2 moved or carried counts first.
    const goalPaid: Record<string, number> = {};
    const goalPlanned: Record<string, number> = {};
    for (const k of unpaid) {
      const choice = choices[k.id]?.choice;
      if (choice === "paid") add(paid, k.prepaymentId, stillToPayMinor(k));
      if (choice === "carry") add(planned, k.prepaymentId, stillToPayMinor(k));
      if (choice === "paid") add(planPaid, k.planId, stillToPayMinor(k));
      if (choice === "carry") add(planPlanned, k.planId, stillToPayMinor(k));
      if (choice === "paid") add(goalPaid, k.goalId, stillToPayMinor(k));
      if (choice === "carry") add(goalPlanned, k.goalId, stillToPayMinor(k));
    }
    // The leftover sent to a goal (SAB-128) counts before its share is worked out.
    for (const s of goalSends) add(goalPaid, s.goalId, s.amountMinor);
    for (const d of drafts) add(planned, d.prepaymentId, d.plannedMinor);
    for (const d of drafts) add(planPlanned, d.planId, d.plannedMinor);
    for (const d of drafts) add(goalPlanned, d.goalId, d.plannedMinor);
    const plans = data.plans.map((p) => ({ ...p, paidMinor: p.paidMinor + (planPaid[p.id] ?? 0) }));
    const prepayments = data.prepayments.map((p) => ({
      ...p,
      paidBackMinor: p.paidBackMinor + (paid[p.id] ?? 0),
    }));
    return [
      ...drafts,
      ...paybackDrafts(prepayments, receivedOn, planned),
      ...planDrafts(plans, receivedOn, expected, planPlanned),
      ...goalDrafts(
        data.goals.map((g) => goalEntry(data, g)),
        { startedOn: receivedOn, usualPayDay: data.settings.usualPayDay, nextSalaryOn: expected },
        { paid: goalPaid, planned: goalPlanned },
      ),
    ].map((d) => ({
      ...d,
      id: newId(),
      text: toText(d.plannedMinor, d.currency),
    }));
  }

  const go = (to: Step) => {
    if (to === 4) {
      const sends = JSON.stringify(goalSends.map((s) => [s.goalId, s.amountMinor]));
      const newShare = (r: Row) => r.goalId !== undefined && r.carriedFromId === null;
      if (rows === null) setRows(fill());
      // Other amounts sent to goals since: their shares change, the rest stays as typed.
      else if (sends !== filledWith)
        setRows([...rows.filter((r) => !newShare(r)), ...fill().filter(newShare)]);
      setFilledWith(sends);
    }
    setStep(to);
    window.scrollTo(0, 0);
  };
  const at = STEPS.indexOf(step);
  const next = () => go(STEPS[at + 1] as Step);
  const back = () => go(STEPS[at - 1] as Step);
  const typed = (t: string) => typedOk(t, cur);
  const typedSalary = (t: string) => typedOk(t, salaryCur);
  /** Amounts in both currencies, counted in the spending currency (the salary currency's at the counting rate). */
  const inSpending = (list: { currency?: string; minor: number }[]) => {
    let own = 0;
    let other = 0;
    for (const x of list) {
      if ((x.currency ?? cur) === cur) own += x.minor;
      else other += x.minor;
    }
    return own + countedMinor({ ...entriesOf(data), countingRate: rate }, other);
  };

  // The cycle that ends: its speed is the new cycle's in its first days (spec 7).
  const ended = cycleSpeeds(
    { spendingCurrency: cur, spends: data.spends, pots: data.pots.map(potEntry) },
    data.cycle.startedOn,
    receivedOn,
  ).speed;
  const goalsSent = (currency: string) =>
    goalSends.reduce((n, s) => (s.currency === currency ? n + s.amountMinor : n), 0);
  const view = salaryDayView({
    input,
    spendingCurrency: cur,
    salaryCurrency: salaryCur,
    countingRate: rate,
    broughtInSalaryMinor: salaryBrought
      ? salaryBrought.amountMinor - salaryBrought.toSavingsMinor - goalsSent(salaryCur)
      : 0,
    today,
    lastSpeed: ended.days > 0 ? ended : null,
    // What was sent to goals is saved, not free.
    broughtIn: { ...brought, toSavingsMinor: brought.toSavingsMinor + goalsSent(cur) },
    carried,
  });

  async function start() {
    setBusy(true);
    setFailed(false);
    salaryPlace.remember();
    for (const u of chosen) {
      const k = unpaid.find((x) => x.id === u.id);
      if (k && "placeId" in u && paidChoices(k).length > 0) {
        rememberPlace(data.places, k.currency, u.placeId ?? null);
      }
    }
    const done = await actions.start({
      cycleId: newId(),
      incomeId: newId(),
      salaryMinor: input.salaryMinor,
      receivedOn,
      placeId: salaryPlace.placeId,
      expectedSalaryOn: expected,
      ...(newRate ? { countingRate: { id: rateId, rate: newRate } } : {}),
      commitments: (rows ?? []).map((r) => ({
        id: r.id,
        kind: r.kind,
        prepaymentId: r.prepaymentId ?? null,
        goalId: r.goalId ?? null,
        cardId: r.cardId ?? null,
        planId: r.planId ?? null,
        name: r.name,
        currency: r.currency,
        plannedMinor: amount(r.text, r.currency),
        extraMinor: extraFor(r),
        dueOn: r.dueOn,
        recurringId: r.everyCycle ? (r.recurringId ?? newId()) : r.recurringId,
        everyCycle: r.everyCycle,
        carriedFromId: r.carriedFromId,
      })),
      stopRepeating,
      pots: pots.map((p) => ({
        id: p.id,
        allocationId: p.allocationId,
        amountMinor: amount(p.text, p.currency),
        extraMinor: potExtra(p),
        ...(p.isNew
          ? { name: p.name, currency: p.currency, usualAmountMinor: amount(p.text, p.currency) }
          : {}),
      })),
      goalSends: goalSends.map((s) => ({ id: newId(), goalId: s.goalId, amountMinor: s.amountMinor })),
      close: {
        ...closeIds,
        ...(salaryLeftover === null ? { salaryLeftoverIncomeId: undefined, salaryCloseId: undefined } : {}),
        ...closeInput,
        salaryInHandMinor: closeInput.salaryInHandMinor ?? null,
        salaryToSavingsMinor: closeInput.salaryToSavingsMinor ?? 0,
        salaryOverspend: closeInput.salaryOverspend ?? null,
        unpaid: chosen,
      },
    });
    setBusy(false);
    if (done) moveOn("Today");
    else setFailed(true);
  }

  const setAside = inSpending(
    [...input.commitments, ...carried]
      // A card bill's money is held from card spends, not set aside (item 18).
      .filter((c) => c.dueOn <= expected && c.kind !== "card_bill")
      .map((c) => ({ currency: c.currency, minor: Math.max(0, c.plannedMinor) })),
  );
  /** Step 3's correction, of a leftover or an overspend; still an overspend: take it or ignore it. */
  const inHandField = (
    <>
      <label className="field">
        {asksOver ? "Actually overspent by" : "Actually have in hand"} ({cur})
        <input
          value={inHandText}
          inputMode="decimal"
          autoComplete="off"
          placeholder={
            reallyOver && asksOver
              ? ""
              : toText(asksOver ? -leftover.leftoverMinor : Math.max(0, leftover.leftoverMinor), cur)
          }
          onChange={(e) => typed(e.target.value) && setInHandEdit({ text: e.target.value, over: asksOver })}
        />
        <span className="tiny mute">Change it if some spends were never entered.</span>
        {inHandTyped === null && inHandStart !== null && placesOwn?.differenceMinor && (
          <span className="tiny mute block" data-testid="in-hand-from-places">
            {placesStartNote(placesOwn.differenceMinor, cur, appOverspent ? "overspend" : "leftover")}
          </span>
        )}
        {heldMinor > 0 && !asksOver && (
          <span className="tiny mute block" data-testid="held-for-cards">
            Leave out {money(heldMinor)} held for card bills: it is not leftover.
          </span>
        )}
        {noAmount > 0 && (
          <span className="tiny bad block" data-testid="no-amount-in-hand">
            {noAmountInHandNote(noAmount)}
          </span>
        )}
      </label>
      {has("close.in_hand") && <p className="tiny bad">Type a plain amount.</p>}
      {overspent && (
        <OverspendPick
          label="Overspend"
          picked={overspend}
          pick={setOverspend}
          gapMinor={ignoredGap}
          currency={cur}
        />
      )}
      {reallyOver && (
        <button type="button" className="btn" onClick={() => setHasMoney(!hasMoney)}>
          {hasMoney ? "I overspent" : "I still have money in hand"}
        </button>
      )}
    </>
  );
  /** Step 3's split of what is in hand: savings, things picked, the new cycle. */
  const splitSlip = (
    <div className="tuck slip stack">
      <label className="field">
        To savings ({cur})
        <input
          value={toSavingsText}
          inputMode="decimal"
          autoComplete="off"
          placeholder="0"
          onChange={(e) => typed(e.target.value) && setToSavingsText(e.target.value)}
        />
      </label>
      {has("close.to_savings") && <p className="tiny bad">At most {money(Math.max(0, kept))}.</p>}
      <LeftoverParts {...partProps(cur, kept - Math.max(0, closeInput.toSavingsMinor))} />
      {has("close.sent") && (
        <p className="tiny bad">
          More than the leftover: at most {money(Math.max(0, kept - Math.max(0, closeInput.toSavingsMinor)))}{" "}
          in all.
        </p>
      )}
      <div className="li wrap">
        <span className="grow">To the new cycle</span>
        <b className="lg" data-testid="leftover-to-cycle">
          <Money>{money(Math.max(0, kept - Math.max(0, closeInput.toSavingsMinor) - sentIn(cur)))}</Money>
        </b>
      </div>
    </div>
  );

  const fromLast = brought.amountMinor - brought.toSavingsMinor;
  const potsTotal = inSpending(
    input.pots.map((p) => ({ currency: p.currency, minor: Math.max(0, p.amountMinor) })),
  );

  return (
    <>
      <div className="row">
        <BackLink parent="Plan" />
      </div>
      <p className="tiny mute">
        Salary day · step {at + 1} of {STEPS.length}
      </p>
      <StepsDone at={at + 1} of={STEPS.length} />
      <h1>{step === 6 && two ? "Next salary day and rate" : TITLES[step]}</h1>

      {step === 1 && (
        <Envelope
          paper="plum"
          size="hero"
          className="step-hero"
          note={
            <label className="field">
              Salary ({data.settings.salaryCurrency})
              <SumInput
                value={salaryText}
                onChange={(e) => typedSalary(e.target.value) && setSalaryText(e.target.value)}
              />
            </label>
          }
        >
          <label className="field">
            Date received
            <input
              type="date"
              value={receivedOn}
              min={data.cycle.startedOn}
              max={today}
              onChange={(e) => setReceivedOn(e.target.value)}
            />
            <span className="tiny mute">
              {receivedOn === today ? "Today" : dayLabel(receivedOn)}. The new cycle starts on this day; the
              one from {dayLabel(data.cycle.startedOn, false)} ends and is locked.
            </span>
          </label>
          {has("received_on") && (
            <p className="tiny bad">Pick a day from {dayLabel(data.cycle.startedOn)} up to today.</p>
          )}
          <PlaceChoice label="Received in" choice={salaryPlace} />
        </Envelope>
      )}

      {step === 3 && !appOverspent && (
        <section aria-label="Leftover">
          <Envelope
            paper="plum"
            size="hero"
            className="step-hero"
            note={
              <>
                <div className="li">
                  <span className="grow">Free money left</span>
                  <b>{money(leftover.freeMinor)}</b>
                </div>
                <div className="li">
                  <span className="grow">Left in pots</span>
                  <b>{money(leftover.potsMinor)}</b>
                </div>
                {leftover.droppedMinor > 0 && (
                  <div className="li">
                    <span className="grow">Bills dropped</span>
                    <b>{money(leftover.droppedMinor)}</b>
                  </div>
                )}
                <div className="li total">
                  <span>Leftover</span>
                  <Sum data-testid="leftover">{money(leftover.leftoverMinor)}</Sum>
                </div>
                {leftover.fromSalaryMinor > 0 && (
                  <p className="tiny mute" data-testid="covered-from-salary">
                    Includes {money(leftover.fromSalaryMinor)} from your {salaryCur} at the reserve rate, for{" "}
                    {cur} bills paid before changing dollars.
                  </p>
                )}
              </>
            }
          >
            {inHandField}
          </Envelope>
          {!overspent && splitSlip}
        </section>
      )}

      {step === 3 && salaryLeftover !== null && (
        <section className="card stack" aria-label={`${salaryCur} leftover`}>
          <div className="li wrap">
            <span className="grow">{salaryCur} not changed yet</span>
            <b className="lg" data-testid="salary-leftover">
              <Money>{formatMoney(salaryLeftover, salaryCur)}</Money>
            </b>
          </div>
          {dollarsToSplit ? (
            <>
              <label className="field">
                {salaryAsksOver ? "Actually overspent by" : "Actually have in hand"} ({salaryCur})
                <input
                  value={salaryInHandText}
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder={salaryAsksOver ? "" : toText(salaryLeftover, salaryCur)}
                  onChange={(e) =>
                    typedSalary(e.target.value) &&
                    setSalaryInHandEdit({ text: e.target.value, over: salaryAsksOver })
                  }
                />
                {salaryInHandTyped === null &&
                  salaryInHandStart !== null &&
                  placesSalary?.differenceMinor && (
                    <span className="tiny mute block" data-testid="salary-in-hand-from-places">
                      {placesStartNote(placesSalary.differenceMinor, salaryCur)}
                    </span>
                  )}
              </label>
              {has("close.salary_in_hand") && <p className="tiny bad">Type a plain amount.</p>}
              {salaryOverspent && (
                <OverspendPick
                  label={`${salaryCur} overspend`}
                  picked={salaryOverspend}
                  pick={setSalaryOverspend}
                  gapMinor={salaryIgnoredGap}
                  currency={salaryCur}
                />
              )}
              {salaryReallyOver && (
                <button type="button" className="btn" onClick={() => setHasSalaryMoney(!hasSalaryMoney)}>
                  {hasSalaryMoney ? "I overspent" : "I still have money in hand"}
                </button>
              )}
              {!salaryOverspent && (
                <>
                  <label className="field">
                    To {salaryCur} savings
                    <input
                      value={salaryToSavingsText}
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="0"
                      onChange={(e) => typedSalary(e.target.value) && setSalaryToSavingsText(e.target.value)}
                    />
                  </label>
                  {has("close.salary_to_savings") && (
                    <p className="tiny bad">At most {formatMoney(Math.max(0, salaryKept), salaryCur)}.</p>
                  )}
                  <LeftoverParts
                    {...partProps(salaryCur, salaryKept - Math.max(0, closeInput.salaryToSavingsMinor ?? 0))}
                  />
                  {has("close.salary_sent") && (
                    <p className="tiny bad">
                      More than the leftover: at most{" "}
                      {formatMoney(
                        Math.max(0, salaryKept - Math.max(0, closeInput.salaryToSavingsMinor ?? 0)),
                        salaryCur,
                      )}{" "}
                      in all.
                    </p>
                  )}
                  <div className="li wrap">
                    <span className="grow">Carried over, not changed</span>
                    <b className="lg" data-testid="salary-leftover-to-cycle">
                      <Money>
                        {formatMoney(
                          Math.max(
                            0,
                            salaryKept -
                              Math.max(0, closeInput.salaryToSavingsMinor ?? 0) -
                              sentIn(salaryCur),
                          ),
                          salaryCur,
                        )}
                      </Money>
                    </b>
                  </div>
                </>
              )}
            </>
          ) : (
            salaryLeftover < 0 && (
              <p className="tiny mute">
                {salaryCur} bills went past your {salaryCur}: carried to the new cycle.
              </p>
            )
          )}
        </section>
      )}

      {step === 3 && appOverspent && (
        <section aria-label="Overspend">
          <Envelope
            paper="plum"
            size="hero"
            className="step-hero"
            note={
              <p className="over">
                You spent <b data-testid="overspend">{money(-leftover.leftoverMinor)}</b> more than your free
                money last cycle.
              </p>
            }
          >
            {inHandField}
          </Envelope>
          {!overspent && splitSlip}
        </section>
      )}

      {step === 2 && (
        <>
          <p className="mute">
            {unpaid.length === 0
              ? "Nothing left unpaid."
              : "For each one: paid it, carry it to the new cycle (shown as late), or drop it."}
          </p>
          {unpaid.map((k) => {
            const rest = stillToPayMinor(k);
            const pick = choices[k.id]?.choice;
            return (
              <section key={k.id} className="step-slip" aria-label={k.name}>
                <DayFlap day={k.dueOn} paper={paperOf(k.name)}>
                  <div className="flap-line">
                    <span className="grow">
                      <b>{k.name}</b>
                      <span className="tiny mute block">Due {dayLabel(k.dueOn)}</span>
                    </span>
                    <b>
                      <Money>{formatMoney(rest, k.currency)}</Money>
                    </b>
                  </div>
                </DayFlap>
                <div className="card stack">
                  <div className="row wrap" role="radiogroup" aria-label={`What happened to ${k.name}`}>
                    {CHOICES.map((c) => (
                      <button
                        key={c.choice}
                        type="button"
                        role="radio"
                        aria-checked={pick === c.choice}
                        className={pick === c.choice ? "btn pri grow" : "btn grow"}
                        onClick={() =>
                          setChoices((cs) => ({
                            ...cs,
                            [k.id]: { choice: c.choice, newId: cs[k.id]?.newId ?? newId() },
                          }))
                        }
                      >
                        {c.label}
                      </button>
                    ))}
                  </div>
                  {pick === "paid" && rest > 0 && paidChoices(k).length > 0 && (
                    <label className="field">
                      Paid from
                      <select
                        value={paidPlace(k) ?? ""}
                        onChange={(e) => setPaidPlaces((ps) => ({ ...ps, [k.id]: e.target.value || null }))}
                      >
                        {paidChoices(k).map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                        <option value="">No place</option>
                      </select>
                    </label>
                  )}
                  {pick === "drop" && rest > 0 && (
                    <p className="tiny mute">
                      {formatMoney(rest, k.currency)} joins the leftover (next step).
                    </p>
                  )}
                </div>
              </section>
            );
          })}
        </>
      )}

      {step === 4 && rows && (
        <>
          <p className="mute">Filled from your Every cycle list. Change any, remove any, or add more.</p>
          {rows.length === 0 && <p className="env-none">Nothing to fill in yet.</p>}
          <CommitmentsStep
            rows={rows}
            setRows={(f) => setRows((rs) => f(rs ?? []))}
            currencies={currencyList}
            startedOn={receivedOn}
            expected={expected}
            has={has}
            extraOf={(r) => extraWords(extraFor(r), r.currency)}
            onRemove={(r) => {
              if (r.recurringId && !r.everyCycle)
                setStopRepeating((ids) => [...ids, r.recurringId as string]);
            }}
          />
        </>
      )}

      {step === 5 && (
        <PotsStep
          pots={pots}
          setPots={setPots}
          currencies={currencyList}
          has={has}
          extraOf={(p) => extraWords(potExtra(p), p.currency)}
        />
      )}

      {step === 6 && (
        <section className="step-slip">
          <DayFlap day={expected} paper="plum">
            <label className="field">
              Expected next salary day
              <input
                type="date"
                value={expected}
                min={addDays(today, 1)}
                onChange={(e) => setExpected(e.target.value)}
              />
              <span className="tiny mute">{dayLabel(expected)} · suggested from your usual pay day.</span>
            </label>
            {has("expected_salary_on") && <p className="tiny bad">Pick a day after today.</p>}
          </DayFlap>
          {two && (
            <div className="card">
              <label className="field">
                Counting rate ({cur} for 1 {salaryCur})
                <input
                  inputMode="decimal"
                  autoComplete="off"
                  value={rateText}
                  onChange={(e) => setRateText(e.target.value)}
                />
                <span className="tiny mute">
                  {salaryCur} not changed yet count toward free money at this rate, and {cur} bills are
                  reserved from them at it this cycle. Your last one by default.
                </span>
                {rateBad && <span className="tiny bad">Type a plain rate above zero, like 302.50.</span>}
              </label>
            </div>
          )}
        </section>
      )}

      {step === 7 && (
        <>
          <section aria-label="Summary">
            <Envelope
              paper="plum"
              size="hero"
              className="step-hero"
              note={
                <>
                  <div className="li">
                    <span className="grow">Salary</span>
                    <b>{formatMoney(input.salaryMinor, salaryCur)}</b>
                  </div>
                  {fromLast !== 0 && (
                    <div className="li">
                      <span className="grow">From last cycle</span>
                      <b data-testid="salary-day-from-last">{money(fromLast)}</b>
                    </div>
                  )}
                  {goalSends.map((s) => (
                    <div key={s.key} className="li" data-testid="salary-day-goal-send">
                      <span className="grow">Sent to {s.name}</span>
                      <b>−{formatMoney(s.amountMinor, s.currency)}</b>
                    </div>
                  ))}
                  <div className="li">
                    <span className="grow">Commitments set aside</span>
                    <b>{money(setAside)}</b>
                  </div>
                  <div className="li">
                    <span className="grow">Pots</span>
                    <b>{money(potsTotal)}</b>
                  </div>
                  <div className="li total">
                    <span>Free money</span>
                    <Sum data-testid="salary-day-free">{money(view.today.freeMinor)}</Sum>
                  </div>
                </>
              }
            >
              <div className="li">
                <span className="grow">Days to salary</span>
                <b>{view.today.daysLeft}</b>
              </div>
              <div className="li">
                <span className="grow">Daily allowance</span>
                <b data-testid="salary-day-allowance">{money(view.today.allowanceMinor)}</b>
              </div>
              <div className="li">
                <span className="grow">Verdict</span>
                <VerdictChip verdict={view.today.verdict} currency={cur} />
              </div>
            </Envelope>
          </section>
          {view.gapMinor > 0 && (
            <p className="error" role="alert" data-testid="salary-day-gap">
              Set-asides are {money(view.gapMinor)} more than the salary. Lower a commitment or a pot, or take
              money out of savings.
            </p>
          )}
          {problems.length > 0 && (
            <p className="tiny bad">Something earlier needs fixing; go back and check.</p>
          )}
          {failed && <p className="error">Not saved. Check the connection and try again.</p>}
        </>
      )}

      <div className="row">
        {at > 0 && (
          <button type="button" className="btn" onClick={back} disabled={busy}>
            Back
          </button>
        )}
        {step === 7 ? (
          <button
            type="button"
            className="btn pri grow"
            onClick={start}
            disabled={busy || problems.length > 0}
          >
            Start new cycle
          </button>
        ) : (
          <button
            type="button"
            className="btn pri grow"
            onClick={next}
            disabled={
              (step === 1 && (input.salaryMinor <= 0 || has("salary") || has("received_on"))) ||
              (step === 2 && has("close.unpaid")) ||
              (step === 3 &&
                (has("close.in_hand") ||
                  has("close.to_savings") ||
                  has("close.overspend") ||
                  has("close.sent") ||
                  has("goal_send") ||
                  has("close.salary_"))) ||
              (step === 4 && has("commitment.")) ||
              (step === 5 && has("pot.")) ||
              (step === 6 && (has("expected_salary_on") || has("counting_rate")))
            }
          >
            Next
          </button>
        )}
      </div>
    </>
  );
}
