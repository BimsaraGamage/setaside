import { useCallback, useEffect, useState } from "react";
import { dayLabel, formatMoney, sameSpend, type Told } from "../money";
import type { BankAsk } from "../worker/bank-messages";
import { api } from "./api";
import type { Ready } from "./data";
import { Envelope, Money, paperOf } from "./Paper";
import { toText } from "./SpendSheet";
import { type SpendPrefill, sameEntry } from "./ToldCards";

export type { BankAsk } from "../worker/bank-messages";

/** "1 bank message to add", "3 bank messages to add". */
export const asksLabel = (n: number) => `${n} bank message${n === 1 ? "" : "s"} to add`;

/** The spend sheet's prefill for Change: the same id, so adding it after a change still saves once. */
export function askPrefill(ask: BankAsk): SpendPrefill {
  const s = ask.spend;
  return {
    id: s.id,
    spentOn: s.spentOn,
    spentAt: s.spentAt,
    note: s.note ?? undefined,
    placeId: s.placeId ?? undefined,
    cardId: s.cardId ?? undefined,
    // A message in another currency (not the spending one): he types the amount the sheet counts in.
    amountText: ask.canAdd ? toText(s.amountMinor, ask.currency) : undefined,
  };
}

/**
 * The open bank messages to add (`GET /api/bank-asks`, SAB-119), loaded beside Today's data (it does
 * not slow `/api/current`); again whenever Today's data changes and when the app comes back into view.
 */
export function useBankAsks(changed: unknown) {
  const [asks, setAsks] = useState<BankAsk[]>([]);
  const reload = useCallback(async () => {
    const res = await api.api["bank-asks"].$get().catch(() => null);
    if (res?.ok) setAsks(((await res.json()) as { asks: BankAsk[] }).asks);
  }, []);
  useEffect(() => {
    void reload();
  }, [reload, changed]);
  useEffect(() => {
    const shown = () => document.visibilityState === "visible" && void reload();
    document.addEventListener("visibilitychange", shown);
    return () => document.removeEventListener("visibilitychange", shown);
  }, [reload]);
  return { asks, reload };
}

/** The ask as the entry Add saves, for the rule that finds it in already. */
const toldOf = ({ spend: s, currency }: BankAsk): Told => ({
  kind: "spend",
  amountMinor: s.amountMinor,
  currency,
  on: s.spentOn,
  at: s.spentAt,
  note: s.note,
  placeId: s.placeId,
  cardId: s.cardId,
  potId: null,
  oneOff: false,
  unsure: [],
});

export interface AskActions {
  add: (ask: BankAsk) => Promise<void>;
  change: (ask: BankAsk) => void;
  skip: (ask: BankAsk) => Promise<void>;
}

/**
 * "2 bank messages to add" (SAB-119) on Today: each bank message the phone forwarded that is not in
 * Setaside yet, with Add (as it is), Change (opens the spend sheet filled in) and Skip. Hidden when none.
 * The server leaves out one whose spend is in; one that still looks the same as a spend here (the bank wrote
 * twice about one payment, or a typed spend not sent yet) names it, Skip first, as Tell it does (SAB-192).
 */
export function BankAsksCard({
  asks,
  actions,
  data,
  today,
}: {
  asks: BankAsk[];
  actions: AskActions;
  data: Ready;
  today: string;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  if (asks.length === 0) return null;
  const run = async (id: string, job: () => Promise<void>) => {
    setBusy(id);
    await job();
    setBusy(null);
  };
  // Not its own spend: just added, it is here a moment before the ask goes.
  const same = (a: BankAsk) =>
    sameEntry(
      data,
      today,
      sameSpend(
        toldOf(a),
        data.spends.filter((s) => s.id !== a.spend.id),
      )?.id ?? null,
    );
  return (
    <section className="asks" aria-labelledby="bank-asks-h" data-testid="bank-asks">
      <h3 id="bank-asks-h">{asksLabel(asks.length)}</h3>
      {asks.map((a) => {
        const like = same(a);
        const add = a.canAdd && (
          <button
            type="button"
            className={like ? "btn ghost" : "btn pri"}
            disabled={busy !== null}
            onClick={() => run(a.eventId, () => actions.add(a))}
          >
            {like ? "Add it again" : "Add"}
          </button>
        );
        const skip = (
          <button
            type="button"
            className={like ? "btn pri" : "btn ghost"}
            disabled={busy !== null}
            onClick={() => run(a.eventId, () => actions.skip(a))}
          >
            {like ? "Skip it" : "Skip"}
          </button>
        );
        return (
          <div key={a.eventId} className={`env-row paper ${paperOf(a.title)}`} data-testid="bank-ask">
            <span className="grow">
              <b>{a.title}</b>
              <span className="tiny mute block">
                {dayLabel(a.day)}
                {a.at ? ` · ${a.at}` : ""}
              </span>
            </span>
            <b>
              <Money>{formatMoney(a.amountMinor, a.currency)}</Money>
            </b>
            {like && (
              <p className="small ask-do">
                <b>Looks recorded already:</b> {like}.
              </p>
            )}
            <span className="row wrap ask-do">
              {like ? (
                <>
                  {skip}
                  {add}
                </>
              ) : (
                <>
                  {add}
                  <button
                    type="button"
                    className="btn ghost"
                    disabled={busy !== null}
                    onClick={() => actions.change(a)}
                  >
                    Change
                  </button>
                  {skip}
                </>
              )}
            </span>
          </div>
        );
      })}
    </section>
  );
}

/** Where the service worker keeps a shared message for a moment (SAB-118; see src/service-worker.js). */
const SHARE_CACHE = "setaside-share";
const SHARED = "/shared-text";

/** What happened to a message shared into the app: an ask to open, or a line to say. */
export type SharedOutcome = { ask: BankAsk } | { say: string };

/** The line for each way a share can end without a sheet to open. */
export const SHARED_SAYS = {
  lost: "Couldn't take that message. Open Setaside once, then share it again.",
  empty: "Nothing to read in what was shared.",
  recorded: "Already in Setaside: it's ticked in the Day check.",
  already: "That message is already in Setaside.",
  notASpend: "That message isn't a payment, so nothing was added.",
  offline: "Couldn't read the shared message. Check the connection and share it again.",
} as const;

/**
 * Share › Setaside (SAB-118): the app opened on "/?shared=…". Takes the shared text from where the
 * service worker left it and deletes it there at once (the message is never kept on the phone). Nothing is
 * sent yet: the text is shown first and read only when he taps Read it, because any web page can open
 * the share target too (it can't be told apart from a real share inside the service worker).
 */
export async function readShared(how: string): Promise<{ text: string } | { say: string }> {
  if (how === "lost") return { say: SHARED_SAYS.lost };
  if (how !== "1" || !("caches" in window)) return { say: SHARED_SAYS.empty };
  const cache = await caches.open(SHARE_CACHE).catch(() => null);
  const kept = await cache?.match(SHARED).catch(() => undefined);
  const text = kept ? await kept.text() : "";
  await cache?.delete(SHARED).catch(() => false);
  return text.trim() ? { text } : { say: SHARED_SAYS.empty };
}

/** Read it pressed: sends the shared text to `POST /api/bank-share`; an ask to open, or a line to say. */
export async function sendShared(text: string): Promise<SharedOutcome> {
  const res = await api.api["bank-share"].$post({ json: { text } }).catch(() => null);
  if (!res?.ok) return { say: SHARED_SAYS.offline };
  const body = (await res.json()) as { saved: boolean; why?: string; ask?: BankAsk | null };
  if (body.ask) return { ask: body.ask };
  if (body.saved) return { say: SHARED_SAYS.recorded };
  return { say: body.why === "not_a_spend" ? SHARED_SAYS.notASpend : SHARED_SAYS.already };
}

/** The shared message, shown before anything is read or kept: Read it or Ignore. */
export function SharedMessageCard({
  text,
  onRead,
  onIgnore,
}: {
  text: string;
  onRead: () => Promise<void>;
  onIgnore: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const shown = text.length > 160 ? `${text.slice(0, 160)}…` : text;
  return (
    <section aria-labelledby="shared-h" data-testid="shared-message">
      <Envelope
        paper="sky"
        size="hero"
        note={
          <>
            <h3 id="shared-h">You shared a message</h3>
            <p className="small mute shared-text">{shown}</p>
          </>
        }
      >
        <span className="row">
          <button
            type="button"
            className="btn pri"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await onRead();
            }}
          >
            Read it
          </button>
          <button type="button" className="btn ghost" disabled={busy} onClick={onIgnore}>
            Ignore
          </button>
        </span>
      </Envelope>
    </section>
  );
}
