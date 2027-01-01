import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { addDays, suggestSalaryDay, todayIn } from "../../src/money";
import {
  askMessage,
  type BankAsk,
  messageRef,
  type OpenAsk,
  spendIdOf,
} from "../../src/worker/bank-messages";
import { call, signIn } from "./helpers";

/**
 * SAB-119 · Bank messages to add: the phone forwards each bank SMS with an agent key; Setaside
 * reads it into a spend, keeps it as a Day check event (never the message itself) and asks him
 * to add it as it is, change it, or skip it. Made-up shops and amounts only.
 */

const TZ = "Asia/Colombo";

async function setUp(who: "second" | "demo" = "second") {
  const u = await signIn(who);
  for (const t of [
    "day_event",
    "agent_key",
    "person_debt",
    "spend",
    "income",
    "cycle",
    "settings",
    "place",
    "card",
  ]) {
    await env.DB.prepare(`delete from "${t}" where user_id = ?`).bind(u.id).run();
  }
  const today = todayIn(TZ, Date.now());
  const res = await call(
    "/api/first-use",
    {
      method: "POST",
      body: JSON.stringify({
        settingsId: crypto.randomUUID(),
        cycleId: crypto.randomUUID(),
        incomeId: crypto.randomUUID(),
        salaryCurrency: "LKR",
        spendingCurrency: "LKR",
        homeTimeZone: TZ,
        usualPayDay: 25,
        heldMinor: 9_000_000,
        expectedSalaryOn: suggestSalaryDay(today, 25),
      }),
    },
    u.cookie,
  );
  expect(res.status).toBe(201);
  const now = Date.now();
  const bank = crypto.randomUUID();
  const visa = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "insert into place (id, user_id, name, currency, kind, sort_order, archived, created_at, updated_at) values (?, ?, 'Lotus Bank', 'LKR', 'spending', 0, 0, ?, ?)",
    ).bind(bank, u.id, now, now),
    env.DB.prepare(
      "insert into card (id, user_id, name, currency, archived, created_at, updated_at) values (?, ?, 'Visa', 'LKR', 0, ?, ?)",
    ).bind(visa, u.id, now, now),
  ]);
  const made = await call(
    "/api/agent-keys",
    { method: "POST", body: JSON.stringify({ name: "Phone" }) },
    u.cookie,
  );
  expect(made.status).toBe(201);
  const { key } = await made.json<{ key: string }>();
  return { ...u, key, bank, visa };
}

/** What the SMS forwarder posts: its default template, stamps in ms. */
const sms = (key: string, from: string, text: string, receivedStamp = Date.now()) =>
  call("/api/agent/sms", {
    method: "POST",
    headers: { authorization: `Bearer ${key}` },
    body: JSON.stringify({ from, text, sentStamp: receivedStamp - 2000, receivedStamp, sim: "sim1" }),
  });

const asks = async (cookie: string) => {
  const res = await call("/api/bank-asks", {}, cookie);
  expect(res.status).toBe(200);
  return (await res.json<{ asks: OpenAsk[] }>()).asks;
};

/** What was kept, without random ids and clock times: those can hold the card's digits by chance. */
const wordsOf = (kept: unknown) =>
  JSON.stringify(kept).replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|\b\d{13}\b/g, "");

const PURCHASE = "Purchase at TEA HUT for LKR 450.00 on card ending #4321";

describe("bank messages to add (SAB-119)", () => {
  it("one SMS of a spend: kept as an event, asked on Today, Add saves it once, then no longer asked", async () => {
    const u = await setUp();
    const res = await sms(u.key, "LOTUSBANK", PURCHASE);
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ saved: true, asked: true });

    const [ask, ...more] = await asks(u.cookie);
    expect(more).toEqual([]);
    expect(ask).toMatchObject({
      title: "Tea Hut",
      amountMinor: 45000,
      currency: "LKR",
      canAdd: true,
      spend: { amountMinor: 45000, note: "Tea Hut", placeId: u.bank, cardId: null },
    });
    // The same event ref as the laptop sender (SAB-117), so the same message from either is one event.
    const ref = await messageRef(PURCHASE);
    expect(ref).toBe("msg-678a44fc3754108f5079025e75517df16a4ca607");
    // The laptop sender's id stays as it was; Add's is his own.
    expect(await spendIdOf(ref)).toBe("8c5c2625-8b2e-4cef-9995-88c4622617da");
    expect(ask?.spend.id).toBe(await spendIdOf(ref, u.id));

    // The message itself is never kept: no column holds its words or the card's digits.
    const row = await env.DB.prepare("select * from day_event where user_id = ?").bind(u.id).first();
    expect(wordsOf(row)).not.toMatch(/4321|Purchase|TEA HUT/);
    expect(row).toMatchObject({ ref, sender: "LOTUSBANK", asks: 1, kind: "Bank message" });

    // The forwarder retries: the same message again asks nothing new.
    const again = await sms(u.key, "LOTUSBANK", `  ${PURCHASE.replace(" for ", "  for\n")}`);
    expect(await again.json()).toMatchObject({ saved: false, why: "already" });
    expect(await asks(u.cookie)).toHaveLength(1);

    // Add: the notification posts the spend it carries, through the usual route.
    const { id, spentOn, spentAt, amountMinor, note, placeId } = ask?.spend ?? {};
    const add = { id, spentOn, spentAt, amountMinor, note, placeId };
    expect((await call("/api/spends", { method: "POST", body: JSON.stringify(add) }, u.cookie)).status).toBe(
      201,
    );
    expect(await asks(u.cookie)).toEqual([]);
    // Pressed twice (the app and the notification): still one spend.
    const twice = await call("/api/spends", { method: "POST", body: JSON.stringify(add) }, u.cookie);
    expect(twice.status).toBeLessThan(500);
    const n = await env.DB.prepare("select count(*) as n from spend where user_id = ?")
      .bind(u.id)
      .first<{ n: number }>();
    expect(n?.n).toBe(1);
  });

  it("two people get the same message text: each Add saves their own spend", async () => {
    const other = await setUp("demo");
    await sms(other.key, "LOTUSBANK", PURCHASE);
    const [theirs] = await asks(other.cookie);
    const u = await setUp();
    await sms(u.key, "LOTUSBANK", PURCHASE);
    const [ask] = await asks(u.cookie);
    expect(ask?.spend.id).not.toBe(theirs?.spend.id);
    for (const [who, a] of [
      [other, theirs],
      [u, ask],
    ] as const) {
      const add = await call("/api/spends", { method: "POST", body: JSON.stringify(a?.spend) }, who.cookie);
      expect(add.status).toBe(201);
      expect(await asks(who.cookie)).toEqual([]);
    }
  });

  it("added on the phone, then the same message pasted on the laptop: one spend", async () => {
    const u = await setUp();
    await sms(u.key, "LOTUSBANK", PURCHASE);
    const [ask] = await asks(u.cookie);
    expect(
      (await call("/api/spends", { method: "POST", body: JSON.stringify(ask?.spend) }, u.cookie)).status,
    ).toBe(201);
    // What setaside-record sends after its event: the spend named spend:<ref>.
    const laptop = await call("/api/agent/spends", {
      method: "POST",
      headers: { authorization: `Bearer ${u.key}` },
      body: JSON.stringify({
        id: await spendIdOf(await messageRef(PURCHASE)),
        spentOn: ask?.spend.spentOn,
        amountMinor: 45000,
        note: "Tea Hut",
      }),
    });
    expect(laptop.status).toBe(200);
    expect(await laptop.json()).toMatchObject({ already: true });
    const n = await env.DB.prepare("select count(*) as n from spend where user_id = ?")
      .bind(u.id)
      .first<{ n: number }>();
    expect(n?.n).toBe(1);
  });

  it("Skip marks it not needed; it is no longer asked", async () => {
    const u = await setUp();
    await sms(u.key, "LOTUSBANK", PURCHASE);
    const [ask] = await asks(u.cookie);
    const skip = await call(
      `/api/day-check/${ask?.eventId}/mark`,
      { method: "POST", body: JSON.stringify({ mark: "not_needed" }) },
      u.cookie,
    );
    expect(skip.status).toBe(200);
    expect(await asks(u.cookie)).toEqual([]);
  });

  it("a spend he already typed: kept for the Day check, not asked", async () => {
    const u = await setUp();
    const at = Date.now();
    const spentOn = todayIn(TZ, at);
    const typed = await call(
      "/api/spends",
      {
        method: "POST",
        body: JSON.stringify({
          id: crypto.randomUUID(),
          spentOn,
          amountMinor: 45000,
          note: "Tea",
          placeId: u.bank,
        }),
      },
      u.cookie,
    );
    expect(typed.status).toBe(201);
    const res = await sms(u.key, "LOTUSBANK", PURCHASE, at);
    expect(await res.json()).toMatchObject({ saved: true, asked: false });
    expect(await asks(u.cookie)).toEqual([]);
  });

  it("typed after the message came: no longer asked (the Day check sees it)", async () => {
    const u = await setUp();
    const at = Date.now();
    await sms(u.key, "LOTUSBANK", PURCHASE, at);
    expect(await asks(u.cookie)).toHaveLength(1);
    await call(
      "/api/spends",
      {
        method: "POST",
        body: JSON.stringify({ id: crypto.randomUUID(), spentOn: todayIn(TZ, at), amountMinor: 45000 }),
      },
      u.cookie,
    );
    expect(await asks(u.cookie)).toEqual([]);
  });

  it("the bank writes twice about one payment: once one is added, the other is open but looks recorded (SAB-193)", async () => {
    const u = await setUp();
    // Noon of today: the messages below stay on one day whenever this runs.
    const at = Date.parse(`${todayIn(TZ, Date.now())}T12:00:00+05:30`);
    await sms(u.key, "LOTUSBANK", PURCHASE, at);
    await sms(u.key, "LOTUSBANK", "LKR 450.00 debited from A/C xx12 at TEA HUT", at + 60_000);
    await sms(u.key, "LOTUSBANK", "Purchase at BOOK NOOK for LKR 990.00 approved", at + 60_000);
    // The same amount from another shop, hours later: a payment of its own.
    await sms(u.key, "LOTUSBANK", "Purchase at JUICE BAR for LKR 450.00 approved", at + 3 * 3_600_000);
    const open = await asks(u.cookie);
    expect(open).toHaveLength(4);
    expect(open.filter((a) => a.looksRecorded)).toEqual([]);

    const first = open.find((a) => a.title === "Tea Hut");
    const { id, spentOn, spentAt, amountMinor, note, placeId } = first?.spend ?? {};
    const add = { id, spentOn, spentAt, amountMinor, note, placeId };
    expect((await call("/api/spends", { method: "POST", body: JSON.stringify(add) }, u.cookie)).status).toBe(
      201,
    );
    const left = await asks(u.cookie);
    expect(left.map((a) => [a.title, a.looksRecorded]).sort()).toEqual([
      ["Book Nook", false],
      ["Juice Bar", false],
      ["Tea Hut", true],
    ]);
  });

  it("not a spend (money in, a code): answered 200 so the phone does not retry, nothing kept", async () => {
    const u = await setUp();
    for (const text of [
      "Your A/C ****9876 has been credited with LKR 150,000.00.",
      "Your OTP for the purchase of LKR 450.00 at TEA HUT is 482913.",
    ]) {
      const res = await sms(u.key, "LOTUSBANK", text);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ saved: false, why: "not_a_spend" });
    }
    const n = await env.DB.prepare("select count(*) as n from day_event where user_id = ?")
      .bind(u.id)
      .first<{ n: number }>();
    expect(n?.n).toBe(0);
  });

  it("a card named in the message; and the next message from a sender takes the place he picked last time", async () => {
    const u = await setUp();
    await sms(u.key, "ORCHID", "Purchase at BOOK NOOK for LKR 990.00 on your Visa card ending 1111");
    let [ask] = await asks(u.cookie);
    expect(ask?.spend).toMatchObject({ cardId: u.visa, placeId: null });

    // A sender with no name of his: nothing picked; he changes it to Lotus Bank and adds it.
    await sms(u.key, "NEWBANK", "LKR 300.00 debited from A/C xx12 for BUS PASS");
    [ask] = (await asks(u.cookie)).filter((a) => a.amountMinor === 30000);
    expect(ask?.spend).toMatchObject({ placeId: null, cardId: null });
    const added = await call(
      "/api/spends",
      {
        method: "POST",
        body: JSON.stringify({
          ...ask?.spend,
          placeId: u.bank,
          cardId: undefined,
          spentAt: ask?.spend.spentAt ?? undefined,
        }),
      },
      u.cookie,
    );
    expect(added.status).toBe(201);
    await sms(u.key, "NEWBANK", "LKR 120.00 debited from A/C xx12 for PARKING");
    [ask] = (await asks(u.cookie)).filter((a) => a.amountMinor === 12000);
    expect(ask?.spend.placeId).toBe(u.bank);
  });

  it("a dollar message can't be added as it is: asked to fill it in", async () => {
    const u = await setUp();
    await sms(u.key, "LOTUSBANK", "Purchase at WEB HOSTING CO for USD 12.99 approved");
    const [ask] = await asks(u.cookie);
    expect(ask).toMatchObject({ currency: "USD", canAdd: false });
    const message = askMessage(ask as BankAsk);
    expect(message.body).toMatch(/fill it in/);
  });

  it("the notification: amount and shop in the title, no card numbers; a tap opens it", async () => {
    const u = await setUp();
    await sms(u.key, "LOTUSBANK", PURCHASE);
    const [ask] = await asks(u.cookie);
    const message = askMessage(ask as BankAsk);
    expect(message).toMatchObject({ url: `/?ask=${ask?.eventId}`, tag: `ask-${ask?.eventId}` });
    expect(message.title).toMatch(/Tea Hut\?$/);
    expect(wordsOf(message)).not.toMatch(/4321/);
  });

  it("without the agent key: refused", async () => {
    const res = await call("/api/agent/sms", {
      method: "POST",
      body: JSON.stringify({ from: "X", text: PURCHASE }),
    });
    expect(res.status).toBe(401);
  });

  it("a wrong body: 400", async () => {
    const u = await setUp();
    const res = await call("/api/agent/sms", {
      method: "POST",
      headers: { authorization: `Bearer ${u.key}` },
      body: JSON.stringify({ text: PURCHASE }),
    });
    expect(res.status).toBe(400);
  });
});

/** What the app posts after Android's Share › Setaside hands it a message (SAB-118). */
const share = (cookie: string | undefined, text: string) =>
  call("/api/bank-share", { method: "POST", body: JSON.stringify({ text }) }, cookie);

describe("a bank message shared from the phone (SAB-118)", () => {
  it("is read like a forwarded one: kept as an event, the ask comes back to open the sheet, no push", async () => {
    const u = await setUp();
    const res = await share(u.cookie, PURCHASE);
    expect(res.status).toBe(201);
    const body = await res.json<{ saved: boolean; ask: BankAsk }>();
    expect(body).toMatchObject({
      saved: true,
      ask: {
        title: "Tea Hut",
        amountMinor: 45000,
        currency: "LKR",
        canAdd: true,
        spend: { note: "Tea Hut", cardId: null },
      },
    });
    // The same ref and spend id as a forwarded or chat-sent copy: one message is one event, one spend.
    const ref = await messageRef(PURCHASE);
    expect(body.ask.spend.id).toBe(await spendIdOf(ref, u.id));
    const row = await env.DB.prepare("select * from day_event where user_id = ?").bind(u.id).first();
    expect(row).toMatchObject({ ref, kind: "Bank message", sender: "Shared", asks: 1 });
    expect(wordsOf(row)).not.toMatch(/4321|Purchase|TEA HUT/);
    // Left open, it waits on Today like any other.
    expect((await asks(u.cookie)).map((a) => a.eventId)).toEqual([body.ask.eventId]);
  });

  it("the same message forwarded first, then shared: one event; the open ask is given back", async () => {
    const u = await setUp();
    await sms(u.key, "LOTUSBANK", PURCHASE);
    const [forwarded] = await asks(u.cookie);
    const res = await share(u.cookie, PURCHASE);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      saved: false,
      why: "already",
      ask: { eventId: forwarded?.eventId },
    });
    const n = await env.DB.prepare("select count(*) as n from day_event where user_id = ?")
      .bind(u.id)
      .first<{ n: number }>();
    expect(n?.n).toBe(1);
  });

  it("shared again after it was added: already in, no ask", async () => {
    const u = await setUp();
    const first = await (await share(u.cookie, PURCHASE)).json<{ ask: BankAsk }>();
    const { id, spentOn, amountMinor, note } = first.ask.spend;
    const add = await call(
      "/api/spends",
      { method: "POST", body: JSON.stringify({ id, spentOn, amountMinor, note }) },
      u.cookie,
    );
    expect(add.status).toBe(201);
    const again = await share(u.cookie, PURCHASE);
    expect(await again.json()).toEqual({ saved: false, why: "already", ask: null });
  });

  it("typed in already that day: kept for the Day check, nothing to add", async () => {
    const u = await setUp();
    const today = todayIn(TZ, Date.now());
    const typed = { id: crypto.randomUUID(), spentOn: today, amountMinor: 45000, note: "tea" };
    expect(
      (await call("/api/spends", { method: "POST", body: JSON.stringify(typed) }, u.cookie)).status,
    ).toBe(201);
    const res = await share(u.cookie, PURCHASE);
    expect(await res.json()).toEqual({ saved: true, ask: null });
    expect(await asks(u.cookie)).toEqual([]);
  });

  it("not a spend (a code, money in): nothing kept", async () => {
    const u = await setUp();
    for (const text of ["Your OTP is 482913. Do not share it.", "LKR 5,000.00 credited to A/C xx12"]) {
      const res = await share(u.cookie, text);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ saved: false, why: "not_a_spend" });
    }
    const n = await env.DB.prepare("select count(*) as n from day_event where user_id = ?")
      .bind(u.id)
      .first<{ n: number }>();
    expect(n?.n).toBe(0);
  });

  it("signed out: refused; an agent key opens it neither; an empty text: 400", async () => {
    const u = await setUp();
    expect((await share(undefined, PURCHASE)).status).toBe(401);
    const keyed = await call("/api/bank-share", {
      method: "POST",
      headers: { authorization: `Bearer ${u.key}` },
      body: JSON.stringify({ text: PURCHASE }),
    });
    expect(keyed.status).toBe(401);
    expect((await share(u.cookie, "   ")).status).toBe(400);
  });

  it("the share target opened without the app's helper: sent back to the app, nothing read", async () => {
    const res = await call("/api/share", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ text: PURCHASE }).toString(),
      redirect: "manual",
    });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/?shared=lost");
  });
});

describe("what the bank says is left on the card (SAB-212)", () => {
  /** A made-up purchase on his only card that says what is left, its day and time as the bank writes them. */
  const bought = (shop: string, minutesAgo = 1) => {
    const at = new Date(Date.now() - minutesAgo * 60_000);
    const day = todayIn(TZ, at.getTime());
    const time = at.toLocaleTimeString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
    const said = `${day.split("-").reverse().join("/")} ${time}`;
    const text = `Purchase at ${shop} for LKR 650.00 on ${said} has been authorised on your credit card #4321 Card AVL BAL 90,000.00`;
    return { text, at: `${day} ${time}` };
  };
  const left = (at: string) => ({ bankLeftMinor: 9_000_000, bankLeftAt: at });
  const none = { bankLeftMinor: null, bankLeftAt: null };
  const post = (cookie: string, spend: object) =>
    call("/api/spends", { method: "POST", body: JSON.stringify(spend) }, cookie);
  const patch = (cookie: string, id: string, change: object) =>
    call(`/api/spends/${id}`, { method: "PATCH", body: JSON.stringify(change) }, cookie);
  type Now = {
    spends: { id: string; bankLeftMinor: number | null; bankLeftAt: string | null }[];
    cards: { bankBefore: unknown; paidBefore: unknown; earlierMinor: number }[];
  };
  const current = async (cookie: string) => (await call("/api/current", {}, cookie)).json<Now>();

  it("forwarded: waits with the ask, kept once Add saves the spend", async () => {
    const u = await setUp();
    const m = bought("TEA HUT");
    expect((await sms(u.key, "LOTUSBANK", m.text)).status).toBe(201);
    expect((await current(u.cookie)).spends).toEqual([]);
    const [ask] = await asks(u.cookie);
    expect(ask?.spend).toMatchObject({ cardId: u.visa, ...left(m.at) });
    expect((await post(u.cookie, ask?.spend ?? {})).status).toBe(201);
    expect((await current(u.cookie)).spends).toMatchObject([left(m.at)]);
    // Only the amount and when: no words of the message, no card digits.
    const row = await env.DB.prepare("select * from spend where user_id = ?").bind(u.id).first();
    expect(wordsOf(row)).not.toMatch(/4321|authorised|AVL/);
  });

  it("shared: the moment is the message's own; with no day in it there is none", async () => {
    const u = await setUp();
    const m = bought("TEA HUT", 90);
    const { ask } = await (await share(u.cookie, m.text)).json<{ ask: BankAsk }>();
    expect(ask.spend).toMatchObject(left(m.at));
    const undated = m.text.replace(/ on \S+ \S+ has/, " has").replace("650", "750");
    expect((await (await share(u.cookie, undated)).json<{ ask: BankAsk }>()).ask.spend).toMatchObject(none);
  });

  it("skipped, or typed by hand before it came: nothing of it is kept", async () => {
    const u = await setUp();
    await sms(u.key, "LOTUSBANK", bought("TEA HUT").text);
    const [ask] = await asks(u.cookie);
    const mark = JSON.stringify({ mark: "not_needed" });
    await call(`/api/day-check/${ask?.eventId}/mark`, { method: "POST", body: mark }, u.cookie);
    const { id, spentOn, amountMinor, note } = ask?.spend ?? {};
    await post(u.cookie, { id: crypto.randomUUID(), spentOn, amountMinor, note, cardId: u.visa });
    await sms(u.key, "LOTUSBANK", bought("TEA HUT", 2).text);
    const { results } = await env.DB.prepare(
      "select bank_left_minor as bankLeftMinor, bank_left_at as bankLeftAt from day_event where user_id = ?",
    )
      .bind(u.id)
      .all();
    expect(id).toBeTruthy();
    expect(results[0]).toEqual(none);
    expect((await current(u.cookie)).spends).toMatchObject([none]);
  });

  it("goes with its card: another card empties it, an Undo brings it back; other changes keep it", async () => {
    const u = await setUp();
    const now = Date.now();
    const amex = crypto.randomUUID();
    await env.DB.prepare(
      "insert into card (id, user_id, name, currency, archived, created_at, updated_at) values (?, ?, 'Amex', 'LKR', 0, ?, ?)",
    )
      .bind(amex, u.id, now, now)
      .run();
    const at = `${todayIn(TZ, now)} 00:01`;
    const id = crypto.randomUUID();
    const body = { id, spentOn: todayIn(TZ, now), amountMinor: 100, cardId: u.visa, ...left(at) };
    expect((await post(u.cookie, body)).status).toBe(201);
    const kept = async () => (await current(u.cookie)).spends[0];
    expect((await patch(u.cookie, id, { amountMinor: 200 })).status).toBe(200);
    expect(await kept()).toMatchObject(left(at));
    expect((await patch(u.cookie, id, { cardId: amex })).status).toBe(200);
    expect(await kept()).toMatchObject(none);
    expect((await patch(u.cookie, id, { cardId: u.visa, ...left(at) })).status).toBe(200);
    expect(await kept()).toMatchObject(left(at));
    expect((await patch(u.cookie, id, { cardId: null, ...left(at) })).status).toBe(200);
    expect(await kept()).toMatchObject(none);
  });

  it("a wrong or missing figure never stops the spend", async () => {
    const u = await setUp();
    const spentOn = todayIn(TZ, Date.now());
    for (const wrong of [
      {},
      { bankLeftMinor: -5, bankLeftAt: spentOn },
      { bankLeftMinor: "5", bankLeftAt: spentOn },
      { bankLeftMinor: 5, bankLeftAt: "yesterday" },
      { bankLeftMinor: 5 },
    ]) {
      const body = { id: crypto.randomUUID(), spentOn, amountMinor: 100, cardId: u.visa, ...wrong };
      expect((await post(u.cookie, body)).status).toBe(201);
    }
    for (const s of (await current(u.cookie)).spends) expect(s).toMatchObject(none);
  });

  it("after a salary day the card still has its newest figure and bill payment", async () => {
    const u = await setUp();
    const today = todayIn(TZ, Date.now());
    const add = (amountMinor: number, bankLeftMinor: number, bankLeftAt: string) =>
      post(u.cookie, {
        id: crypto.randomUUID(),
        spentOn: today,
        amountMinor,
        cardId: u.visa,
        bankLeftMinor,
        bankLeftAt,
      });
    // Entered last, but with no time: not newer than one of that day with a time.
    await add(100, 777, `${today} 09:30`);
    await add(200, 888, today);
    expect((await current(u.cookie)).cards).toMatchObject([{ bankBefore: null, paidBefore: null }]);
    const now = Date.now() + 1000;
    await env.DB.prepare(
      "insert into cycle (id, user_id, started_on, expected_salary_on, created_at, updated_at) values (?, ?, ?, ?, ?, ?)",
    )
      .bind(crypto.randomUUID(), u.id, addDays(today, 1), addDays(today, 30), now, now)
      .run();
    expect((await current(u.cookie)).cards).toMatchObject([
      { earlierMinor: 300, bankBefore: { minor: 777, at: `${today} 09:30` }, paidBefore: null },
    ]);
  });
});
