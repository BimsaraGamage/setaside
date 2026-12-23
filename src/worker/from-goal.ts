import { and, eq } from "drizzle-orm";
import * as z from "zod";
import type { FromGoal } from "../money";
import { goalLowered } from "./db/schema";
import type { SignedIn } from "./user-check";

/*
 * A goal's part of money out of savings (SAB-134), shared by a take-out, a prepayment and an
 * extra payment on a plan. Its own file: `savings.ts` and `savings-goals.ts` import each other.
 */

/** The goal money out of savings comes from past what is in no goal (SAB-134), as the phone sends it. */
export const fromGoal = z.object({ goalId: z.uuid(), amountMinor: z.number().int().positive() }).nullish();

/**
 * What the user said to take off goals that count on money an undo, an edit or a delete
 * takes away (SAB-135); checked by `goalsKept`. Not sent: the server says what to ask.
 */
export const lowerGoals = z
  .array(z.object({ goalId: z.uuid(), amountMinor: z.number().int().positive() }))
  .max(200)
  .optional();

/** The body of a delete that may lower goals (SAB-135); an older app sends none. */
export const goneBody = z.object({ lower: lowerGoals });

/**
 * Lowers the goal by its part of money out of savings (SAB-134), in the same batch as the
 * movement and with its id, so the movement's Undo (`unlowerWith`) gives the goal its part back.
 */
export const lowerWith = (
  db: SignedIn["Variables"]["db"],
  a: { movementId: string; userId: string; on: string; from?: FromGoal | null },
) =>
  a.from
    ? [
        db.insert(goalLowered).values({
          id: a.movementId,
          userId: a.userId,
          goalId: a.from.goalId,
          amountMinor: a.from.amountMinor,
          loweredOn: a.on,
        }),
      ]
    : [];

/** The Undo of `lowerWith`: nothing to delete when no goal gave a part. */
export const unlowerWith = ({ db, mine }: Pick<SignedIn["Variables"], "db" | "mine">, movementId: string) =>
  db.delete(goalLowered).where(and(mine(goalLowered), eq(goalLowered.id, movementId)));
