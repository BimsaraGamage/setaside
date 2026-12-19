import { Hono } from "hono";
import * as z from "zod";
import { addDays, checkTold, type TellNames, type Told, toldMinor } from "../money";
import { json } from "./json";
import type { SignedIn } from "./user-check";
import { readForWrite } from "./write-read";

/** The fallback model (SAB-120): small, JSON mode, inside the free daily Neurons. */
export const TELL_MODEL = "@cf/meta/llama-3.1-8b-instruct";

const told = z.object({ text: z.string().trim().min(1).max(300) });

interface Row {
  id: string;
  name: string;
  currency: string;
}

const IN_USE = (table: "place" | "pot" | "card", order: string) =>
  `select id, name, currency from ${table} where user_id = ?1 and archived = 0 order by ${order}`;

/** What one answer may hold: names only from the user's own lists (enums), the amount as said. */
function schemaFor(names: TellNames) {
  const oneOf = (list: { name: string }[]) => ({
    type: ["string", "null"],
    enum: [...list.map((x) => x.name), null],
  });
  return {
    type: "object",
    properties: {
      entries: {
        type: "array",
        items: {
          type: "object",
          properties: {
            kind: {
              type: "string",
              enum: ["spend", "payment", "income", "lent", "borrowed", "gotBack", "none"],
            },
            amount: {
              type: ["string", "null"],
              description: "digits as said, e.g. 1250 or 12.99; null if none",
            },
            currency: { type: "string", enum: currenciesOf(names) },
            daysAgo: { type: "integer", minimum: 0, maximum: 62 },
            pot: oneOf(names.pots),
            place: oneOf(names.places),
            card: oneOf(names.cards),
            bill: oneOf(names.bills),
            person: { type: ["string", "null"] },
            note: { type: ["string", "null"] },
          },
          required: ["kind", "amount", "currency", "daysAgo"],
        },
      },
    },
    required: ["entries"],
  };
}

const currenciesOf = (n: TellNames) => [
  n.spendingCurrency,
  ...(n.salaryCurrency && n.salaryCurrency !== n.spendingCurrency ? [n.salaryCurrency] : []),
];

const answer = z.object({
  entries: z
    .array(
      z.object({
        kind: z.enum(["spend", "payment", "income", "lent", "borrowed", "gotBack", "none"]),
        amount: z
          .string()
          .regex(/^\d+(\.\d+)?$/)
          .nullable()
          .catch(null),
        currency: z.string(),
        daysAgo: z.number().int().min(0).max(62).catch(0),
        pot: z.string().nullish(),
        place: z.string().nullish(),
        card: z.string().nullish(),
        bill: z.string().nullish(),
        person: z.string().trim().max(60).nullish(),
        note: z.string().trim().max(80).nullish(),
      }),
    )
    .min(1)
    .max(5),
});

const PROMPT = `You read one short note about the writer's own money and turn it into entries.
Kinds: spend (money spent on something), payment (paying one of the named bills), income (extra money
received, not salary), lent (writer gave a loan to someone), borrowed (writer took a loan), gotBack
(someone paid back money the writer lent them). Use "none" for anything else (salary, savings, editing).
Pick pot, place, card and bill ONLY from the allowed names, else null. "amount": the digits as said,
with k = thousand and lakh = 100000 worked out (20k -> 20000). daysAgo: 0 for today, 1 for yesterday.
person: the other person's name for lent, borrowed, gotBack. note: a few words on what it was for.`;

/** One answer → checked entries; null when any part is not right (the app then opens the form). */
export function fromAnswer(raw: unknown, names: TellNames): Told[] | null {
  const parsed = answer.safeParse(typeof raw === "string" ? safeJson(raw) : raw);
  if (!parsed.success) return null;
  const out: Told[] = [];
  for (const a of parsed.data.entries) {
    if (a.kind === "none") return null;
    const id = (list: Row[], n: string | null | undefined) =>
      n ? (list.find((x) => x.name === n)?.id ?? "?") : null;
    const amountMinor = a.amount ? toldMinor({ digits: a.amount, power: 0 }, a.currency) : null;
    if (a.amount && amountMinor === null) return null;
    const base = {
      amountMinor,
      currency: a.currency,
      on: addDays(names.today, -a.daysAgo),
      placeId: id(names.places, a.place),
      unsure: [] as string[],
    };
    const note = a.note ? a.note.charAt(0).toUpperCase() + a.note.slice(1) : null;
    let e: Told;
    if (a.kind === "spend")
      e = {
        kind: "spend",
        ...base,
        potId: id(names.pots, a.pot),
        cardId: id(names.cards, a.card),
        note,
        oneOff: false,
      };
    else if (a.kind === "payment")
      e = { kind: "payment", ...base, commitmentId: id(names.bills, a.bill) ?? "?" };
    else if (a.kind === "income") e = { kind: "income", ...base, note };
    else if (a.kind === "gotBack") {
      const p = names.people.find((x) => x.name.toLowerCase() === a.person?.toLowerCase());
      e = { kind: "gotBack", ...base, personId: p?.id ?? "?" };
    } else e = { kind: a.kind, ...base, personName: a.person ?? "" };
    if (checkTold(e, names).length) return null;
    out.push(e);
  }
  return out;
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

/** The model, read from the `AI` binding; the server tests put a stand-in here (they never reach Cloudflare). */
export const tellModel = {
  of: (env: { AI?: Pick<Ai, "run"> }): Pick<Ai, "run"> | undefined => env.AI,
};

/** Workers AI's error once the free daily Neurons are used up. */
const isLimit = (e: unknown) =>
  /\b4006\b|daily free allocation|neurons/i.test(String((e as Error)?.message ?? e));

/**
 * Tell it, the fallback (SAB-120/121): what the rules on the phone could not read
 * goes to a small model on Workers AI, with only the user's own names. The answer is
 * checked against their ids like the rules' entries; nothing is saved here. The model
 * runs only inside the free daily Neurons: past them Cloudflare refuses (Workers Free
 * bills nothing) and the app opens the form. A server with no `AI` binding says so.
 */
export const tellIt = new Hono<SignedIn>().post("/tell-it", json(told), async (c) => {
  const ai = tellModel.of(c.env as { AI?: Ai });
  if (!ai) return c.json({ error: "no_ai" as const }, 503);
  const r = await readForWrite<{
    places: Row[];
    pots: Row[];
    cards: Row[];
    people: Row[];
    bills: (Row & { cardId: string | null })[];
  }>(c, {
    places: [IN_USE("place", "sort_order, created_at, id")],
    pots: [IN_USE("pot", "created_at, id")],
    cards: [IN_USE("card", "created_at, id")],
    people: [
      `select id, person_name as name, currency from person_debt
        where user_id = ?1 and direction = 'lent' and settled_on is null order by made_on, id`,
    ],
    bills: [
      `select c.id, c.name, c.currency, c.card_id as cardId from commitment c
        join (select id from cycle where user_id = ?1 order by started_on desc, created_at desc limit 1) cur
          on cur.id = c.cycle_id
        where c.user_id = ?1 and c.state = 'open' and c.kind in ('bill', 'card_bill', 'plan_payment')
        order by c.due_on, c.id`,
    ],
  });
  if (!r.now) return c.json({ error: "not_set_up" as const }, 404);
  const names: TellNames = {
    today: r.now.today,
    cycleStartedOn: r.now.cycle.startedOn,
    spendingCurrency: r.now.settings.spendingCurrency,
    salaryCurrency: r.now.settings.salaryCurrency,
    pots: r.pots,
    places: r.places,
    cards: r.cards,
    people: r.people,
    bills: r.bills,
  };
  const lists = (label: string, l: Row[]) =>
    `${label}: ${l.map((x) => `${x.name} (${x.currency})`).join(", ") || "none"}`;
  const system = [
    PROMPT,
    `Currencies: ${currenciesOf(names).join(", ")}; default ${names.spendingCurrency}.`,
    lists("Pots", names.pots),
    lists("Places", names.places),
    lists("Cards", names.cards),
    lists("Bills", names.bills),
  ].join("\n");
  let out: unknown;
  try {
    out = await ai.run(
      TELL_MODEL as Parameters<Ai["run"]>[0],
      {
        messages: [
          { role: "system", content: system },
          { role: "user", content: c.req.valid("json").text },
        ],
        response_format: { type: "json_schema", json_schema: schemaFor(names) },
        max_tokens: 400,
        temperature: 0,
      } as never,
    );
  } catch (e) {
    if (isLimit(e)) return c.json({ error: "limit" as const }, 429);
    console.error("tell-it", String((e as Error)?.message ?? e).slice(0, 200));
    return c.json({ error: "unread" as const }, 502);
  }
  const entries = fromAnswer((out as { response?: unknown })?.response ?? out, names);
  if (!entries) return c.json({ error: "unread" as const }, 502);
  return c.json({ entries });
});
