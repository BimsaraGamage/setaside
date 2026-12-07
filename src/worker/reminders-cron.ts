import { type Reminder, reminderSubject, remindersOfCurrent, reminderText, timeIn, todayIn } from "../money";
import { currentData } from "./first-use";
import { type PushSecrets, vapidOf } from "./push/vapid";
import { type PushMessage, type PushTarget, sendPush } from "./push/web-push";

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

/**
 * Pushes per run at most (spec 12). A push costs about 0.8 ms CPU (encrypting and
 * signing, measured 2026-11-17) and the free plan allows 10 ms per run, with the
 * database reads and money rules on top. Pushes past it are skipped (counted in
 * `skipped`); with one or two people on the app it is never reached.
 */
export const MAX_PUSHES_PER_RUN = 8;

export interface CronResult {
  /** Users whose morning or nudge time it was. */
  users: number;
  /** Pushes sent (each device counts). */
  pushes: number;
  /** Devices removed after a 404 or 410. */
  gone: number;
  /** Pushes the push service refused for another reason. */
  failed: number;
  /** Pushes not sent: the run's limit was reached. */
  skipped: number;
}

/**
 * The reminder cron (item 26, spec 12): runs every 15 minutes. For each user with a
 * device that has alerts on and whose morning or nudge time it is in their home time
 * zone, it works out today's reminders with the money rules (the same as Today's
 * list) and sends one notification to every device: the morning summary (reminders
 * 1–5 and 7 together, nothing due means none) or the evening one: the spend nudge with
 * any low balance (SAB-102), or low balance alone. What was sent is recorded:
 * each notification once a day, a bill's "due soon" once.
 */
export async function sendReminders(
  env: Pick<Env, "DB" | "APP_URL"> & PushSecrets,
  at: number,
  fetcher?: Fetch,
  maxPushes = MAX_PUSHES_PER_RUN,
): Promise<CronResult> {
  const result: CronResult = { users: 0, pushes: 0, gone: 0, failed: 0, skipped: 0 };
  const vapid = vapidOf(env);
  if (!vapid) return result;
  // Fixed SQL, no query building (SAB-103): a cron run nearly always lands in a cold
  // isolate, where Drizzle's builders cost several ms of the free plan's 10.
  const d1 = env.DB;
  // Today's data is one D1 batch of fixed SQL (`readToday`): the binding is enough.
  const db = { $client: d1 };
  // Only users with a device that has alerts on.
  const { results: people } = await d1
    .prepare(
      "select user_id, home_time_zone, morning_at, nudge_at from settings where user_id in (select user_id from push_subscription)",
    )
    .all<{ user_id: string; home_time_zone: string; morning_at: string; nudge_at: string }>();

  for (const person of people) {
    const time = timeIn(person.home_time_zone, at);
    const morning = time === person.morning_at;
    const nudge = time === person.nudge_at;
    if (!morning && !nudge) continue;
    result.users++;
    const userId = person.user_id;
    const today = todayIn(person.home_time_zone, at);
    // Today's data and what the cron itself needs, side by side: two D1 calls.
    const [data, [sentToday, dueSoonSent, devices]] = await Promise.all([
      currentData({ var: { db, userId } }),
      d1.batch([
        d1.prepare("select kind from reminder_sent where user_id = ?1 and sent_on = ?2").bind(userId, today),
        d1
          .prepare("select subject_id from reminder_sent where user_id = ?1 and kind = 'due_soon'")
          .bind(userId),
        d1
          .prepare("select id, endpoint, p256dh, auth from push_subscription where user_id = ?1")
          .bind(userId),
      ]),
    ]);
    if (!data.settings || !data.cycle) continue;
    const list = remindersOfCurrent({ ...data, settings: data.settings, cycle: data.cycle }, today, time);

    const already = new Set(rows<{ kind: string }>(sentToday).map((r) => r.kind));
    const messages: { message: PushMessage; records: Reminder[]; kind: "morning" | "spend_nudge" }[] = [];

    if (morning && !already.has("morning")) {
      // A bill's "due soon" is sent once.
      const sent = new Set(rows<{ subject_id: string | null }>(dueSoonSent).map((r) => r.subject_id));
      const items = list.filter(
        (r) => r.kind !== "spend_nudge" && (r.kind !== "due_soon" || !sent.has(r.id)),
      );
      if (items.length > 0) {
        messages.push({ kind: "morning", records: items, message: morningMessage(items) });
      }
    }
    if (nudge && !already.has("spend_nudge")) {
      // The evening push (SAB-102): low balance again, with the nudge or alone; once a day.
      const items = [
        ...list.filter((r) => r.kind === "low_balance"),
        ...list.filter((r) => r.kind === "spend_nudge"),
      ];
      if (items.length > 0)
        messages.push({ kind: "spend_nudge", records: [], message: morningMessage(items) });
    }
    if (messages.length === 0) continue;

    // What the pushes showed, written in one batch at the end: the reminders sent,
    // devices that took a push, devices that are gone.
    const writes: D1PreparedStatement[] = [];
    const tookOne = new Set<string>();
    const gone = new Set<string>();
    for (const { message, records, kind } of messages) {
      let delivered = false;
      for (const d of rows<PushTarget & { id: string }>(devices)) {
        if (gone.has(d.id)) continue;
        if (result.pushes >= maxPushes) {
          result.skipped++;
          continue;
        }
        result.pushes++;
        const status = await sendPush(d, message, vapid, fetcher).catch(() => 0);
        if (status >= 200 && status < 300) {
          delivered = true;
          tookOne.add(d.id);
        } else if (status === 404 || status === 410) {
          result.gone++;
          gone.add(d.id);
        } else {
          result.failed++;
        }
      }
      // Recorded only once a device took it, so a failed morning is tried again tomorrow.
      if (!delivered) continue;
      const sent = (k: string, subjectId: string | null) =>
        d1
          .prepare(
            "insert into reminder_sent (id, user_id, kind, subject_id, sent_on, created_at, updated_at) values (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
          )
          .bind(crypto.randomUUID(), userId, k, subjectId, today, at);
      writes.push(sent(kind, null));
      for (const r of records)
        if (r.kind === "due_soon" || r.kind === "running_out") writes.push(sent(r.kind, reminderSubject(r)));
    }
    for (const id of tookOne)
      if (!gone.has(id))
        writes.push(
          d1
            .prepare(
              "update push_subscription set last_ok_at = ?3, updated_at = ?3 where user_id = ?1 and id = ?2",
            )
            .bind(userId, id, at),
        );
    for (const id of gone)
      writes.push(
        d1.prepare("delete from push_subscription where user_id = ?1 and id = ?2").bind(userId, id),
      );
    if (writes.length > 0) await d1.batch(writes);
  }
  return result;
}

/** The rows of one statement of a D1 batch. */
const rows = <T>(r: D1Result | undefined) => (r?.results ?? []) as T[];

const TITLE = { title: "Setaside", url: "/" } as const;

/** One notification of several reminders (spec 12), " · " between them; tapping it opens Today. */
export function morningMessage(items: Reminder[]): PushMessage {
  return { ...TITLE, body: items.map(reminderText).join(" · ") };
}
