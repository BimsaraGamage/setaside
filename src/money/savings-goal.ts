import { type Currencies, isUsersCurrency, type Minor, unitMinor } from "./amount";
import { NAME_MAX } from "./commitment";
import { type Day, isDay, suggestSalaryDay } from "./days";
import type { SalaryDayDraft } from "./salary-day";

/**
 * A savings goal (spec 5, SAB-67): something to save up for by a day ("Trip to
 * Japan, Rs 600,000 by 1 Jun 2027"). Each cycle it makes one **goal share**: a
 * Savings commitment linked to it, moved into savings like any set-aside. Goals
 * belong to no cycle (like places): changing one never touches Undo salary day.
 */
export interface SavingsGoalEntry {
  id: string;
  name: string;
  /** One of the user's two, fixed once made. */
  currency: string;
  targetMinor: Minor;
  byOn: Day;
  /** "Already saved for it": a part of the savings total when it was made; takes no money. */
  startMinor: Minor;
  /** Stop this goal: no more shares. */
  stopped: boolean;
  /** What payments on its shares cover and free money sent to it (SAB-128), all cycles. */
  movedMinor: Minor;
  /** What take-outs from it took (SAB-69), all cycles; none: 0. */
  takenOutMinor?: Minor;
  /** What goal spends from it spent (SAB-75), all cycles; none: 0. Still counts as saved toward it. */
  spentMinor?: Minor;
  /** What it was lowered by, because savings held less than it showed (SAB-133), all cycles; none: 0. */
  loweredMinor?: Minor;
  /** How many shares it has had, all cycles (none yet: it starts on the next salary day). */
  shareCount: number;
}

export interface SavingsGoalInput {
  name: string;
  currency: string;
  targetMinor: number;
  byOn: string;
  startMinor: number;
}

export type SavingsGoalProblem = "name" | "currency" | "target" | "by_on" | "start";

const whole = (n: number) => Number.isSafeInteger(n) && n > 0;

/**
 * Checks a new or changed goal (spec 5): a name, one of the user's currencies, a
 * target above zero, a by date after today (a changed goal may keep its own), and
 * already saved from zero up to `savingsMinor`, the savings it may take
 * (`goalStartMaxMinor`: what is in no goal), and the target.
 */
export function checkSavingsGoal(
  input: SavingsGoalInput,
  ctx: Currencies & { today: Day; savingsMinor: Minor; keepByOn?: Day },
): SavingsGoalProblem[] {
  const out: SavingsGoalProblem[] = [];
  const name = input.name.trim();
  if (!name || name.length > NAME_MAX) out.push("name");
  if (!isUsersCurrency(input.currency, ctx)) out.push("currency");
  const targetOk = whole(input.targetMinor);
  if (!targetOk) out.push("target");
  if (!isDay(input.byOn) || (input.byOn <= ctx.today && input.byOn !== ctx.keepByOn)) out.push("by_on");
  const s = input.startMinor;
  if (!Number.isSafeInteger(s) || s < 0 || s > ctx.savingsMinor || (targetOk && s > input.targetMinor)) {
    out.push("start");
  }
  return out;
}

type Saved = Pick<SavingsGoalEntry, "startMinor" | "movedMinor" | "takenOutMinor" | "loweredMinor">;
type Spent = Saved & Pick<SavingsGoalEntry, "spentMinor">;

/**
 * Saved toward a goal (spec 5): already saved + what its shares' moves cover −
 * what take-outs from it took (SAB-69) − what it was lowered by, money no longer
 * in savings (SAB-133). Goal spends (SAB-75) leave it as it is:
 * spending on the goal is the goal doing its job, so progress, Reached and the
 * fair share never ask to save it again.
 */
export function goalSavedMinor(g: Saved): Minor {
  return g.startMinor + g.movedMinor - (g.takenOutMinor ?? 0) - (g.loweredMinor ?? 0);
}

/** What is still to save for a goal; never below zero. */
export function goalLeftMinor(g: Saved & Pick<SavingsGoalEntry, "targetMinor">): Minor {
  return Math.max(0, g.targetMinor - goalSavedMinor(g));
}

/**
 * **Left** in a goal (spec 5, SAB-75): saved toward it − what goal spends from it
 * spent; what can still be spent from it or taken out of it. Never below zero.
 */
export function goalUnspentMinor(g: Spent): Minor {
  return Math.max(0, goalSavedMinor(g) - (g.spentMinor ?? 0));
}

type Held = Spent & Pick<SavingsGoalEntry, "currency">;

/**
 * Savings in no goal in one currency (spec 5, SAB-133): the savings total less
 * what is left in every goal, stopped ones too. Below zero the goals show more
 * than savings hold.
 */
export function savingsInNoGoalMinor(goals: Held[], currency: string, totalMinor: Minor): Minor {
  let minor = totalMinor;
  for (const g of goals) if (g.currency === currency) minor -= goalUnspentMinor(g);
  return minor;
}

/** How much more a currency's goals show than its savings hold (SAB-133); 0: they are right. */
export function goalsOverMinor(goals: Held[], currency: string, totalMinor: Minor): Minor {
  return Math.max(0, -savingsInNoGoalMinor(goals, currency, Math.max(0, totalMinor)));
}

/** What the fix takes off one goal when its currency's goals show `overMinor` too much: at most what is left in it. */
export const goalLowerMinor = (g: Spent, overMinor: Minor): Minor => Math.min(goalUnspentMinor(g), overMinor);

/**
 * The most a goal's Already saved can be (spec 5, SAB-134): what is in no goal
 * now, plus its own Already saved when it is changed (`old`), so one rupee is
 * never in two goals. An unchanged one always fits, also when the goals already
 * show more than savings hold.
 */
export function goalStartMaxMinor(
  goals: Held[],
  currency: string,
  totalMinor: Minor,
  old?: Pick<SavingsGoalEntry, "startMinor">,
): Minor {
  return (old?.startMinor ?? 0) + Math.max(0, savingsInNoGoalMinor(goals, currency, totalMinor));
}

/** The part of money out of savings that is a goal's (SAB-134): the goal and how much it goes down by. */
export interface FromGoal {
  goalId: string;
  amountMinor: Minor;
}

/**
 * How much of money out of savings must be a goal's (spec 5, SAB-134): what is
 * past the savings in no goal. 0: no goal is asked for.
 */
export function goalRestMinor(
  goals: Held[],
  currency: string,
  a: { amountMinor: Minor; totalMinor: Minor },
): Minor {
  return Math.max(0, a.amountMinor - Math.max(0, savingsInNoGoalMinor(goals, currency, a.totalMinor)));
}

/**
 * The most money out of savings one go can take (SAB-134): all that is in no goal
 * and all that is left in the fullest goal; past it, it takes two goes.
 */
export function mostInOneGoMinor(goals: Held[], currency: string, totalMinor: Minor): Minor {
  const most = Math.max(0, ...goals.filter((g) => g.currency === currency).map(goalUnspentMinor));
  return Math.min(totalMinor, Math.max(0, savingsInNoGoalMinor(goals, currency, totalMinor)) + most);
}

export type FromGoalProblem = "goal" | "goal_too_much" | "in_goals";

/**
 * Checks which goal money out of savings comes from (spec 5, SAB-134), for a take-out,
 * a prepayment and an extra payment on a plan: `from` is a goal in that currency, at
 * most what is left in it and at most the amount; the rest is at most what is in no
 * goal (`in_goals`), so the goals never hold more than savings do. More than the whole
 * total is the savings check's to refuse, not this one's.
 */
export function checkFromGoal(
  input: { currency: string; amountMinor: number; from?: FromGoal | null },
  goals: (Held & { id: string })[],
  totalMinor: Minor,
): FromGoalProblem[] {
  const { from } = input;
  if (from) {
    const g = goals.find((x) => x.id === from.goalId);
    if (!g || g.currency !== input.currency) return ["goal"];
    // An amount that is none is the other checks' to refuse.
    if (!whole(input.amountMinor)) return [];
    if (!whole(from.amountMinor) || from.amountMinor > Math.min(input.amountMinor, goalUnspentMinor(g))) {
      return ["goal_too_much"];
    }
  }
  if (input.amountMinor > totalMinor) return [];
  const rest = goalRestMinor(goals, input.currency, { amountMinor: input.amountMinor, totalMinor });
  return (from?.amountMinor ?? 0) < rest ? ["in_goals"] : [];
}

/**
 * What an undo, an edit or a delete does to savings (SAB-135), signed: `amountMinor`
 * to the currency's total, and `goal` to the goal the money was put in, if any.
 */
export interface SavingsChange {
  currency: string;
  amountMinor: Minor;
  goal?: FromGoal | null;
}

/** What to ask first (SAB-135): `needMinor` of the money gone is counted in these goals, fullest first. */
export interface GoalsAsk {
  currency: string;
  needMinor: Minor;
  goals: { id: string; leftMinor: Minor }[];
}

/**
 * Money put in a goal that can't be taken back (spec 5, SAB-138): `usedMinor` of it was spent
 * from the goal, or taken out of it, since. That has to be undone first, or the goal would
 * stand on nothing and the missing money would come off the other goals.
 */
export interface GoalUsed {
  goalId: string;
  currency: string;
  usedMinor: Minor;
  how: "spent" | "taken_out" | "both";
}

/** The first goal whose own money a change takes back after it was used, if any (SAB-138). */
function goalUsedOf(
  goals: (Held & { id: string })[],
  after: (Held & { id: string })[],
): GoalUsed | undefined {
  // What a goal was lowered by left savings another way: that part is asked about, not refused.
  const short = (g: Spent) =>
    Math.max(0, (g.takenOutMinor ?? 0) + (g.spentMinor ?? 0) - g.startMinor - g.movedMinor);
  for (const [i, g] of after.entries()) {
    const usedMinor = short(g) - short(goals[i] ?? g);
    if (usedMinor <= 0) continue;
    const how = !g.takenOutMinor ? "spent" : !g.spentMinor ? "taken_out" : "both";
    return { goalId: g.id, currency: g.currency, usedMinor, how };
  }
}

/**
 * An undo, an edit or a delete that takes money out of savings (spec 5, SAB-135):
 * `used` when it takes back a goal's own money after that was spent (SAB-138); else
 * `ask` when the goals would then hold more than savings, by more than they do now, and
 * `lower` does not take exactly that off them. With no ask, `lower` is what to write; for
 * a currency with nothing to ask, what was sent is left out.
 */
export function checkGoalsKept<L extends FromGoal>(
  goals: (Held & { id: string })[],
  changes: SavingsChange[],
  totalOf: (currency: string) => Minor,
  lower: L[] = [],
):
  | { used: GoalUsed; ask?: undefined; lower?: undefined }
  | { ask: GoalsAsk; used?: undefined; lower?: undefined }
  | { lower: L[]; used?: undefined; ask?: undefined } {
  const after = goals.map((g) => {
    const own = changes.filter((c) => c.goal?.goalId === g.id);
    return { ...g, movedMinor: own.reduce((sum, c) => sum + (c.goal?.amountMinor ?? 0), g.movedMinor) };
  });
  const used = goalUsedOf(goals, after);
  if (used) return { used };
  const write: L[] = [];
  for (const currency of new Set(changes.map((c) => c.currency))) {
    const total = totalOf(currency);
    const change = changes.reduce((sum, c) => sum + (c.currency === currency ? c.amountMinor : 0), 0);
    const needMinor =
      goalsOverMinor(after, currency, total + change) - goalsOverMinor(goals, currency, total);
    if (needMinor <= 0) continue;
    const held = after
      .filter((g) => g.currency === currency && goalUnspentMinor(g) > 0)
      .map((g) => ({ id: g.id, leftMinor: goalUnspentMinor(g) }))
      .sort((a, b) => b.leftMinor - a.leftMinor);
    const parts = lower.filter((l) => held.some((g) => g.id === l.goalId));
    const fits =
      new Set(parts.map((l) => l.goalId)).size === parts.length &&
      parts.every((l) => {
        const leftMinor = held.find((g) => g.id === l.goalId)?.leftMinor ?? 0;
        return whole(l.amountMinor) && l.amountMinor <= leftMinor;
      }) &&
      parts.reduce((sum, l) => sum + l.amountMinor, 0) === needMinor;
    if (!fits) return { ask: { currency, needMinor, goals: held } };
    write.push(...parts);
  }
  return { lower: write };
}

/** The goals that can give all of it alone (SAB-135): one is named at once, several are picked from. */
export const goalsCanGive = <G extends { leftMinor: Minor }>(ask: { needMinor: Minor; goals: G[] }): G[] =>
  ask.goals.filter((g) => g.leftMinor >= ask.needMinor);

/** What comes off which goal (SAB-135): all off the picked one when it can; else the fullest first until it is covered. */
export function lowerFor(ask: Pick<GoalsAsk, "needMinor" | "goals">, pickedId?: string): FromGoal[] {
  const can = goalsCanGive(ask);
  const one = can.find((g) => g.id === pickedId) ?? can[0];
  if (one) return [{ goalId: one.id, amountMinor: ask.needMinor }];
  let need = ask.needMinor;
  const lower: FromGoal[] = [];
  for (const g of [...ask.goals].sort((a, b) => b.leftMinor - a.leftMinor)) {
    const amountMinor = Math.min(g.leftMinor, need);
    if (amountMinor > 0) lower.push({ goalId: g.id, amountMinor });
    need -= amountMinor;
  }
  return lower;
}

export type GoalTakeOutProblem = "goal" | "goal_too_much";

/**
 * Checks Take out of savings "from a goal" (spec 5, SAB-67 pick 9): a goal in the
 * take-out's currency, and at most what is left in it (saved toward it less goal
 * spends, SAB-75). The savings total check (`checkSavingsMove`) still applies.
 */
export function checkGoalTakeOut(
  input: { currency: string; amountMinor: number },
  g: Spent & Pick<SavingsGoalEntry, "currency">,
): GoalTakeOutProblem[] {
  if (input.currency !== g.currency) return ["goal"];
  return input.amountMinor > goalUnspentMinor(g) ? ["goal_too_much"] : [];
}

/** The longest note on a goal spend ("Flights"). */
export const GOAL_SPEND_NOTE_MAX = 80;

export type GoalSpendProblem = "goal" | "amount" | "note" | "goal_too_much" | "too_much";

/**
 * Checks Spend from this goal (spec 5, SAB-75): the goal's currency, an amount
 * above zero, a note, at most what is left in the goal and at most the savings
 * total in that currency (`totalMinor`). Past that it is a normal spend.
 */
export function checkGoalSpend(
  input: { currency: string; amountMinor: number; note: string },
  g: Spent & Pick<SavingsGoalEntry, "currency">,
  totalMinor: Minor,
): GoalSpendProblem[] {
  const out: GoalSpendProblem[] = [];
  if (input.currency !== g.currency) out.push("goal");
  const amountOk = Number.isSafeInteger(input.amountMinor) && input.amountMinor > 0;
  if (!amountOk) out.push("amount");
  const note = input.note.trim();
  if (!note || note.length > GOAL_SPEND_NOTE_MAX) out.push("note");
  if (amountOk && input.amountMinor > goalUnspentMinor(g)) out.push("goal_too_much");
  if (amountOk && input.amountMinor > totalMinor) out.push("too_much");
  return out;
}

/**
 * The cycle a share is counted for: its first day, the usual pay day and, when
 * known, its expected next salary day (salary day's step 6, or the current
 * cycle's), which an early salary or a moved day puts off the usual pay day.
 */
export type GoalCycleAt = { startedOn: Day; usualPayDay: number; nextSalaryOn?: Day };

/**
 * Shares left (spec 5): the cycle starting on `startedOn` plus each usual pay day
 * after it and before the by date (money is set aside on salary days; one landing
 * on the by date is too late). At least 1, so a passed date asks for all that is left.
 */
export function goalSharesLeft(a: GoalCycleAt & { byOn: Day }): number {
  let n = 1;
  // The cycle's own next salary day when known (SAB-87): an early salary's
  // start is before the pay day it covered, which is no further share.
  let day = a.nextSalaryOn ?? suggestSalaryDay(a.startedOn, a.usualPayDay);
  // 50 years of pay days at most.
  for (let i = 0; i < 600 && day < a.byOn; i++) {
    n++;
    day = suggestSalaryDay(day, a.usualPayDay);
  }
  return n;
}

/**
 * The fair share a cycle starting on `startedOn` sets aside (spec 5): (target −
 * saved toward it − `plannedMinor`, still to pay on its shares already in that
 * cycle) ÷ shares left, rounded up to a whole unit of the currency; the last
 * share only what is left. 0 once nothing is left.
 */
export function fairShareMinor(
  g: Saved & Pick<SavingsGoalEntry, "currency" | "targetMinor" | "byOn">,
  a: GoalCycleAt & { plannedMinor?: Minor },
): Minor {
  const left = goalLeftMinor(g) - (a.plannedMinor ?? 0);
  if (left <= 0) return 0;
  const n = goalSharesLeft({ ...a, byOn: g.byOn });
  const unit = unitMinor(g.currency);
  return Math.min(left, Math.ceil(left / n / unit) * unit);
}

/**
 * The share the next salary day will ask for (SAB-133 shows it before a goal is
 * lowered): `stillMinor`, still to pay on its shares now, counts as moved by then.
 * 0 when stopped or nothing is left to save.
 */
export function nextGoalShareMinor(
  g: SavingsGoalEntry,
  a: { startedOn: Day; usualPayDay: number; stillMinor?: Minor },
): Minor {
  if (g.stopped) return 0;
  return fairShareMinor({ ...g, movedMinor: g.movedMinor + (a.stillMinor ?? 0) }, a);
}

/** A live goal makes shares: not stopped and not reached. */
export const goalLive = (g: SavingsGoalEntry) => !g.stopped && goalLeftMinor(g) > 0;

/**
 * Salary day's goal shares (spec 6 step 4): one Savings row per live goal, due
 * on the new cycle's first day, at its fair share; never Every cycle. `paid` is
 * what step 2 paid on its shares (by goal id), `planned` what the new cycle
 * already has for it (a share carried on).
 */
export function goalDrafts(
  list: SavingsGoalEntry[],
  at: GoalCycleAt,
  more: { planned?: Record<string, Minor>; paid?: Record<string, Minor> } = {},
): (SalaryDayDraft & { goalId: string })[] {
  return list.flatMap((g) => {
    if (g.stopped) return [];
    const plannedMinor = fairShareMinor(
      { ...g, movedMinor: g.movedMinor + (more.paid?.[g.id] ?? 0) },
      { ...at, plannedMinor: more.planned?.[g.id] ?? 0 },
    );
    if (plannedMinor <= 0) return [];
    return [
      {
        goalId: g.id,
        recurringId: null,
        carriedFromId: null,
        name: g.name,
        kind: "savings" as const,
        currency: g.currency,
        plannedMinor,
        dueOn: at.startedOn,
        everyCycle: false,
      },
    ];
  });
}

/** One of a goal's shares in the current cycle, as its status needs it. */
export interface GoalShareNow {
  plannedMinor: Minor;
  /** What its payments cover. */
  coveredMinor: Minor;
  /** Open: what is still to pay counts toward this cycle's share. */
  open: boolean;
}

/** A goal's one status line (spec 10, SAB-67 pick 10). */
export type GoalStatus =
  | { kind: "on_plan"; shareMinor: Minor; cyclesLeft: number }
  | { kind: "behind"; shortMinor: Minor }
  | { kind: "starts"; shareMinor: Minor }
  | { kind: "passed"; leftMinor: Minor }
  | { kind: "reached" }
  | { kind: "stopped" };

/**
 * A goal's status (spec 10): Reached; Stopped; By date passed with what is left;
 * no share yet (made with 0 this cycle): it starts on the next salary day with
 * that share; else this cycle's share (planned, or moved if more, finished ones
 * at what was moved) against the fair share counted from the cycle's start: at
 * it, "Rs X a cycle · N cycles left", below it Behind by the gap. No separate
 * on-track maths: the fair share is the plan. A take-out this cycle
 * (`takenOutNowMinor`) is not in that start, so it never makes this cycle Behind:
 * the next salary day's share grows instead (SAB-69). Free money sent to it this
 * cycle (`sentNowMinor`, SAB-128) counts with this cycle's share. Lowered this
 * cycle (`loweredNowMinor`, SAB-133): as a take-out, only the next share grows.
 */
export function goalStatus(
  g: SavingsGoalEntry,
  sharesNow: GoalShareNow[],
  cycle: GoalCycleAt & {
    today: Day;
    takenOutNowMinor?: Minor;
    sentNowMinor?: Minor;
    loweredNowMinor?: Minor;
  },
): GoalStatus {
  const left = goalLeftMinor(g);
  if (left <= 0) return { kind: "reached" };
  if (g.stopped) return { kind: "stopped" };
  if (cycle.today > g.byOn) return { kind: "passed", leftMinor: left };
  if (g.shareCount === 0) {
    const next = cycle.nextSalaryOn ?? suggestSalaryDay(cycle.today, cycle.usualPayDay);
    return {
      kind: "starts",
      shareMinor: fairShareMinor(g, { startedOn: next, usualPayDay: cycle.usualPayDay }),
    };
  }
  let movedNow = cycle.sentNowMinor ?? 0;
  let shareNow = movedNow;
  for (const s of sharesNow) {
    movedNow += s.coveredMinor;
    shareNow += s.open ? Math.max(s.plannedMinor, s.coveredMinor) : s.coveredMinor;
  }
  const at = { startedOn: cycle.startedOn, usualPayDay: cycle.usualPayDay, nextSalaryOn: cycle.nextSalaryOn };
  const fair = fairShareMinor(
    {
      ...g,
      movedMinor: g.movedMinor - movedNow,
      takenOutMinor: (g.takenOutMinor ?? 0) - (cycle.takenOutNowMinor ?? 0),
      loweredMinor: (g.loweredMinor ?? 0) - (cycle.loweredNowMinor ?? 0),
    },
    at,
  );
  if (shareNow < fair) return { kind: "behind", shortMinor: fair - shareNow };
  return { kind: "on_plan", shareMinor: fair, cyclesLeft: goalSharesLeft({ byOn: g.byOn, ...at }) };
}
