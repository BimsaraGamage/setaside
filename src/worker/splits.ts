import { and, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import * as z from "zod";
import { checkSplit, paybackName, splitEntries } from "../money";
import { current } from "./current";
import { commitment, commitmentPayment, income, personDebt, spend } from "./db/schema";
import { json } from "./json";
import { personDebtLines } from "./people";
import { placeId, placesUsable } from "./place-use";
import type { SignedIn } from "./user-check";

const name = z.string().transform((n) => n.trim());
const day = z.string().nullable();

const newSplit = z.object({
  /** The split's id: every entry it makes carries it, so its Undo deletes them as one. */
  id: z.uuid(),
  what: z.string(),
  on: z.string(),
  totalMinor: z.number().int(),
  myShareMinor: z.number().int(),
  /** The id of my share's spend (none when my share is 0). */
  spendId: z.uuid().optional(),
  /** Paid by me: the place the whole bill came out of (null moves no place). */
  placeId,
  /** One-off by default: a shared bill is rarely everyday spending (spec 4). */
  oneOff: z.boolean().default(true),
  paidBy: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("me") }),
    z.object({
      kind: z.literal("other"),
      personName: name,
      backBy: day,
      /** The new person entry, its `borrowed` income and its payback (when back-by is given). */
      debtId: z.uuid(),
      incomeId: z.uuid(),
      paybackId: z.uuid().optional(),
    }),
  ]),
  /** Paid by me: each other person's share, as money lent. */
  shares: z
    .array(z.object({ id: z.uuid(), personName: name, amountMinor: z.number().int(), backBy: day }))
    .max(30),
});

/**
 * Split a bill (SAB-91, spec 9): one write makes my share's spend and, paid by
 * me, a lent entry for each other person out of the same place; someone else
 * paid, money borrowed from them that came in as my spend (no place, nothing to
 * savings) with a payback on the back-by date. Undo deletes the split's entries
 * as one, in the current cycle while nothing of it is back or paid; after that
 * they are ordinary entries.
 */
export const splits = new Hono<SignedIn>()
  .post("/splits", json(newSplit), async (c) => {
    const { db, userId } = c.var;
    const b = c.req.valid("json");
    const now = await current(c);
    if (!now) return c.json({ error: "not_set_up" as const }, 404);
    const currency = now.settings.spendingCurrency;
    const problems: string[] = checkSplit(b, { cycleStartedOn: now.cycle.startedOn, today: now.today });
    const e = splitEntries(b);
    if (e.spend && !b.spendId) problems.push("new_id");
    if (b.paidBy.kind === "other" && b.paidBy.backBy && !b.paidBy.paybackId) problems.push("new_id");
    const fromPlace = b.paidBy.kind === "me" ? (b.placeId ?? null) : null;
    if (!(await placesUsable(c, [{ placeId: fromPlace, currency }]))) problems.push("place");
    if (problems.length) return c.json({ error: "invalid" as const, problems }, 400);
    const at = { userId, cycleId: now.cycle.id, splitId: b.id };
    const writes = [
      ...(e.spend && b.spendId
        ? [
            db.insert(spend).values({
              ...at,
              id: b.spendId,
              spentOn: b.on,
              amountMinor: e.spend.amountMinor,
              currency,
              note: e.spend.note,
              potId: null,
              cardId: null,
              placeId: fromPlace,
              oneOff: b.oneOff,
            }),
          ]
        : []),
      ...b.shares.map((s) =>
        db.insert(personDebt).values({
          ...at,
          id: s.id,
          personName: s.personName,
          direction: "lent",
          currency,
          amountMinor: s.amountMinor,
          madeOn: b.on,
          placeId: fromPlace,
          backBy: s.backBy,
        }),
      ),
      ...(b.paidBy.kind === "other" && e.borrowed
        ? [
            db.insert(personDebt).values({
              ...at,
              id: b.paidBy.debtId,
              personName: e.borrowed.personName,
              direction: "borrowed",
              currency,
              amountMinor: e.borrowed.amountMinor,
              madeOn: b.on,
              placeId: null,
            }),
            // It came in as my spend: no place moves and none of it goes to savings.
            db.insert(income).values({
              userId,
              cycleId: now.cycle.id,
              id: b.paidBy.incomeId,
              kind: "borrowed",
              currency,
              amountMinor: e.borrowed.amountMinor,
              toSavingsMinor: 0,
              receivedOn: b.on,
              personDebtId: b.paidBy.debtId,
              placeId: null,
            }),
            ...(e.borrowed.backBy && b.paidBy.paybackId
              ? [
                  db.insert(commitment).values({
                    userId,
                    cycleId: now.cycle.id,
                    id: b.paidBy.paybackId,
                    name: paybackName(e.borrowed.personName),
                    kind: "person_payback",
                    currency,
                    plannedMinor: e.borrowed.amountMinor,
                    dueOn: e.borrowed.backBy,
                    personDebtId: b.paidBy.debtId,
                  }),
                ]
              : []),
          ]
        : []),
    ];
    const [first, ...rest] = writes;
    if (!first) return c.json({ error: "invalid" as const, problems: ["shares"] }, 400);
    try {
      await db.batch([first, ...rest]);
    } catch {
      // An id is already in use.
      return c.json({ error: "conflict" as const }, 409);
    }
    return c.json({ ok: true as const, cycleId: now.cycle.id }, 201);
  })
  .delete("/splits/:id", async (c) => {
    const { db, mine } = c.var;
    const id = c.req.param("id");
    const now = await current(c);
    if (!now) return c.json({ error: "not_found" as const }, 404);
    const rows = await db.query.personDebt.findMany({
      where: and(mine(personDebt), eq(personDebt.splitId, id)),
      columns: { id: true, cycleId: true },
    });
    const spends = await db.query.spend.findMany({
      where: and(mine(spend), eq(spend.splitId, id)),
      columns: { id: true, cycleId: true },
    });
    if (rows.length === 0 && spends.length === 0) return c.json({ error: "not_found" as const }, 404);
    // Ended cycles are locked.
    if ([...rows, ...spends].some((r) => r.cycleId !== now.cycle.id))
      return c.json({ error: "locked" as const }, 409);
    const ids = rows.map((r) => r.id);
    if (ids.length) {
      const lines = (await personDebtLines(c)).filter((d) => ids.includes(d.id));
      if (lines.some((d) => d.backMinor > 0 || d.gotBack.length > 0))
        return c.json({ error: "paid" as const }, 409);
      const paybacks = await db.query.commitment.findMany({
        where: and(mine(commitment), inArray(commitment.personDebtId, ids)),
        columns: { id: true, cycleId: true },
      });
      if (paybacks.some((k) => k.cycleId !== now.cycle.id)) return c.json({ error: "locked" as const }, 409);
      if (paybacks.length) {
        const paid = await db.query.commitmentPayment.findFirst({
          where: and(
            mine(commitmentPayment),
            inArray(
              commitmentPayment.commitmentId,
              paybacks.map((k) => k.id),
            ),
          ),
          columns: { id: true },
        });
        if (paid) return c.json({ error: "paid" as const }, 409);
      }
    }
    await db.batch([
      db.delete(spend).where(and(mine(spend), eq(spend.splitId, id))),
      ...(ids.length
        ? [
            db.delete(commitment).where(and(mine(commitment), inArray(commitment.personDebtId, ids))),
            db.delete(income).where(and(mine(income), inArray(income.personDebtId, ids))),
          ]
        : []),
      db.delete(personDebt).where(and(mine(personDebt), eq(personDebt.splitId, id))),
    ]);
    return c.json({ ok: true as const });
  });
