import { timeIn, todayIn } from "../money";
import { pushToDevices } from "./push/to-devices";
import type { PushMessage } from "./push/web-push";

/** How long after it was set Done he is still told; older ones are old news (the first run after a release too). */
export const TELL_WORKS_FOR_MS = 3 * 24 * 3600 * 1000;
/** Told by day only, in his home time zone: the feedback job may set Done at night. */
const FROM = "08:00";
const UNTIL = "21:00";

interface Done {
  id: string;
  userId: string;
  zone: string;
  /** The laptop's ask it came from is still in Tell it. */
  kept: number;
}

/**
 * Tells him when something Tell it could not do, or read wrong, works now (SAB-190, spec 12): its feedback was
 * set Done by the feedback job, on the laptop, so the cron looks for it. Once per feedback, one alert for all that
 * came together, and only where a device took it. Fixed SQL, one statement when there is nothing to tell.
 */
export async function tellWhatWorks(env: Env, at: number, maxPushes: number): Promise<number> {
  const d1 = env.DB;
  const { results } = await d1
    .prepare(
      `select f.id, f.user_id as userId, s.home_time_zone as zone,
          exists (select 1 from helper_ask h where h.id = f.id and h.user_id = f.user_id and h.state <> 'closed') as kept
        from feedback f join settings s on s.user_id = f.user_id
        where f.status = 'done' and f.updated_at > ?1 and json_extract(f.context, '$.from') = 'tell-it'
          and f.user_id in (select user_id from push_subscription)
          and not exists (select 1 from reminder_sent r
            where r.user_id = f.user_id and r.kind = 'tell_works' and r.subject_id = f.id)
        order by f.updated_at, f.id limit 50`,
    )
    .bind(at - TELL_WORKS_FOR_MS)
    .all<Done>();
  const people = new Map<string, Done[]>();
  for (const f of results) people.set(f.userId, [...(people.get(f.userId) ?? []), f]);

  let pushes = 0;
  for (const [userId, done] of people) {
    const { zone } = done[0] as Done;
    const time = timeIn(zone, at);
    if (pushes >= maxPushes || time < FROM || time >= UNTIL) continue;
    const sent = await pushToDevices(env, d1, userId, worksMessage(done));
    if (!sent) continue;
    pushes += sent;
    await d1.batch(
      done.map((f) =>
        d1
          .prepare(
            `insert into reminder_sent (id, user_id, kind, subject_id, sent_on, created_at, updated_at)
              values (?1, ?2, 'tell_works', ?3, ?4, ?5, ?5)`,
          )
          .bind(crypto.randomUUID(), userId, f.id, todayIn(zone, at), at),
      ),
    );
  }
  return pushes;
}

/** Shown on a locked phone, so nothing he said is in it. One still in Tell it opens there, else Your feedback. */
export function worksMessage(done: Pick<Done, "id" | "kept">[]): PushMessage {
  const [first] = done;
  const one = done.length === 1 && first;
  return {
    title: "Tell it",
    body: one
      ? "Something you told Setaside that it got wrong or couldn't do is done. Try it again."
      : `${done.length} things you told Setaside that it got wrong or couldn't do are done. Try them again.`,
    url: one && one.kept ? `/?told=${one.id}` : "/#Settings",
    tag: one ? `works-${one.id}` : "works",
  };
}
