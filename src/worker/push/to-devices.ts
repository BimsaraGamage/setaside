import { vapidOf } from "./vapid";
import { type PushMessage, type PushTarget, sendPush } from "./web-push";

/** One push to each of his devices with alerts on; a device the push service says is gone is removed. */
export async function pushToDevices(
  env: Env,
  d1: D1Database,
  userId: string,
  message: PushMessage,
): Promise<number> {
  const vapid = vapidOf(env);
  if (!vapid) return 0;
  const { results: devices } = await d1
    .prepare("select id, endpoint, p256dh, auth from push_subscription where user_id = ?1")
    .bind(userId)
    .all<PushTarget & { id: string }>();
  let sent = 0;
  const gone: string[] = [];
  for (const d of devices) {
    const status = await sendPush(d, message, vapid).catch(() => 0);
    if (status >= 200 && status < 300) sent++;
    else if (status === 404 || status === 410) gone.push(d.id);
  }
  if (gone.length)
    await d1.batch(
      gone.map((id) =>
        d1.prepare("delete from push_subscription where user_id = ?1 and id = ?2").bind(userId, id),
      ),
    );
  return sent;
}
