import { makeSignature } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { addDays, todayIn } from "../money";
import { createAuth } from "./auth";
import { salaryDay } from "./salary-day";
import { dbOf, type SignedIn } from "./user-check";

/**
 * A practice run while the Worker starts up (SAB-208). The first request a new
 * isolate answers pays for everything done once: building the route table and the
 * body checks, setting up sign-in, compiling each function. Salary day is that first
 * request nearly every time, and it took 79 ms live against the free plan's 10 ms of
 * CPU a request. Start-up has its own, far larger limit, so the same code runs here
 * once on made-up input.
 *
 * It never reaches real data: it runs on a stand-in database that answers from memory
 * and, for the sign-in, on its own Better Auth instance that no request ever uses. The
 * real app only has its route table built, so nothing it keeps can hold the stand-in.
 * Start-up allows no network, random values, or request and answer bodies; the answer
 * is the last thing a route makes, so a part that stops there has done its work.
 */
const ID = "practice";
const ZONE = "Asia/Colombo";
/** Signs only the practice's own cookie, for the instance made below. */
export const SECRET = "practice-only-signs-nothing-real-practice";

/** The real app, for its route table only: no request is ever run through it here. */
type App = Pick<Hono, "router">;

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** A D1 that answers the sign-in's rows and a cycle about to end; every other read finds nothing. */
function standIn(now: number): D1Database {
  const today = todayIn(ZONE, now);
  const signIn: Record<string, unknown> = {
    id: ID,
    token: ID,
    user_id: ID,
    name: ID,
    email: `${ID}@example.com`,
    email_verified: 1,
    created_at: now,
    updated_at: now,
    // Near enough its end that the check also renews it, as on a day's first open.
    expires_at: now + 10 * 86_400_000,
  };
  const cycle = {
    salaryCurrency: "LKR",
    spendingCurrency: "LKR",
    homeTimeZone: ZONE,
    cycleId: uuid(1),
    cycleStartedOn: addDays(today, -30),
    cycleExpectedSalaryOn: today,
    cycleReserveRate: null,
    countingRate: null,
  };
  const answer = (sql: string) => ({
    success: true,
    meta: {},
    results: sql.includes("from settings s") ? [cycle] : [],
  });
  /** Drizzle reads rows as plain values, in the order its SQL names the columns. */
  const values = (sql: string) => {
    const named = /returning (.*)$/s.exec(sql) ?? /^select (.*?) from/s.exec(sql);
    return [...(named?.[1] ?? "").matchAll(/"([^"]+)"/g)].map(([, column]) => signIn[column ?? ""] ?? null);
  };
  const prepare = (sql: string) => {
    const statement = {
      sql,
      bind: () => statement,
      all: async () => answer(sql),
      run: async () => answer(sql),
      raw: async () => [values(sql)],
    };
    return statement;
  };
  const batch = async (statements: { sql: string }[]) => statements.map((s) => answer(s.sql));
  return { prepare, batch } as unknown as D1Database;
}

/** A salary day request; start-up allows no request body, so it hands its text over itself. */
function request(env: Env, body: unknown): Request {
  const headers = { "content-type": "application/json", origin: env.APP_URL };
  const made = new Request(`${env.APP_URL}/api/salary-day`, { method: "POST", headers });
  const text = JSON.stringify(body);
  return Object.defineProperties(made, {
    text: { value: async () => text },
    json: { value: async () => JSON.parse(text) },
  });
}

/** The user check's work for someone signed in: the cookie, the session, the user, the renewal. */
async function practiseSignIn(env: Env) {
  const auth = createAuth({ ...env, BETTER_AUTH_SECRET: SECRET }, new URL(env.APP_URL).origin);
  const { authCookies } = await auth.$context;
  const signed = encodeURIComponent(`${ID}.${await makeSignature(ID, SECRET)}`);
  const headers = new Headers({ cookie: `${authCookies.sessionToken.name}=${signed}` });
  const found = await auth.api.getSession({ headers });
  return found?.user.id;
}

/** The salary day route itself, behind a made-up user. */
async function practiseSalaryDay(env: Env, today: string) {
  const route = new Hono<SignedIn>()
    .basePath("/api")
    .use(async (c, next) => {
      c.set("userId", ID);
      c.set("db", dbOf(c.env.DB));
      c.set("mine", (table) => eq(table.userId, ID));
      await next();
    })
    .route("/", salaryDay)
    .onError((e) => {
      throw e;
    });
  const body = {
    cycleId: uuid(2),
    incomeId: uuid(3),
    salaryMinor: 1_000,
    receivedOn: today,
    expectedSalaryOn: addDays(today, 30),
    commitments: [
      {
        id: uuid(4),
        name: ID,
        plannedMinor: 100,
        dueOn: addDays(today, 5),
        recurringId: uuid(5),
        everyCycle: true,
      },
    ],
    pots: [],
    close: {
      closeId: uuid(6),
      leftoverIncomeId: uuid(7),
      unpaid: [],
      inHandMinor: null,
      toSavingsMinor: 0,
      overspend: null,
    },
  };
  return (await route.fetch(request(env, body), env)).status;
}

/** Runs the three parts; one that stops early leaves the others to run. Says how far each came. */
export async function practise(app: App, live: Env) {
  const now = Date.now();
  const env = { ...live, DB: standIn(now) };
  const part = async <T>(run: () => Promise<T>) => {
    try {
      return await run();
    } catch {
      return undefined;
    }
  };
  return {
    routes: await part(async () => app.router.match("POST", "/api/salary-day")[0].length),
    signedIn: await part(() => practiseSignIn(env)),
    salaryDay: await part(() => practiseSalaryDay(env, todayIn(ZONE, now))),
  };
}

/** For start-up: never throws, since a missed practice only makes the first request slower. */
export async function warmUp(app: App, env: Env): Promise<void> {
  await practise(app, env).catch(() => undefined);
}
