import { env as workerEnv } from "cloudflare:workers";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono, type MiddlewareHandler } from "hono";
import { agentCheck } from "./agent-check";
import { agentKeys, agentRoutes } from "./agent-keys";
import { getAuth, googleConfigured } from "./auth";
import { bankAsks, bankShare, shareTarget } from "./bank-messages";
import { cards } from "./cards";
import { commitments } from "./commitments";
import { conversions } from "./conversions";
import { dayCheckRoutes } from "./day-check";
import { dayChoices } from "./day-choices";
import { deleteAccount } from "./delete-account";
import { dataExport } from "./export";
import { feedbackRoutes } from "./feedback";
import { firstUse } from "./first-use";
import { freeMoneyRoutes } from "./free-money";
import { clearOldAsks, helperAsks, helperRoutes } from "./helper-asks";
import { type Helper, helperCheck } from "./helper-check";
import { past } from "./past";
import { payments } from "./payments";
import { people } from "./people";
import { places } from "./places";
import { plans } from "./plans";
import { pots } from "./pots";
import { prepayments } from "./prepayments";
import { push } from "./push";
import { MAX_PUSHES_PER_RUN, sendReminders } from "./reminders-cron";
import { salaryDay } from "./salary-day";
import { savings } from "./savings";
import { savingsGoals } from "./savings-goals";
import { spends } from "./spends";
import { splits } from "./splits";
import { tellWhatWorks } from "./told-works";
import { type SignedIn, userCheck } from "./user-check";
import { warmUp } from "./warm-up";

export type Bindings = Env;

/** Routes anyone can call. Everything else is behind the user check (see the shared server test). */
export const PUBLIC_ROUTES = [
  "/api/health",
  "/api/sign-in-options",
  "/api/auth/*",
  // The share target's fallback (SAB-118): only sends the phone back to the app, reads nothing.
  "/api/share",
] as const;

/** Every answer names the build that made it, so an app left open sees a newer release (SAB-92, spec 11). */
export const buildHeader: MiddlewareHandler = async (c, next) => {
  await next();
  c.res.headers.set("x-setaside-build", __BUILD_ID__);
};

/** Private API: every route here runs behind the one shared user check. */
const signedIn = new Hono<SignedIn>()
  .use(userCheck)
  .get("/me", (c) => c.json({ user: c.var.user }))
  .route("/", firstUse)
  .route("/", spends)
  .route("/", commitments)
  .route("/", payments)
  .route("/", pots)
  .route("/", dayChoices)
  .route("/", savings)
  .route("/", freeMoneyRoutes)
  .route("/", prepayments)
  .route("/", savingsGoals)
  .route("/", conversions)
  .route("/", cards)
  .route("/", plans)
  .route("/", people)
  .route("/", splits)
  .route("/", places)
  .route("/", past)
  .route("/", push)
  .route("/", dataExport)
  .route("/", feedbackRoutes)
  .route("/", deleteAccount)
  .route("/", salaryDay)
  .route("/", agentKeys)
  .route("/", dayCheckRoutes)
  .route("/", bankAsks)
  .route("/", bankShare)
  .route("/", helperAsks);

/**
 * Agent API (ADR 0005): every route here runs behind the agent check, which takes an
 * agent key and never a session. It is added before the signed-in part, so the user
 * check never runs for it; the user check takes no key, so a key opens nothing else.
 */
const agent = new Hono<SignedIn>().use(agentCheck).route("/", agentRoutes);

/** The laptop helper's API (ADR 0009): behind the helper check, which takes only a helper key. */
const helper = new Hono<Helper>().use(helperCheck).route("/", helperRoutes);

const app = new Hono<{ Bindings: Bindings }>()
  .basePath("/api")
  .use(buildHeader)
  .get("/health", async (c) => {
    const db = drizzle(c.env.DB);
    const row = await db.get<{ ok: number }>(sql`select 1 as ok`);
    return c.json({ app: "setaside", database: row?.ok === 1 });
  })
  .get("/sign-in-options", (c) => c.json({ google: googleConfigured(c.env), demo: import.meta.env.DEV }))
  .on(["GET", "POST"], "/auth/*", (c) => getAuth(c.env, c.req.raw).handler(c.req.raw))
  .route("/agent", agent)
  .route("/helper", helper)
  .route("/", shareTarget)
  .route("/", signedIn);

export type AppType = typeof app;
export { app };

// Live: the first request's one-off work is done while the Worker starts (SAB-208).
if (!import.meta.env.DEV) void warmUp(app, workerEnv);

export default {
  fetch: app.fetch,
  /** The reminder cron (item 26, spec 12): every 15 minutes, see wrangler.jsonc. */
  scheduled(controller, env, ctx) {
    ctx.waitUntil(
      sendReminders(env, controller.scheduledTime).then(async (r) => {
        console.log(JSON.stringify({ reminders: r }));
        // What is left of the run's pushes: both can come at 08:00.
        await tellWhatWorks(env, controller.scheduledTime, MAX_PUSHES_PER_RUN - r.pushes);
      }),
    );
    ctx.waitUntil(clearOldAsks(env.DB, controller.scheduledTime));
  },
} satisfies ExportedHandler<Bindings>;
