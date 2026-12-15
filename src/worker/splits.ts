import { and, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import * as z from "zod";
import { checkSplit, isSpendTime, paybackName, splitEntries } from "../money";
import { current } from "./current";
import { commitment, commitmentPayment, income, personDebt, spend, split } from "./db/schema";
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
  /** My share's spend time, "HH:MM" in the home time zone (SAB-109); none leaves it without one. */
  spentAt: z.string().nullish(),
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
    // Several paid (SAB-100): for each payer, the new person entry, its income and its payback.
    z.object({
      kind: z.literal("several"),
      payers: z
        .array(
          z.object({
            personName: name,
            amountMinor: z.number().int(),
            backBy: day,
            debtId: z.uuid(),
            incomeId: z.uuid(),
            paybackId: z.uuid(),
          }),
        )
        .max(10),
    }),
  ]),
  /** Paid by me or by several: each other person's share, as money lent. */
  shares: z
    .array(z.object({ id: z.uuid(), personName: name, amountMinor: z.number().int(), backBy: day }))
    .max(30),
});

/**
 * Split a bill (SAB-91, spec 9): one write makes my share's spend and, paid by
 * me, a lent entry for each other person out of the same place; someone else
 * paid, money borrowed from them that came in as my spend (no place, nothing to
 * savings) with a payback on the back-by date; several paid (SAB-100), the shares
 * as lent entries and money borrowed from each payer with a payback each. A
 * `split` row keeps what it was for and its total. Undo deletes the split's entries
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
    // Each borrowed entry with the ids the phone made for it (one, or one per payer).
    const ids =
      b.paidBy.kind === "other"
        ? [{ debtId: b.paidBy.debtId, incomeId: b.paidBy.incomeId, paybackId: b.paidBy.paybackId }]
        : b.paidBy.kind === "several"
          ? b.paidBy.payers
          : [];
    const borrowed = e.borrowed.flatMap((x, i) => {
      const id = ids[i];
      return id ? [{ ...x, ...id }] : [];
    });
    const head = db.insert(split).values({
      id: b.id,
      userId,
      cycleId: now.cycle.id,
      what: b.what.trim(),
      madeOn: b.on,
      currency,
      totalMinor: b.totalMinor,
    });
    const writes = [
      ...(e.spend && b.spendId
        ? [
            db.insert(spend).values({
              ...at,
              id: b.spendId,
              spentOn: b.on,
              spentAt: b.spentAt && isSpendTime(b.spentAt) ? b.spentAt : null,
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
      ...borrowed.flatMap((x) => [
        db.insert(personDebt).values({
          ...at,
          id: x.debtId,
          personName: x.personName,
          direction: "borrowed",
          currency,
          amountMinor: x.amountMinor,
          madeOn: b.on,
          placeId: null,
        }),
        // It came in as my spend (and the shares I collect): no place moves and none of it goes to savings.
        db.insert(income).values({
          userId,
          cycleId: now.cycle.id,
          id: x.incomeId,
          kind: "borrowed",
          currency,
          amountMinor: x.amountMinor,
          toSavingsMinor: 0,
          receivedOn: b.on,
          personDebtId: x.debtId,
          placeId: null,
        }),
        ...(x.backBy && x.paybackId
          ? [
              db.insert(commitment).values({
                userId,
                cycleId: now.cycle.id,
                id: x.paybackId,
                name: paybackName(x.personName),
                kind: "person_payback",
                currency,
                plannedMinor: x.amountMinor,
                dueOn: x.backBy,
                personDebtId: x.debtId,
              }),
            ]
          : []),
      ]),
    ];
    try {
      await db.batch([head, ...writes]);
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
        columns: { id: true, cycleId: true, keptMinor: true },
      });
      if (paybacks.some((k) => k.cycleId !== now.cycle.id)) return c.json({ error: "locked" as const }, 409);
      // Money back kept for one of its paybacks (SAB-100) is as good as paid.
      if (paybacks.some((k) => k.keptMinor > 0)) return c.json({ error: "paid" as const }, 409);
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
      db.delete(split).where(and(mine(split), eq(split.id, id))),
    ]);
    return c.json({ ok: true as const });
  });
