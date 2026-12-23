import { and, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import * as z from "zod";
import {
  checkFreeSend,
  commitmentAfterSend,
  commitmentRoomMinor,
  freeMoney,
  goalRoomMinor,
  inThisCycle,
  potAfterSend,
  sendableMinor,
  stillToPayMinor,
} from "../money";
import { commitment, potAllocation, savingsMovement } from "./db/schema";
import { json } from "./json";
import { ENTRIES_READS, type EntriesRows, entriesFrom } from "./salary-day-read";
import { GOAL_SAVED, type GoalSavedRow, goalSavedOf } from "./savings-goals";
import type { SignedIn } from "./user-check";
import { type Read, readForWrite } from "./write-read";

const send = z.object({
  /** The savings movement's id (savings or a goal); a pot's or commitment's amount just changes. */
  id: z.uuid(),
  to: z.enum(["savings", "goal", "commitment", "pot"]),
  /** The goal, commitment or pot; none for plain savings. */
  targetId: z.uuid().nullish(),
  currency: z.string(),
  amountMinor: z.number().int(),
  /**
   * The free money the phone worked out from (`freeMoney`, spending currency). When it
   * is no longer that, nothing is sent: the user saw another "You can spend today", and
   * a try sent twice never raises a pot or commitment twice.
   */
  freeMinor: z.number().int(),
});

const undo = z.object({
  to: z.enum(["commitment", "pot"]),
  targetId: z.uuid(),
  /** The amount the send left it at, and the one it had before. */
  nowMinor: z.number().int(),
  backMinor: z.number().int().min(0),
});

/** The goal's target and whether it is stopped, for its room; `?2` is its id. */
const GOAL = `select target_minor as targetMinor, stopped from savings_goal where user_id = ?1 and id = ?2`;

type GoalRow = { targetMinor: number; stopped: number };

/**
 * Use free money (SAB-128, spec 5): sends money left after the set-asides to plain
 * savings, a savings goal, a commitment or a pot, in the current cycle, never more
 * than is free in that currency. To savings or a goal it is a `from_free` savings
 * movement (its Undo deletes it); a pot's amount this cycle, a commitment's amount
 * (or what is kept for a coming-up one) grows, never its usual amount.
 */
export const freeMoneyRoutes = new Hono<SignedIn>()
  .post("/free-money", json(send), async (c) => {
    const { db, mine, userId } = c.var;
    const b = c.req.valid("json");
    const goalId = b.to === "goal" ? (b.targetId ?? null) : null;
    const { now, saved, goals, ...rows } = await readForWrite<
      EntriesRows & { saved: GoalSavedRow[]; goals: GoalRow[] }
    >(c, {
      ...(ENTRIES_READS as { [K in keyof EntriesRows]: Read }),
      saved: [GOAL_SAVED, goalId],
      goals: [GOAL, goalId],
    });
    if (!now) return c.json({ error: "not_set_up" as const }, 404);
    const entries = entriesFrom(rows as EntriesRows, now);
    const goal = goalSavedOf(saved);
    const goalRow = goals[0];
    const pot = b.to === "pot" ? entries.pots.find((p) => p.id === b.targetId && !p.archived) : undefined;
    const bill = b.to === "commitment" ? entries.commitments.find((k) => k.id === b.targetId) : undefined;
    const target = b.to === "savings" ? { currency: b.currency } : b.to === "goal" ? goal : (pot ?? bill);
    // A thing takes money of its own currency only.
    if (!target || target.currency !== b.currency) {
      return c.json({ error: "invalid" as const, problems: ["target"] }, 400);
    }
    let roomMinor: number | null = null;
    if (bill) roomMinor = commitmentRoomMinor(bill, now.cycle.expectedSalaryOn);
    if (goal && goalRow) {
      const shares = entries.commitments.filter((k) => k.goalId === goalId && k.state === "open");
      roomMinor = goalRoomMinor(
        { ...goal, targetMinor: goalRow.targetMinor, stopped: Number(goalRow.stopped) === 1 },
        shares.reduce((n, k) => n + stillToPayMinor(k), 0),
      );
    }
    const problems = checkFreeSend(b, {
      ...now.currencies,
      sendableMinor: sendableMinor(entries, b.currency),
      roomMinor,
    });
    if (problems.length) return c.json({ error: "invalid" as const, problems }, 400);
    if (freeMoney(entries) !== b.freeMinor) return c.json({ error: "conflict" as const }, 409);

    if (pot) {
      const nowMinor = potAfterSend(pot, entries.spends, b.amountMinor);
      const done = await db
        .update(potAllocation)
        .set({ amountMinor: nowMinor })
        .where(
          and(
            mine(potAllocation),
            eq(potAllocation.potId, pot.id),
            eq(potAllocation.cycleId, now.cycle.id),
            eq(potAllocation.amountMinor, pot.amountMinor),
          ),
        )
        .returning({ id: potAllocation.id });
      if (!done.length) return c.json({ error: "conflict" as const }, 409);
      return c.json({ ok: true as const, backMinor: pot.amountMinor, nowMinor }, 201);
    }
    if (bill) {
      const after = commitmentAfterSend(bill, b.amountMinor, now.cycle.expectedSalaryOn);
      const kept = !inThisCycle(bill.dueOn, now.cycle.expectedSalaryOn);
      const done = await db
        .update(commitment)
        .set(kept ? { keptMinor: after.keptMinor } : { plannedMinor: after.plannedMinor })
        .where(
          and(
            mine(commitment),
            eq(commitment.id, bill.id),
            eq(commitment.plannedMinor, bill.plannedMinor),
            eq(commitment.keptMinor, bill.keptMinor),
          ),
        )
        .returning({ id: commitment.id });
      if (!done.length) return c.json({ error: "conflict" as const }, 409);
      return c.json(
        {
          ok: true as const,
          backMinor: kept ? bill.keptMinor : bill.plannedMinor,
          nowMinor: kept ? after.keptMinor : after.plannedMinor,
        },
        201,
      );
    }
    try {
      await db.insert(savingsMovement).values({
        id: b.id,
        userId,
        cycleId: now.cycle.id,
        currency: b.currency,
        amountMinor: b.amountMinor,
        kind: "from_free",
        movedOn: now.today,
        goalId,
      });
    } catch {
      // The id is already in use.
      return c.json({ error: "conflict" as const }, 409);
    }
    return c.json({ ok: true as const }, 201);
  })
  // Undo of a send to a pot or commitment: back to the amount before, only while it is what the send left.
  .post("/free-money/undo", json(undo), async (c) => {
    const { db, mine } = c.var;
    const b = c.req.valid("json");
    const { now, ...rows } = await readForWrite<EntriesRows>(
      c,
      ENTRIES_READS as { [K in keyof EntriesRows]: Read },
    );
    if (!now) return c.json({ error: "not_found" as const }, 404);
    const entries = entriesFrom(rows as EntriesRows, now);
    if (b.to === "pot") {
      const pot = entries.pots.find((p) => p.id === b.targetId);
      if (!pot) return c.json({ error: "not_found" as const }, 404);
      if (pot.amountMinor !== b.nowMinor || b.backMinor >= b.nowMinor) {
        return c.json({ error: "conflict" as const }, 409);
      }
      await db
        .update(potAllocation)
        .set({ amountMinor: b.backMinor })
        .where(
          and(
            mine(potAllocation),
            eq(potAllocation.potId, pot.id),
            eq(potAllocation.cycleId, now.cycle.id),
            eq(potAllocation.amountMinor, b.nowMinor),
          ),
        );
      return c.json({ ok: true as const });
    }
    const bill = entries.commitments.find((k) => k.id === b.targetId);
    if (!bill) return c.json({ error: "not_found" as const }, 404);
    const kept = !inThisCycle(bill.dueOn, now.cycle.expectedSalaryOn);
    const column = kept ? commitment.keptMinor : commitment.plannedMinor;
    const has = kept ? bill.keptMinor : bill.plannedMinor;
    // Closed or changed since: it stays.
    const least = kept ? 0 : 1;
    if (bill.state !== "open" || has !== b.nowMinor || b.backMinor >= b.nowMinor || b.backMinor < least) {
      return c.json({ error: "conflict" as const }, 409);
    }
    await db
      .update(commitment)
      .set(kept ? { keptMinor: b.backMinor } : { plannedMinor: b.backMinor })
      .where(and(mine(commitment), eq(commitment.id, bill.id), sql`${column} = ${b.nowMinor}`));
    return c.json({ ok: true as const });
  });
