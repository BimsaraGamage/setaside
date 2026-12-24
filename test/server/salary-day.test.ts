import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { addDays, suggestSalaryDay, todayIn } from "../../src/money";
import { call, signIn } from "./helpers";

const TZ = "Asia/Colombo";
const today = () => todayIn(TZ, Date.now());
const id = () => crypto.randomUUID();

interface Current {
  cycle: { id: string; startedOn: string; expectedSalaryOn: string };
  incomes: { kind: string; amountMinor: number; toSavingsMinor: number; receivedOn: string }[];
  commitments: {
    id: string;
    name: string;
    plannedMinor: number;
    dueOn: string;
    state: string;
    recurringId: string | null;
    carriedFromId: string | null;
  }[];
  pots: { id: string; name: string; amountMinor: number | null; archived: boolean }[];
  recurring: { id: string; name: string; usualAmountMinor: number; usualDay: number; active: boolean }[];
  savings: { kind: string; amountMinor: number }[];
  spends: { id: string; amountMinor: number }[];
}

/** A user with first use done 20 days ago: Rs 90,000 held. `who` "demo" is the other user. */
async function setUp(who: "demo" | "second" = "second") {
  const u = await signIn(who);
  for (const t of ["recurring_commitment", "pot", "cycle", "settings"]) {
    await env.DB.prepare(`delete from "${t}" where user_id = ?`).bind(u.id).run();
  }
  const cycleId = id();
  const res = await call(
    "/api/first-use",
    {
      method: "POST",
      body: JSON.stringify({
        settingsId: id(),
        cycleId,
        incomeId: id(),
        salaryCurrency: "LKR",
        spendingCurrency: "LKR",
        homeTimeZone: TZ,
        usualPayDay: 25,
        heldMinor: 9_000_000,
        expectedSalaryOn: suggestSalaryDay(today(), 25),
      }),
    },
    u.cookie,
  );
  expect(res.status).toBe(201);
  const startedOn = addDays(today(), -20);
  await env.DB.prepare("update cycle set started_on = ? where id = ?").bind(startedOn, cycleId).run();
  return { ...u, cycleId, startedOn, expectedSalaryOn: suggestSalaryDay(today(), 25) };
}

const send = (method: string, path: string, body: unknown, cookie: string) =>
  call(path, { method, body: body === undefined ? undefined : JSON.stringify(body) }, cookie);

const currentOf = async (cookie: string) => (await call("/api/current", {}, cookie)).json<Current>();

/** A salary day with nothing in it but the salary. */
const salaryDay = (more: Record<string, unknown> = {}) => ({
  cycleId: id(),
  incomeId: id(),
  salaryMinor: 25_000_000,
  receivedOn: today(),
  expectedSalaryOn: addDays(today(), 30),
  commitments: [],
  pots: [],
  close: close(),
  ...more,
});

/** Steps 2 and 3 with no unpaid commitments and the leftover kept as worked out. */
const close = (more: Record<string, unknown> = {}) => ({
  closeId: id(),
  leftoverIncomeId: id(),
  unpaid: [] as { id: string; choice: string; newId?: string }[],
  inHandMinor: null as number | null,
  toSavingsMinor: 0,
  overspend: null as string | null,
  ...more,
});

describe("salary day starts a new cycle (item 11, spec 2, 6)", () => {
  it("makes the new cycle from the day received, with the salary, commitments and pot amounts", async () => {
    const { cookie } = await setUp();
    const potId = id();
    await send(
      "POST",
      "/api/pots",
      {
        id: potId,
        allocationId: id(),
        name: "Groceries",
        usualAmountMinor: 1_800_000,
        amountMinor: 1_000_000,
      },
      cookie,
    );
    const b = salaryDay({
      receivedOn: addDays(today(), -1),
      commitments: [{ id: id(), name: " Rent ", plannedMinor: 3_600_000, dueOn: addDays(today(), 5) }],
      pots: [
        { id: potId, allocationId: id(), amountMinor: 2_000_000 },
        { id: id(), allocationId: id(), amountMinor: 500_000, name: "Fuel", usualAmountMinor: 600_000 },
      ],
    });
    const res = await send("POST", "/api/salary-day", b, cookie);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ ok: true, cycleId: b.cycleId });

    const cur = await currentOf(cookie);
    expect(cur.cycle).toEqual({
      id: b.cycleId,
      startedOn: addDays(today(), -1),
      expectedSalaryOn: b.expectedSalaryOn,
      reserveRate: null,
    });
    expect(cur.incomes).toMatchObject([
      { kind: "salary", amountMinor: 25_000_000, receivedOn: addDays(today(), -1) },
      // Last cycle's leftover: Rs 90,000 held, less Groceries' Rs 10,000, plus the Rs 10,000 left in it.
      { kind: "leftover", amountMinor: 9_000_000, receivedOn: addDays(today(), -1) },
    ]);
    expect(cur.commitments).toMatchObject([
      { name: "Rent", plannedMinor: 3_600_000, state: "open", recurringId: null },
    ]);
    expect(cur.pots.map((p) => [p.name, p.amountMinor])).toEqual([
      ["Groceries", 2_000_000],
      ["Fuel", 500_000],
    ]);
  });

  it("locks the cycle that ended: its spends and commitments can't be changed", async () => {
    const { cookie } = await setUp();
    const spendId = id();
    const commitmentId = id();
    await send("POST", "/api/spends", { id: spendId, spentOn: today(), amountMinor: 100_000 }, cookie);
    await send(
      "POST",
      "/api/commitments",
      { id: commitmentId, name: "Water", plannedMinor: 100_000, dueOn: today() },
      cookie,
    );
    const b = salaryDay({ close: close({ unpaid: [{ id: commitmentId, choice: "drop" }] }) });
    expect((await send("POST", "/api/salary-day", b, cookie)).status).toBe(201);
    expect((await send("PATCH", `/api/spends/${spendId}`, { amountMinor: 1 }, cookie)).status).toBe(409);
    expect((await send("DELETE", `/api/commitments/${commitmentId}`, undefined, cookie)).status).toBe(409);
    // New spends go into the new cycle, dated within it only.
    const s = await send(
      "POST",
      "/api/spends",
      { id: id(), spentOn: addDays(today(), -1), amountMinor: 1 },
      cookie,
    );
    expect(s.status).toBe(400);
  });

  it("refuses a salary dated after today or before the cycle that ends, and an expected day not after today", async () => {
    const { cookie, startedOn } = await setUp();
    const bad = async (more: Record<string, unknown>) => {
      const res = await send("POST", "/api/salary-day", salaryDay(more), cookie);
      expect(res.status).toBe(400);
      return ((await res.json()) as { problems: string[] }).problems;
    };
    expect(await bad({ receivedOn: addDays(today(), 1) })).toEqual(["received_on"]);
    expect(await bad({ receivedOn: addDays(startedOn, -1) })).toEqual(["received_on"]);
    expect(await bad({ expectedSalaryOn: today() })).toEqual(["expected_salary_on"]);
    expect(await bad({ salaryMinor: 0 })).toEqual(["salary"]);
    expect(
      await bad({ commitments: [{ id: id(), name: "Old", plannedMinor: 1, dueOn: addDays(today(), -1) }] }),
    ).toEqual(["commitment.0.due_on"]);
    expect((await currentOf(cookie)).cycle.startedOn).toBe(startedOn);
  });

  it("refuses a stopped pot and the same pot twice", async () => {
    const { cookie } = await setUp();
    const potId = id();
    await send(
      "POST",
      "/api/pots",
      { id: potId, allocationId: id(), name: "Fuel", usualAmountMinor: 1, amountMinor: 1 },
      cookie,
    );
    const twice = salaryDay({
      pots: [
        { id: potId, allocationId: id(), amountMinor: 1 },
        { id: potId, allocationId: id(), amountMinor: 1 },
      ],
    });
    expect((await send("POST", "/api/salary-day", twice, cookie)).status).toBe(400);
    await send("PATCH", `/api/pots/${potId}`, { archived: true }, cookie);
    const stopped = salaryDay({ pots: [{ id: potId, allocationId: id(), amountMinor: 1 }] });
    const res = await send("POST", "/api/salary-day", stopped, cookie);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ problems: ["pot.0.archived"] });
  });

  it("an id already in use changes nothing", async () => {
    const { cookie, cycleId } = await setUp();
    const res = await send("POST", "/api/salary-day", salaryDay({ cycleId }), cookie);
    expect(res.status).toBe(409);
    expect((await currentOf(cookie)).incomes.map((i) => i.kind)).toEqual(["opening"]);
  });
});

describe("last cycle's coming-up commitments move to the new cycle (spec 3)", () => {
  it("the new row points back and the old one is marked carried", async () => {
    const { cookie, expectedSalaryOn } = await setUp();
    const gym = id();
    await send(
      "POST",
      "/api/commitments",
      { id: gym, name: "Gym", plannedMinor: 500_000, dueOn: addDays(expectedSalaryOn, 2) },
      cookie,
    );
    const newId = id();
    const b = salaryDay({
      commitments: [
        {
          id: newId,
          name: "Gym",
          plannedMinor: 500_000,
          dueOn: addDays(expectedSalaryOn, 2),
          carriedFromId: gym,
        },
      ],
    });
    expect((await send("POST", "/api/salary-day", b, cookie)).status).toBe(201);
    expect((await currentOf(cookie)).commitments).toMatchObject([{ id: newId, carriedFromId: gym }]);
    const old = await env.DB.prepare("select state from commitment where id = ?")
      .bind(gym)
      .first<{ state: string }>();
    expect(old?.state).toBe("carried");
  });

  it("refuses to carry one that belongs to the cycle that ends", async () => {
    const { cookie } = await setUp();
    const water = id();
    await send(
      "POST",
      "/api/commitments",
      { id: water, name: "Water", plannedMinor: 1, dueOn: today() },
      cookie,
    );
    const b = salaryDay({
      commitments: [
        { id: id(), name: "Water", plannedMinor: 1, dueOn: addDays(today(), 1), carriedFromId: water },
      ],
      close: close({ unpaid: [{ id: water, choice: "drop" }] }),
    });
    const res = await send("POST", "/api/salary-day", b, cookie);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ problems: ["carried_from"] });
  });
});

const row = (sql: string, ...binds: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...binds)
    .first<Record<string, unknown>>();

describe("closing the old cycle (item 12, spec 3, 6)", () => {
  /** Rent Rs 30,000 (Rs 10,000 paid), Gym Rs 5,000, Phone Rs 2,000: all due in the cycle that ends. */
  async function withUnpaid() {
    const u = await setUp();
    const rent = id();
    const gym = id();
    const phone = id();
    const add = (k: string, name: string, plannedMinor: number, dueOn: string) =>
      send("POST", "/api/commitments", { id: k, name, plannedMinor, dueOn }, u.cookie);
    await add(rent, "Rent", 3_000_000, addDays(today(), -5));
    await add(gym, "Gym", 500_000, today());
    await add(phone, "Phone", 200_000, addDays(today(), -1));
    const paid = await send(
      "POST",
      `/api/commitments/${rent}/payments`,
      { id: id(), amountMinor: 1_000_000, paidOn: addDays(today(), -5) },
      u.cookie,
    );
    expect(paid.status).toBe(201);
    return { ...u, rent, gym, phone };
  }

  it("Paid it, Carry and Drop; the leftover split into savings and the new cycle", async () => {
    const { cookie, rent, gym, phone } = await withUnpaid();
    const carriedId = id();
    const paymentId = id();
    const b = salaryDay({
      close: close({
        unpaid: [
          { id: rent, choice: "carry", newId: carriedId },
          { id: gym, choice: "drop" },
          { id: phone, choice: "paid", newId: paymentId },
        ],
        toSavingsMinor: 800_000,
      }),
    });
    const res = await send("POST", "/api/salary-day", b, cookie);
    expect(res.status).toBe(201);

    const state = async (k: string) => (await row("select state from commitment where id = ?", k))?.state;
    expect(await state(rent)).toBe("carried");
    expect(await state(gym)).toBe("dropped");
    expect(await state(phone)).toBe("finished");
    expect(await row("select amount_minor, paid_on from commitment_payment where id = ?", paymentId)).toEqual(
      {
        amount_minor: 200_000,
        paid_on: addDays(today(), -1),
      },
    );

    const cur = await currentOf(cookie);
    // Carried: what is still to pay, due as before (late), pointing back.
    expect(cur.commitments).toMatchObject([
      { id: carriedId, name: "Rent", plannedMinor: 2_000_000, dueOn: addDays(today(), -5), state: "open" },
    ]);
    expect(cur.commitments[0]?.carriedFromId).toBe(rent);
    // Free money left 53,000 + dropped 5,000 = 58,000 leftover; 8,000 saved; + 20,000 carried money.
    expect(cur.incomes).toMatchObject([
      { kind: "salary" },
      { kind: "leftover", amountMinor: 7_800_000, toSavingsMinor: 800_000, receivedOn: today() },
    ]);
    expect(
      await row(
        "select leftover_correction_minor c, leftover_to_savings_minor s, overspend_choice o, next_cycle_id n from cycle_close where id = ?",
        b.close.closeId,
      ),
    ).toEqual({ c: 0, s: 800_000, o: null, n: b.cycleId });
    expect(cur.savings).toContainEqual(expect.objectContaining({ kind: "leftover", amountMinor: 800_000 }));
  });

  it("the amount actually in hand replaces the leftover", async () => {
    const { cookie } = await setUp();
    const b = salaryDay({ close: close({ inHandMinor: 5_000_000 }) });
    expect((await send("POST", "/api/salary-day", b, cookie)).status).toBe(201);
    expect((await currentOf(cookie)).incomes).toMatchObject([
      { kind: "salary" },
      { kind: "leftover", amountMinor: 5_000_000 },
    ]);
    const c = await row("select leftover_correction_minor c from cycle_close where id = ?", b.close.closeId);
    expect(c?.c).toBe(-4_000_000);
  });

  it("an overspend must be taken or ignored; taken, it lowers the new free money", async () => {
    const { cookie } = await setUp();
    await send("POST", "/api/spends", { id: id(), spentOn: today(), amountMinor: 10_000_000 }, cookie);
    const none = await send("POST", "/api/salary-day", salaryDay(), cookie);
    expect(none.status).toBe(400);
    expect(await none.json()).toMatchObject({ problems: ["close.overspend"] });
    const b = salaryDay({ close: close({ overspend: "take" }) });
    expect((await send("POST", "/api/salary-day", b, cookie)).status).toBe(201);
    expect((await currentOf(cookie)).incomes).toMatchObject([
      { kind: "salary" },
      { kind: "leftover", amountMinor: -1_000_000 },
    ]);
  });

  it("ignored, nothing comes in", async () => {
    const { cookie } = await setUp();
    await send("POST", "/api/spends", { id: id(), spentOn: today(), amountMinor: 10_000_000 }, cookie);
    const b = salaryDay({ close: close({ overspend: "ignore" }) });
    expect((await send("POST", "/api/salary-day", b, cookie)).status).toBe(201);
    expect((await currentOf(cookie)).incomes.map((i) => i.kind)).toEqual(["salary"]);
  });

  it("an overspend corrected (SAB-167): the new cycle starts from it, Past keeps both, Undo takes it back", async () => {
    const cases = [
      // Rs 10,000 left as counted; really Rs 5,000 overspent (SAB-169).
      {
        spent: 8_000_000,
        inHandMinor: -500_000,
        overspend: "take",
        comesIn: -500_000,
        correction: -1_500_000,
      },
      { spent: 8_000_000, inHandMinor: -500_000, overspend: "ignore", comesIn: null, correction: -1_500_000 },
      // Rs 10,000 overspent as counted; really Rs 12,000.
      { inHandMinor: -1_200_000, overspend: "take", comesIn: -1_200_000, correction: -200_000 },
      { inHandMinor: -1_200_000, overspend: "ignore", comesIn: null, correction: -200_000 },
      // Exactly nothing left; Rs 4,000 in hand after all, half of it saved.
      { inHandMinor: 0, comesIn: null, correction: 1_000_000 },
      { inHandMinor: 400_000, toSavingsMinor: 200_000, comesIn: 400_000, correction: 1_400_000 },
    ];
    for (const { comesIn, correction, spent = 10_000_000, ...step3 } of cases) {
      const { cookie, cycleId } = await setUp();
      await send("POST", "/api/spends", { id: id(), spentOn: today(), amountMinor: spent }, cookie);
      const before = await currentOf(cookie);
      const b = salaryDay({ close: close(step3) });
      expect((await send("POST", "/api/salary-day", b, cookie)).status).toBe(201);
      const came = (await currentOf(cookie)).incomes.filter((i) => i.kind === "leftover");
      expect(came.map((i) => i.amountMinor)).toEqual(comesIn === null ? [] : [comesIn]);
      expect(
        await row(
          "select leftover_minor l, leftover_correction_minor c, leftover_to_savings_minor s, overspend_choice o from cycle_close where id = ?",
          b.close.closeId,
        ),
      ).toEqual({
        l: 9_000_000 - spent,
        c: correction,
        s: step3.toSavingsMinor ?? 0,
        o: step3.overspend ?? null,
      });
      const undone = await send("POST", "/api/salary-day/undo", { cycleId: b.cycleId }, cookie);
      expect(undone.status).toBe(200);
      const after = await currentOf(cookie);
      expect(after.cycle.id).toBe(cycleId);
      expect(after.incomes).toEqual(before.incomes);
      expect(after.spends).toEqual(before.spends);
      expect(after.savings).toEqual(before.savings);
      expect(await row("select id from cycle_close where id = ?", b.close.closeId)).toBeNull();
    }
  });

  it("refuses a missing choice, a carry or Paid it without its new id, and saving more than the leftover", async () => {
    const { cookie, rent, gym, phone } = await withUnpaid();
    const bad = async (more: Record<string, unknown>) => {
      const res = await send("POST", "/api/salary-day", salaryDay({ close: close(more) }), cookie);
      expect(res.status).toBe(400);
      return ((await res.json()) as { problems: string[] }).problems;
    };
    const all = [
      { id: rent, choice: "drop" },
      { id: gym, choice: "drop" },
      { id: phone, choice: "drop" },
    ];
    expect(await bad({ unpaid: all.slice(1) })).toEqual(["close.unpaid"]);
    expect(await bad({ unpaid: [...all.slice(1), { id: rent, choice: "carry" }] })).toEqual(["close.new_id"]);
    expect(await bad({ unpaid: [...all.slice(1), { id: rent, choice: "paid" }] })).toEqual(["close.new_id"]);
    // All dropped: leftover = Rs 90,000 held less the Rs 10,000 paid on Rent.
    expect(await bad({ unpaid: all, toSavingsMinor: 8_000_001 })).toEqual(["close.to_savings"]);
    expect(await bad({ unpaid: all, overspend: "take" })).toEqual(["close.overspend"]);
    const state = await row("select state from commitment where id = ?", rent);
    expect(state?.state).toBe("open");
  });

  it("a carried one can still be changed in the new cycle, though due before it began", async () => {
    const { cookie, rent, gym, phone } = await withUnpaid();
    const carriedId = id();
    const b = salaryDay({
      close: close({
        unpaid: [
          { id: rent, choice: "carry", newId: carriedId },
          { id: gym, choice: "drop" },
          { id: phone, choice: "drop" },
        ],
      }),
    });
    expect((await send("POST", "/api/salary-day", b, cookie)).status).toBe(201);
    expect(
      (await send("PATCH", `/api/commitments/${carriedId}`, { plannedMinor: 1_900_000 }, cookie)).status,
    ).toBe(200);
    // Moving it to another day before the cycle is still refused.
    const moved = await send(
      "PATCH",
      `/api/commitments/${carriedId}`,
      { dueOn: addDays(today(), -6) },
      cookie,
    );
    expect(moved.status).toBe(400);
  });
});

describe("Every cycle (spec 3, 10)", () => {
  it("the switch on a commitment makes a template with its amount and day, kept in step", async () => {
    const { cookie } = await setUp();
    const k = id();
    const r = id();
    const dueOn = addDays(today(), 3);
    const made = await send(
      "POST",
      "/api/commitments",
      { id: k, name: "Rent", plannedMinor: 3_600_000, dueOn, recurringId: r },
      cookie,
    );
    expect(made.status).toBe(201);
    let cur = await currentOf(cookie);
    expect(cur.commitments[0]?.recurringId).toBe(r);
    expect(cur.recurring).toEqual([
      {
        id: r,
        name: "Rent",
        kind: "bill",
        currency: "LKR",
        usualAmountMinor: 3_600_000,
        usualDay: Number(dueOn.slice(8)),
        active: true,
        cardId: null,
      },
    ]);

    await send("PATCH", `/api/commitments/${k}`, { plannedMinor: 3_700_000 }, cookie);
    cur = await currentOf(cookie);
    expect(cur.recurring[0]?.usualAmountMinor).toBe(3_700_000);

    // Off: it stops repeating; on again needs a new template id.
    await send("PATCH", `/api/commitments/${k}`, { everyCycle: false }, cookie);
    cur = await currentOf(cookie);
    expect(cur.recurring).toEqual([]);
    expect(cur.commitments[0]?.recurringId).toBeNull();
    expect((await send("PATCH", `/api/commitments/${k}`, { everyCycle: true }, cookie)).status).toBe(400);
    const r2 = id();
    await send("PATCH", `/api/commitments/${k}`, { everyCycle: true, recurringId: r2 }, cookie);
    expect((await currentOf(cookie)).recurring.map((x) => x.id)).toEqual([r2]);

    // Deleting the commitment stops it repeating.
    await send("DELETE", `/api/commitments/${k}`, undefined, cookie);
    expect((await currentOf(cookie)).recurring).toEqual([]);
  });

  it("paused and back on", async () => {
    const { cookie } = await setUp();
    const r = id();
    await send(
      "POST",
      "/api/commitments",
      { id: id(), name: "Rent", plannedMinor: 1, dueOn: today(), recurringId: r },
      cookie,
    );
    expect((await send("PATCH", `/api/recurring-commitments/${r}`, { active: false }, cookie)).status).toBe(
      200,
    );
    expect((await currentOf(cookie)).recurring[0]?.active).toBe(false);
    await send("PATCH", `/api/recurring-commitments/${r}`, { active: true }, cookie);
    expect((await currentOf(cookie)).recurring[0]?.active).toBe(true);
    expect((await send("PATCH", `/api/recurring-commitments/${id()}`, { active: true }, cookie)).status).toBe(
      404,
    );
  });

  const paths = (r: string) => `/api/recurring-commitments/${r}`;

  it("its name, amount and day change; this cycle's bill stays, and finishing it keeps them (SAB-144)", async () => {
    const { cookie } = await setUp();
    const [k, r] = [id(), id()];
    const bill = { id: k, name: "Rent", plannedMinor: 100_000, dueOn: today(), recurringId: r };
    await send("POST", "/api/commitments", bill, cookie);
    const change = { name: " Room ", usualAmountMinor: 120_000, usualDay: 31 };
    expect((await send("PATCH", paths(r), change, cookie)).status).toBe(200);
    let cur = await currentOf(cookie);
    expect(cur.recurring).toEqual([
      expect.objectContaining({ name: "Room", usualAmountMinor: 120_000, usualDay: 31, active: true }),
    ]);
    expect(cur.commitments[0]).toMatchObject({ name: "Rent", plannedMinor: 100_000, recurringId: r });

    // Finished, or only renamed: the usual amount and day stay as changed.
    await send("PATCH", `/api/commitments/${k}`, { state: "finished" }, cookie);
    await send("PATCH", `/api/commitments/${k}`, { name: "Flat", plannedMinor: 100_000 }, cookie);
    cur = await currentOf(cookie);
    expect(cur.recurring[0]).toMatchObject({ name: "Flat", usualAmountMinor: 120_000, usualDay: 31 });

    const problems = async (b: unknown) => {
      const res = await send("PATCH", paths(r), b, cookie);
      expect(res.status).toBe(400);
      return (await res.json<{ problems?: string[] }>()).problems;
    };
    expect(await problems({ name: " ", usualAmountMinor: 0, usualDay: 32 })).toEqual([
      "name",
      "amount",
      "day",
    ]);
    await problems({});
    expect((await currentOf(cookie)).recurring).toEqual(cur.recurring);
  });

  it("a removed one is gone, this cycle's bill stays and no longer repeats; Undo links it again (SAB-144)", async () => {
    const { cookie } = await setUp();
    const [k, r] = [id(), id()];
    const bill = { id: k, name: "Rent", plannedMinor: 100_000, dueOn: today(), recurringId: r };
    await send("POST", "/api/commitments", bill, cookie);
    await send("PATCH", paths(r), { active: false }, cookie);
    const before = await currentOf(cookie);

    expect((await send("DELETE", paths(r), undefined, cookie)).status).toBe(200);
    let cur = await currentOf(cookie);
    expect(cur.recurring).toEqual([]);
    expect(cur.commitments).toEqual([{ ...before.commitments[0], recurringId: null }]);
    expect((await send("DELETE", paths(r), undefined, cookie)).status).toBe(404);

    // Undo: the same one, still paused, and this cycle's bill is its again.
    expect((await send("POST", "/api/recurring-commitments", before.recurring[0], cookie)).status).toBe(201);
    cur = await currentOf(cookie);
    expect(cur.recurring).toEqual(before.recurring);
    expect(cur.commitments).toEqual(before.commitments);
    const twice = await send("POST", "/api/recurring-commitments", before.recurring[0], cookie);
    expect(twice.status).toBe(409);

    // Not one that could never have been there.
    const odd = { ...before.recurring[0], id: id(), currency: "EUR", cardId: id() };
    const res = await send("POST", "/api/recurring-commitments", odd, cookie);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ problems: ["currency", "card"] });

    // Removed for good, the bill can be switched to repeat again.
    await send("DELETE", paths(r), undefined, cookie);
    const again = { everyCycle: true, recurringId: id() };
    expect((await send("PATCH", `/api/commitments/${k}`, again, cookie)).status).toBe(200);
    expect((await currentOf(cookie)).recurring.map((x) => x.id)).toEqual([again.recurringId]);
  });

  it("salary day keeps the confirmed amount and day as the last ones; off stops it repeating", async () => {
    const { cookie } = await setUp();
    const rent = id();
    const phone = id();
    const rentNow = id();
    const phoneNow = id();
    await send(
      "POST",
      "/api/commitments",
      { id: rentNow, name: "Rent", plannedMinor: 3_600_000, dueOn: today(), recurringId: rent },
      cookie,
    );
    await send(
      "POST",
      "/api/commitments",
      { id: phoneNow, name: "Phone", plannedMinor: 250_000, dueOn: today(), recurringId: phone },
      cookie,
    );
    const newDue = addDays(today(), 10);
    const b = salaryDay({
      commitments: [
        {
          id: id(),
          name: "Rent",
          plannedMinor: 3_800_000,
          dueOn: newDue,
          recurringId: rent,
          everyCycle: true,
        },
        {
          id: id(),
          name: "Phone",
          plannedMinor: 250_000,
          dueOn: newDue,
          recurringId: phone,
          everyCycle: false,
        },
        { id: id(), name: "Gym", plannedMinor: 500_000, dueOn: newDue, recurringId: id(), everyCycle: true },
      ],
      close: close({
        unpaid: [
          { id: rentNow, choice: "paid", newId: id() },
          { id: phoneNow, choice: "paid", newId: id() },
        ],
      }),
    });
    expect((await send("POST", "/api/salary-day", b, cookie)).status).toBe(201);
    const cur = await currentOf(cookie);
    expect(cur.recurring.map((r) => [r.name, r.usualAmountMinor, r.usualDay])).toEqual([
      ["Gym", 500_000, Number(newDue.slice(8))],
      ["Rent", 3_800_000, Number(newDue.slice(8))],
    ]);
    expect(cur.commitments.find((k) => k.name === "Phone")?.recurringId).toBeNull();
  });
});

describe("another user's ids (spec 13)", () => {
  it("salary day aimed at the first user's cycle, template and pot changes nothing of theirs", async () => {
    const owner = await setUp("demo");
    const r = id();
    const potId = id();
    await send(
      "POST",
      "/api/commitments",
      { id: id(), name: "Rent", plannedMinor: 1, dueOn: today(), recurringId: r },
      owner.cookie,
    );
    await send(
      "POST",
      "/api/pots",
      { id: potId, allocationId: id(), name: "Fuel", usualAmountMinor: 1, amountMinor: 1 },
      owner.cookie,
    );
    const before = await currentOf(owner.cookie);
    const other = await setUp("second");
    const tries = [
      salaryDay({ cycleId: owner.cycleId }),
      salaryDay({
        commitments: [
          { id: id(), name: "x", plannedMinor: 1, dueOn: today(), recurringId: r, everyCycle: true },
        ],
      }),
      salaryDay({
        pots: [{ id: potId, allocationId: id(), amountMinor: 1, name: "x", usualAmountMinor: 1 }],
      }),
    ];
    for (const t of tries) expect((await send("POST", "/api/salary-day", t, other.cookie)).status).toBe(409);
    expect(
      (await send("PATCH", `/api/recurring-commitments/${r}`, { active: false }, other.cookie)).status,
    ).toBe(404);
    expect(await currentOf(owner.cookie)).toEqual(before);
  });
});

describe("undo salary day (item 13, spec 2)", () => {
  /** Every row salary day can touch outside the new cycle, to compare before and after. */
  const outside = async (userId: string) => {
    const all = async (sql: string) => (await env.DB.prepare(sql).bind(userId).all()).results;
    return {
      cycles: await all("select * from cycle where user_id = ? order by id"),
      commitments: await all("select * from commitment where user_id = ? order by id"),
      payments: await all("select * from commitment_payment where user_id = ? order by id"),
      templates: await all("select * from recurring_commitment where user_id = ? order by id"),
      pots: await all("select * from pot where user_id = ? order by id"),
      allocations: await all("select * from pot_allocation where user_id = ? order by id"),
      incomes: await all("select * from income where user_id = ? order by id"),
      closes: await all("select * from cycle_close where user_id = ? order by id"),
    };
  };

  const template = async (userId: string, name: string, usualDay: number) => {
    const t = id();
    const at = Date.now() - 60_000;
    await env.DB.prepare(
      "insert into recurring_commitment (id, user_id, name, kind, currency, usual_amount_minor, usual_day, active, created_at, updated_at) values (?, ?, ?, 'bill', 'LKR', 100000, ?, 1, ?, ?)",
    )
      .bind(t, userId, name, usualDay, at, at)
      .run();
    return t;
  };

  /**
   * A salary day that does everything: Paid it, Carry and Drop; a coming-up one
   * carried on; a template changed, one made, one switched off; an old pot and a new one.
   */
  async function bigSalaryDay() {
    const u = await setUp();
    const add = (k: string, name: string, plannedMinor: number, dueOn: string) =>
      send("POST", "/api/commitments", { id: k, name, plannedMinor, dueOn }, u.cookie);
    const [rent, gym, phone, later] = [id(), id(), id(), id()];
    await add(rent, "Rent", 3_000_000, addDays(today(), -5));
    await add(gym, "Gym", 500_000, today());
    await add(phone, "Phone", 200_000, addDays(today(), -1));
    await add(later, "Insurance", 400_000, addDays(u.expectedSalaryOn, 2));
    const groceries = id();
    await send(
      "POST",
      "/api/pots",
      { id: groceries, allocationId: id(), name: "Groceries", usualAmountMinor: 1, amountMinor: 1_000_000 },
      u.cookie,
    );
    const water = await template(u.id, "Water", 10);
    const club = await template(u.id, "Club", 12);
    const before = await outside(u.id);
    const b = salaryDay({
      commitments: [
        // Changed: its amount and day become the last ones.
        {
          id: id(),
          name: "Water",
          plannedMinor: 150_000,
          dueOn: addDays(today(), 3),
          recurringId: water,
          everyCycle: true,
        },
        // Switched off: its template is deleted.
        { id: id(), name: "Club", plannedMinor: 100_000, dueOn: addDays(today(), 4), recurringId: club },
        // New, with Every cycle: a template is made.
        {
          id: id(),
          name: "Gas",
          plannedMinor: 90_000,
          dueOn: addDays(today(), 5),
          recurringId: id(),
          everyCycle: true,
        },
        {
          id: id(),
          name: "Insurance",
          plannedMinor: 400_000,
          dueOn: addDays(u.expectedSalaryOn, 2),
          carriedFromId: later,
        },
      ],
      pots: [
        { id: groceries, allocationId: id(), amountMinor: 2_000_000 },
        { id: id(), allocationId: id(), amountMinor: 500_000, name: "Fuel", usualAmountMinor: 500_000 },
      ],
      close: close({
        unpaid: [
          { id: rent, choice: "carry", newId: id() },
          { id: gym, choice: "drop" },
          { id: phone, choice: "paid", newId: id() },
        ],
        toSavingsMinor: 100_000,
      }),
    });
    expect((await send("POST", "/api/salary-day", b, u.cookie)).status).toBe(201);
    return { ...u, b, before };
  }

  const undo = (cycleId: string, cookie: string) => send("POST", "/api/salary-day/undo", { cycleId }, cookie);
  const undoOffered = async (cookie: string) =>
    (await (await call("/api/current", {}, cookie)).json<{ undoSalaryDay: boolean }>()).undoSalaryDay;

  it("puts everything back as it was before salary day: the old cycle is current again", async () => {
    const { cookie, id: userId, b, before, cycleId } = await bigSalaryDay();
    expect(await undoOffered(cookie)).toBe(true);
    const res = await undo(b.cycleId, cookie);
    expect(res.status).toBe(200);
    // A reopened commitment's updated_at moves with the change; the rest is the same row for row.
    const strip = (rows: Record<string, unknown>[]) => rows.map(({ updated_at: _, ...r }) => r);
    const after = await outside(userId);
    expect(after.cycles).toEqual(before.cycles);
    expect(strip(after.commitments)).toEqual(strip(before.commitments));
    expect(after.payments).toEqual(before.payments);
    expect(after.templates).toEqual(before.templates);
    expect(after.pots).toEqual(before.pots);
    expect(after.allocations).toEqual(before.allocations);
    expect(after.incomes).toEqual(before.incomes);
    expect(after.closes).toEqual([]);
    expect((await currentOf(cookie)).cycle.id).toBe(cycleId);
    // The first cycle was not started by salary day: nothing to undo.
    expect(await undoOffered(cookie)).toBe(false);
  });

  it("is refused once anything new is entered in the new cycle", async () => {
    const { cookie, b } = await bigSalaryDay();
    await send("POST", "/api/spends", { id: id(), spentOn: today(), amountMinor: 100 }, cookie);
    expect(await undoOffered(cookie)).toBe(false);
    const res = await undo(b.cycleId, cookie);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "too_late" });
    expect((await currentOf(cookie)).cycle.id).toBe(b.cycleId);
  });

  it("is refused once a commitment salary day made is changed", async () => {
    const { cookie, b } = await bigSalaryDay();
    const k = (b.commitments as unknown as { id: string }[])[0]?.id ?? "";
    expect((await send("PATCH", `/api/commitments/${k}`, { plannedMinor: 1 }, cookie)).status).toBe(200);
    expect((await undo(b.cycleId, cookie)).status).toBe(409);
  });

  it("stays allowed after the salary amount or the expected salary day is changed", async () => {
    const { cookie, b } = await bigSalaryDay();
    expect((await send("PATCH", "/api/salary", { salaryMinor: 26_000_000 }, cookie)).status).toBe(200);
    const day = await send("PATCH", "/api/cycle", { expectedSalaryOn: addDays(today(), 20) }, cookie);
    expect(day.status).toBe(200);
    expect(await undoOffered(cookie)).toBe(true);
    expect((await undo(b.cycleId, cookie)).status).toBe(200);
  });

  it("still works after one is removed on Every cycle, and leaves it removed (SAB-144)", async () => {
    const { cookie, id: userId, b, before } = await bigSalaryDay();
    // Water was changed by salary day; Gas made by it. Club, which it deleted, still comes back.
    const { recurring } = await currentOf(cookie);
    const [water, gas] = ["Water", "Gas"].map((n) => recurring.find((r) => r.name === n)?.id ?? "");
    expect((await send("DELETE", `/api/recurring-commitments/${water}`, undefined, cookie)).status).toBe(200);
    expect((await send("DELETE", `/api/recurring-commitments/${gas}`, undefined, cookie)).status).toBe(200);
    expect(await undoOffered(cookie)).toBe(true);
    expect((await undo(b.cycleId, cookie)).status).toBe(200);
    const after = await outside(userId);
    expect(after.templates).toEqual(before.templates.filter((t) => t.name === "Club"));
    expect(after.cycles).toEqual(before.cycles);
    expect(after.pots).toEqual(before.pots);
    expect(after.payments).toEqual(before.payments);
  });

  it("undoes only the cycle it names: a second tap does not undo the one before", async () => {
    const { cookie, b } = await bigSalaryDay();
    expect((await undo(b.cycleId, cookie)).status).toBe(200);
    expect((await undo(b.cycleId, cookie)).status).toBe(404);
  });

  it("a filled one removed with Every cycle off stops repeating; one removed with it on keeps repeating; Undo brings it back (SAB-126)", async () => {
    const u = await setUp();
    // A doubled template (same name, amount and day) and one skipped only this cycle.
    const first = await template(u.id, "Room", 23);
    const doubled = await template(u.id, "Room", 23);
    const skipped = await template(u.id, "Club", 12);
    const before = await outside(u.id);
    const b = salaryDay({
      commitments: [
        {
          id: id(),
          name: "Room",
          plannedMinor: 100_000,
          dueOn: addDays(today(), 3),
          recurringId: first,
          everyCycle: true,
        },
      ],
      // Removed from this cycle: the doubled one with Every cycle unticked first.
      stopRepeating: [doubled, id()],
    });
    expect((await send("POST", "/api/salary-day", b, u.cookie)).status).toBe(201);
    const ids = (await outside(u.id)).templates.map((t) => t.id);
    expect(ids).toEqual([first, skipped].sort());
    expect((await undo(b.cycleId, u.cookie)).status).toBe(200);
    expect((await outside(u.id)).templates).toEqual(before.templates);
  });

  it("stop repeating never reaches another user's template", async () => {
    const a = await setUp("demo");
    const other = await setUp("second");
    const theirs = await template(other.id, "Room", 23);
    const b = salaryDay({ stopRepeating: [theirs] });
    expect((await send("POST", "/api/salary-day", b, a.cookie)).status).toBe(201);
    expect((await outside(other.id)).templates.map((t) => t.id)).toEqual([theirs]);
  });
});

describe("the salary amount stays editable in the current cycle (item 13, spec 2)", () => {
  it("changes the current cycle's salary; refuses zero", async () => {
    const { cookie } = await setUp();
    expect((await send("POST", "/api/salary-day", salaryDay(), cookie)).status).toBe(201);
    expect((await send("PATCH", "/api/salary", { salaryMinor: 0 }, cookie)).status).toBe(400);
    expect((await send("PATCH", "/api/salary", { salaryMinor: 26_000_000 }, cookie)).status).toBe(200);
    const cur = await currentOf(cookie);
    expect(cur.incomes.find((i) => i.kind === "salary")?.amountMinor).toBe(26_000_000);
  });

  it("the first cycle has opening money, not a salary", async () => {
    const { cookie } = await setUp();
    const res = await send("PATCH", "/api/salary", { salaryMinor: 1 }, cookie);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "no_salary" });
  });
});

describe("salary late: a new expected salary day (item 13, spec 2)", () => {
  it("takes a day after today and re-counts from it; refuses today or earlier", async () => {
    const { cookie, cycleId } = await setUp();
    // The expected salary day came yesterday with no salary: late.
    await env.DB.prepare("update cycle set expected_salary_on = ? where id = ?")
      .bind(addDays(today(), -1), cycleId)
      .run();
    const set = (expectedSalaryOn: string) => send("PATCH", "/api/cycle", { expectedSalaryOn }, cookie);
    expect((await set(today())).status).toBe(400);
    expect((await set(addDays(today(), -3))).status).toBe(400);
    expect((await set(addDays(today(), 3))).status).toBe(200);
    expect((await currentOf(cookie)).cycle.expectedSalaryOn).toBe(addDays(today(), 3));
  });
});
