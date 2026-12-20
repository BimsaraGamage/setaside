import { useCallback, useEffect, useState } from "react";
import { dayLabel, formatMoney } from "../money";
import type { BankAsk } from "../worker/bank-messages";
import { api } from "./api";
import { toText } from "./SpendSheet";
import type { SpendPrefill } from "./TellIt";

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

export interface AskActions {
  add: (ask: BankAsk) => Promise<void>;
  change: (ask: BankAsk) => void;
  skip: (ask: BankAsk) => Promise<void>;
}

/**
 * "2 bank messages to add" (SAB-119) on Today: each bank message the phone forwarded that is not in
 * Setaside yet, with Add (as it is), Change (opens the spend sheet filled in) and Skip. Hidden when none.
 */
export function BankAsksCard({ asks, actions }: { asks: BankAsk[]; actions: AskActions }) {
  const [busy, setBusy] = useState<string | null>(null);
  if (asks.length === 0) return null;
  const run = async (id: string, job: () => Promise<void>) => {
    setBusy(id);
    await job();
    setBusy(null);
  };
  return (
    <section className="card" aria-labelledby="bank-asks-h" data-testid="bank-asks">
      <h3 id="bank-asks-h">{asksLabel(asks.length)}</h3>
      {asks.map((a) => (
        <div key={a.eventId} className="li ask" data-testid="bank-ask">
          <span className="grow">
            {a.title}
            <span className="tiny mute block">
              {dayLabel(a.day)}
              {a.at ? ` · ${a.at}` : ""}
            </span>
          </span>
          <b className="small">{formatMoney(a.amountMinor, a.currency)}</b>
          <span className="row ask-do">
            {a.canAdd && (
              <button
                type="button"
                className="btn"
                disabled={busy !== null}
                onClick={() => run(a.eventId, () => actions.add(a))}
              >
                Add
              </button>
            )}
            <button
              type="button"
              className="btn ghost"
              disabled={busy !== null}
              onClick={() => actions.change(a)}
            >
              Change
            </button>
            <button
              type="button"
              className="btn ghost"
              disabled={busy !== null}
              onClick={() => run(a.eventId, () => actions.skip(a))}
            >
              Skip
            </button>
          </span>
        </div>
      ))}
    </section>
  );
}
