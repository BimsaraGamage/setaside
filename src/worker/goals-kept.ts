import type { FromGoal, GoalsAsk, GoalUsed, SavingsChange } from "../money";
import { checkGoalsKept, savingsTotal } from "../money";
import { goalLowered } from "./db/schema";
import { SAVINGS_READS, type SavingsReadRows, savingsLinesFrom } from "./savings";
import { GOALS_SAVED, type GoalsSavedRow, goalsSavedOf } from "./savings-goals";
import type { SignedIn } from "./user-check";
import { readForWrite } from "./write-read";

/** The answer (409) when goals count on money that goes: what the phone asks with (SAB-135). */
export interface InGoals {
  error: "in_goals";
  currency: string;
  needMinor: number;
  goals: (GoalsAsk["goals"][number] & { name: string })[];
}

/** The answer (409) when a goal's own money was spent since: undo that first (SAB-138). */
export interface GoalUsedFirst extends GoalUsed {
  error: "goal_used";
  name: string;
}

/**
 * The check of every undo, edit and delete that takes money out of savings (spec 5,
 * SAB-135): `refused` when the goals would then hold more than savings and `lower`
 * does not take just that off them, or when it takes back a goal's own money after that
 * was spent (SAB-138); else the `writes` that lower them, for the same
 * batch as the change, and their ids (`lowered`), which `DELETE /goal-lowered/:id`
 * undoes. A change that takes nothing out of savings costs no read.
 */
export async function goalsKept(c: { var: SignedIn["Variables"] }, all: SavingsChange[], lower?: FromGoal[]) {
  const { db, userId } = c.var;
  // Money that goes, or that goes back to a goal while savings are below zero.
  const changes = all.filter((x) => x.amountMinor < 0 || (x.goal?.amountMinor ?? 0) > 0);
  if (!changes.length) return { writes: [], lowered: [] as string[] };
  const { now, saved, ...r } = await readForWrite<SavingsReadRows & { saved: GoalsSavedRow[] }>(c, {
    ...SAVINGS_READS,
    saved: [GOALS_SAVED],
  });
  // No goals, nothing to hold: most users' every undo.
  if (!now || !saved.length) return { writes: [], lowered: [] as string[] };
  const lines = savingsLinesFrom(r as SavingsReadRows, now.settings.spendingCurrency);
  const found = checkGoalsKept(goalsSavedOf(saved), all, (cur) => savingsTotal(lines, cur), lower);
  const nameOf = (id: string) => saved.find((s) => s.id === id)?.name ?? "";
  if (found.used) {
    const { used } = found;
    return { refused: { error: "goal_used", ...used, name: nameOf(used.goalId) } satisfies GoalUsedFirst };
  }
  if (found.ask) {
    const goals = found.ask.goals.map((g) => ({ ...g, name: nameOf(g.id) }));
    return { refused: { error: "in_goals", ...found.ask, goals } satisfies InGoals };
  }
  const rows = found.lower.map((l) => ({
    id: crypto.randomUUID() as string,
    userId,
    goalId: l.goalId,
    amountMinor: l.amountMinor,
    loweredOn: now.today,
  }));
  return { writes: rows.map((v) => db.insert(goalLowered).values(v)), lowered: rows.map((v) => v.id) };
}
