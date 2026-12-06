import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { addDays, todayIn } from "../../src/money";
import { call, signIn } from "./helpers";

// SAB-91 · Split a bill in one step, with a back-by date for each person (spec 9).

const TZ = "Asia/Colombo";
const today = () => todayIn(TZ, Date.now());
const id = () => crypto.randomUUID();

interface Current {
  spends: { id: string; amountMinor: number; note: string | null; placeId: string | null; oneOff: boolean }[];
  incomes: {
    id: string;
    kind: string;
    amountMinor: number;
    toSavingsMinor: number;
    placeId: string | null;
  }[];
  people: {
    id: string;
    personName: string;
    direction: string;
    amountMinor: number;
    backBy: string | null;
    backMinor: number;
    incomeId: string | null;
  }[];
  commitments: {
    id: string;
    kind: string;
    name: string;
    plannedMinor: number;
    dueOn: string;
    personDebtId: string | null;
  }[];
  places: { id: string; name: string; balanceMinor: number | null; movedMinor: number }[];
}

const send = (method: string, path: string, body: unknown, cookie: string) =>
  call(path, { method, body: body === undefined ? undefined : JSON.stringify(body) }, cookie);

/** A fresh user with first use done 20 days ago (Rs 90,000 held) and a place "In hand" holding Rs 20,000. */
async function setUp() {
  const u = await signIn("second");
  for (const t of ["person_debt", "place", "recurring_commitment", "pot", "cycle", "settings"]) {
    await env.DB.prepare(`delete from "${t}" where user_id = ?`).bind(u.id).run();
  }
  const cycleId = id();
  const res = await send(
    "POST",
    "/api/first-use",
    {
      settingsId: id(),
      cycleId,
      incomeId: id(),
      salaryCurrency: "LKR",
      spendingCurrency: "LKR",
      homeTimeZone: TZ,
      usualPayDay: 25,
      heldMinor: 9_000_000,
      expectedSalaryOn: addDays(today(), 10),
    },
    u.cookie,
  );
  expect(res.status).toBe(201);
  await env.DB.prepare("update cycle set started_on = ? where id = ?")
    .bind(addDays(today(), -20), cycleId)
    .run();
  const placeId = id();
  const p = await send(
    "POST",
    "/api/places",
    { id: placeId, name: "In hand", balance: { id: id(), amountMinor: 2_000_000 } },
    u.cookie,
  );
  expect(p.status).toBe(201);
  const current = async () => (await call("/api/current", {}, u.cookie)).json<Current>();
  return { ...u, placeId, current };
}

const byMe = (placeId: string, more: Record<string, unknown> = {}) => ({
  id: id(),
  what: "Drinks night food",
  on: today(),
  totalMinor: 809_259,
  myShareMinor: 269_755,
  spendId: id(),
  placeId,
  paidBy: { kind: "me" },
  shares: [
    { id: id(), personName: " Janith ", amountMinor: 269_752, backBy: addDays(today(), 7) },
    { id: id(), personName: "Niyomal", amountMinor: 269_752, backBy: null },
  ],
  ...more,
});

describe("Split a bill paid by me (SAB-91)", () => {
  it("my share is a one-off spend and each other share is money lent, all out of one place", async () => {
    const { cookie, placeId, current } = await setUp();
    const b = byMe(placeId);
    expect((await send("POST", "/api/splits", b, cookie)).status).toBe(201);
    const cur = await current();
    expect(cur.spends.find((s) => s.id === b.spendId)).toEqual(
      expect.objectContaining({ amountMinor: 269_755, note: "Drinks night food", placeId, oneOff: true }),
    );
    const lent = cur.people.map((p) => [p.personName, p.direction, p.amountMinor, p.backBy]);
    expect(lent.sort((a, b) => String(a[0]).localeCompare(String(b[0])))).toEqual([
      ["Janith", "lent", 269_752, addDays(today(), 7)],
      ["Niyomal", "lent", 269_752, null],
    ]);
    // The whole bill left the place.
    const hand = cur.places.find((p) => p.id === placeId);
    expect((hand?.balanceMinor ?? 0) + (hand?.movedMinor ?? 0)).toBe(2_000_000 - 809_259);
  });

  it("is refused when the shares do not add up to the total, and nothing is saved", async () => {
    const { cookie, placeId, current } = await setUp();
    const r = await send("POST", "/api/splits", byMe(placeId, { myShareMinor: 100_000 }), cookie);
    expect(r.status).toBe(400);
    expect((await r.json<{ problems: string[] }>()).problems).toEqual(["sum"]);
    const cur = await current();
    expect(cur.people).toEqual([]);
    expect(cur.spends).toEqual([]);
  });

  it("Undo deletes the split's entries as one; once someone paid back, it is refused", async () => {
    const { cookie, placeId, current } = await setUp();
    const b = byMe(placeId);
    expect((await send("POST", "/api/splits", b, cookie)).status).toBe(201);
    expect((await send("DELETE", `/api/splits/${b.id}`, undefined, cookie)).status).toBe(200);
    let cur = await current();
    expect(cur.people).toEqual([]);
    expect(cur.spends).toEqual([]);

    const again = byMe(placeId);
    expect((await send("POST", "/api/splits", again, cookie)).status).toBe(201);
    const janith = again.shares[0]?.id;
    const back = { id: id(), amountMinor: 269_752, toSavingsMinor: 0 };
    expect((await send("POST", `/api/people/${janith}/back`, back, cookie)).status).toBe(201);
    expect((await send("DELETE", `/api/splits/${again.id}`, undefined, cookie)).status).toBe(409);
    cur = await current();
    expect(cur.people).toHaveLength(2);
  });

  it("an unknown split is not found", async () => {
    const { cookie } = await setUp();
    expect((await send("DELETE", `/api/splits/${id()}`, undefined, cookie)).status).toBe(404);
  });
});

describe("Split a bill someone else paid (SAB-91)", () => {
  it("my share is a spend from no place, and I owe it to the payer by the back-by date", async () => {
    const { cookie, placeId, current } = await setUp();
    const debtId = id();
    const incomeId = id();
    const paybackId = id();
    const b = {
      id: id(),
      what: "Bottles",
      on: today(),
      totalMinor: 1_200_000,
      myShareMinor: 300_000,
      spendId: id(),
      // Ignored: someone else paid, no place moves.
      placeId,
      paidBy: {
        kind: "other",
        personName: "Shameera",
        backBy: addDays(today(), 3),
        debtId,
        incomeId,
        paybackId,
      },
      shares: [],
    };
    expect((await send("POST", "/api/splits", b, cookie)).status).toBe(201);
    const cur = await current();
    expect(cur.spends.find((s) => s.id === b.spendId)?.placeId).toBeNull();
    expect(cur.people).toEqual([
      expect.objectContaining({
        id: debtId,
        personName: "Shameera",
        direction: "borrowed",
        amountMinor: 300_000,
        incomeId,
      }),
    ]);
    expect(cur.incomes.find((i) => i.id === incomeId)).toEqual(
      expect.objectContaining({ kind: "borrowed", amountMinor: 300_000, toSavingsMinor: 0, placeId: null }),
    );
    expect(cur.commitments.find((k) => k.id === paybackId)).toEqual(
      expect.objectContaining({
        kind: "person_payback",
        name: "Pay back Shameera",
        plannedMinor: 300_000,
        dueOn: addDays(today(), 3),
        personDebtId: debtId,
      }),
    );
    const hand = cur.places.find((p) => p.id === placeId);
    expect((hand?.balanceMinor ?? 0) + (hand?.movedMinor ?? 0)).toBe(2_000_000);

    // Undo takes the spend, the entry, its income and its payback.
    expect((await send("DELETE", `/api/splits/${b.id}`, undefined, cookie)).status).toBe(200);
    const after = await current();
    expect(after.people).toEqual([]);
    expect(after.spends).toEqual([]);
    expect(after.incomes.find((i) => i.id === incomeId)).toBeUndefined();
    expect(after.commitments.find((k) => k.id === paybackId)).toBeUndefined();
  });
});

describe("a back-by date on I lent money (SAB-91)", () => {
  it("is saved with the entry; money borrowed has none", async () => {
    const { cookie, current } = await setUp();
    const lend = {
      id: id(),
      direction: "lent",
      personName: "Nimal",
      amountMinor: 500_000,
      backBy: addDays(today(), 5),
    };
    expect((await send("POST", "/api/people", lend, cookie)).status).toBe(201);
    expect((await current()).people[0]?.backBy).toBe(addDays(today(), 5));
    const borrow = { ...lend, id: id(), direction: "borrowed", incomeId: id() };
    expect((await send("POST", "/api/people", borrow, cookie)).status).toBe(400);
  });
});

// SAB-100 · Several friends paid one bill; the money I collect is kept for paying them back.

interface Kept {
  commitments: { id: string; kind: string; name: string; keptMinor: number; plannedMinor: number }[];
  incomes: { id: string; kind: string; amountMinor: number; placeId: string | null }[];
  people: {
    id: string;
    personName: string;
    direction: string;
    amountMinor: number;
    splitId: string | null;
    gotBack: { id: string; keptMinor: number; keptForId: string | null }[];
  }[];
  splits: { id: string; what: string; totalMinor: number | null }[];
}
type Now = Omit<Current, keyof Kept> & Kept;

/** The real bill: Rs 25,137.64, Dilka paid Rs 18,882.70 and Shameera Rs 6,254.94; my share Rs 3,948.50. */
const bySeveral = (backBy = addDays(today(), 14)) => {
  const payer = (personName: string, amountMinor: number) => ({
    personName,
    amountMinor,
    backBy,
    debtId: id(),
    incomeId: id(),
    paybackId: id(),
  });
  return {
    id: id(),
    what: "Drinks night",
    on: today(),
    totalMinor: 2_513_764,
    myShareMinor: 394_850,
    spendId: id(),
    paidBy: { kind: "several", payers: [payer("Dilka", 1_888_270), payer("Shameera", 625_494)] },
    shares: [
      { id: id(), personName: "Janith", amountMinor: 1_059_457, backBy: addDays(today(), 7) },
      { id: id(), personName: "Niyomal", amountMinor: 1_059_457, backBy: null },
    ],
  };
};

describe("Split a bill several friends paid (SAB-100)", () => {
  it("each payer gets money borrowed with a payback; the others' shares are lent; one split row", async () => {
    const { cookie, placeId, current } = await setUp();
    const now = async () => (await current()) as unknown as Now;
    const b = bySeveral();
    expect((await send("POST", "/api/splits", b, cookie)).status).toBe(201);
    const cur = await now();
    const spends = (cur as unknown as Current).spends;
    expect(spends.find((s) => s.id === b.spendId)).toEqual(
      expect.objectContaining({ amountMinor: 394_850, placeId: null, oneOff: true }),
    );
    const rows = cur.people.map((p) => [p.personName, p.direction, p.amountMinor, p.splitId]);
    expect(rows.sort((x, y) => String(x[0]).localeCompare(String(y[0])))).toEqual([
      ["Dilka", "borrowed", 1_888_270, b.id],
      ["Janith", "lent", 1_059_457, b.id],
      ["Niyomal", "lent", 1_059_457, b.id],
      ["Shameera", "borrowed", 625_494, b.id],
    ]);
    for (const p of b.paidBy.payers) {
      expect(cur.commitments.find((k) => k.id === p.paybackId)).toEqual(
        expect.objectContaining({ kind: "person_payback", name: `Pay back ${p.personName}`, keptMinor: 0 }),
      );
      expect(cur.incomes.find((i) => i.id === p.incomeId)).toEqual(
        expect.objectContaining({ kind: "borrowed", amountMinor: p.amountMinor, placeId: null }),
      );
    }
    expect(cur.splits).toEqual([
      expect.objectContaining({ id: b.id, what: "Drinks night", totalMinor: 2_513_764 }),
    ]);
    // No place moved: the friends paid.
    const hand = (cur as unknown as Current).places.find((p) => p.id === placeId);
    expect((hand?.balanceMinor ?? 0) + (hand?.movedMinor ?? 0)).toBe(2_000_000);

    expect((await send("DELETE", `/api/splits/${b.id}`, undefined, cookie)).status).toBe(200);
    const after = await now();
    expect(after.people).toEqual([]);
    expect(after.splits).toEqual([]);
    expect(after.commitments.filter((k) => k.kind === "person_payback")).toEqual([]);
  });

  it("is refused when the payers do not add up to the total, or a payer is named twice", async () => {
    const { cookie, current } = await setUp();
    const short = bySeveral();
    const first = short.paidBy.payers[0];
    if (first) first.amountMinor -= 1;
    const r = await send("POST", "/api/splits", short, cookie);
    expect(r.status).toBe(400);
    expect((await r.json<{ problems: string[] }>()).problems).toContain("payers_sum");
    const twice = bySeveral();
    const second = twice.paidBy.payers[1];
    if (second) second.personName = " dilka ";
    expect((await send("POST", "/api/splits", twice, cookie)).status).toBe(400);
    const cur = (await current()) as unknown as Now;
    expect(cur.people).toEqual([]);
    expect(cur.splits).toEqual([]);
  });

  it("money got back can be kept for a coming-up payback; Undo of it gives the room back", async () => {
    const { cookie, placeId, current } = await setUp();
    const now = async () => (await current()) as unknown as Now;
    const b = bySeveral();
    expect((await send("POST", "/api/splits", b, cookie)).status).toBe(201);
    const janith = b.shares[0]?.id;
    const niyomal = b.shares[1]?.id;
    const dilka = b.paidBy.payers[0];
    const keep = (minor: number, commitmentId = dilka?.paybackId) => ({ commitmentId, minor });
    const back = (more: Record<string, unknown>) => ({
      id: id(),
      amountMinor: 1_059_457,
      toSavingsMinor: 0,
      placeId,
      ...more,
    });

    // More than came back, below zero, or nothing: refused.
    for (const k of [keep(1_059_458), keep(-1), keep(0)]) {
      expect((await send("POST", `/api/people/${janith}/back`, back({ keep: k }), cookie)).status).toBe(400);
    }
    // Kept for a commitment that is not a payback: refused.
    const bill = id();
    const rent = { id: bill, name: "Rent", kind: "bill", plannedMinor: 100_000, dueOn: addDays(today(), 14) };
    expect((await send("POST", "/api/commitments", rent, cookie)).status).toBe(201);
    expect(
      (await send("POST", `/api/people/${janith}/back`, back({ keep: keep(1, bill) }), cookie)).status,
    ).toBe(400);

    const got = back({ keep: keep(1_059_457) });
    expect((await send("POST", `/api/people/${janith}/back`, got, cookie)).status).toBe(201);
    let cur = await now();
    expect(cur.commitments.find((k) => k.id === dilka?.paybackId)?.keptMinor).toBe(1_059_457);
    expect(cur.people.find((p) => p.id === janith)?.gotBack).toEqual([
      expect.objectContaining({ id: got.id, keptMinor: 1_059_457, keptForId: dilka?.paybackId }),
    ]);
    // Undo of the split is refused while money is kept for one of its paybacks.
    expect((await send("DELETE", `/api/splits/${b.id}`, undefined, cookie)).status).toBe(409);

    // Niyomal's back can keep only the room left on Dilka's payback.
    const room = 1_888_270 - 1_059_457;
    expect(
      (await send("POST", `/api/people/${niyomal}/back`, back({ keep: keep(room + 1) }), cookie)).status,
    ).toBe(400);

    // Undo of Janith's back takes the kept money off the payback again.
    expect((await send("DELETE", `/api/incomes/${got.id}`, undefined, cookie)).status).toBe(200);
    cur = await now();
    expect(cur.commitments.find((k) => k.id === dilka?.paybackId)?.keptMinor).toBe(0);
  });

  it("a payback due before salary day takes no kept money (it is set aside already)", async () => {
    const { cookie, placeId } = await setUp();
    const b = bySeveral(addDays(today(), 3));
    expect((await send("POST", "/api/splits", b, cookie)).status).toBe(201);
    const got = {
      id: id(),
      amountMinor: 1_000,
      toSavingsMinor: 0,
      placeId,
      keep: { commitmentId: b.paidBy.payers[0]?.paybackId, minor: 1_000 },
    };
    const r = await send("POST", `/api/people/${b.shares[0]?.id}/back`, got, cookie);
    expect(r.status).toBe(400);
    expect((await r.json<{ problems: string[] }>()).problems).toContain("keep");
  });
});
