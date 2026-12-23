import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { type FromGoal, formatMoney, goalsCanGive, lowerFor } from "../money";
import type { InGoals } from "../worker/goals-kept";
import { api } from "./api";

/**
 * "Undo this Put in?" (spec 5, SAB-135): the server refuses an undo, an edit or a delete that
 * goals count on, and says which goals. The question opens here; a yes sends the change again
 * with what comes off each goal, a no leaves everything as it is.
 */

/** The question, and the word on its yes button: "Undo this Put in?", "Undo". */
export interface KeepAsk {
  title: string;
  yes: "Undo" | "Delete" | "Save";
}

/** Thrown when "Keep it" is tapped: nothing was changed and nothing failed, so nothing is said. */
class Kept extends Error {}

interface Open extends KeepAsk {
  ask: InGoals;
  answer: (lower: FromGoal[] | null) => void;
}
let open: Open | null = null;
const listeners = new Set<() => void>();
const setOpen = (next: Open | null) => {
  open = next;
  for (const l of listeners) l();
};
const question = (what: KeepAsk, ask: InGoals) =>
  new Promise<FromGoal[] | null>((resolve) => {
    // Only one at a time: a second one keeps the first as it is.
    open?.answer(null);
    setOpen({
      ...what,
      ask,
      answer: (lower) => {
        setOpen(null);
        resolve(lower);
      },
    });
  });

/** Any answer of the API client. */
interface Answer {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}

/**
 * Sends a change that may take money out of savings, asking first when goals count on it.
 * Resolves with whether it was saved and the ids of what goals were lowered by, for its
 * own Undo (`raise`); "Keep it" throws, for `unlessKept` or the toast's Undo to end quietly.
 */
export async function keepGoals(what: KeepAsk, send: (lower: FromGoal[]) => Promise<Answer>) {
  let lower: FromGoal[] = [];
  for (;;) {
    const res = await send(lower).catch(() => null);
    const body = (await res?.json().catch(() => null)) as Partial<InGoals> & { lowered?: string[] };
    if (res?.status !== 409 || body?.error !== "in_goals") {
      return { ok: res?.ok ?? false, lowered: body?.lowered ?? [] };
    }
    const ask = body as InGoals;
    const yes = await question(what, ask);
    if (!yes) throw new Kept();
    // Another currency's part, said yes to already, stays.
    lower = [...lower.filter((l) => !ask.goals.some((g) => g.id === l.goalId)), ...yes];
  }
}

/** Puts back what goals were lowered by, when the change that lowered them is undone; one gone already is fine. */
export async function raise(lowered: string[]): Promise<boolean> {
  for (const id of lowered) {
    const res = await api.api["goal-lowered"][":id"].$delete({ param: { id } }).catch(() => null);
    if (!res?.ok && (res?.status as number | undefined) !== 404) return false;
  }
  return true;
}

/** A form's save or delete: "kept" when the question was answered with "Keep it" (the form stays, no error). */
export async function unlessKept(job: () => Promise<boolean>): Promise<boolean | "kept"> {
  try {
    return await job();
  } catch (e) {
    if (e instanceof Kept) return "kept";
    throw e;
  }
}

/** The question itself, over whatever page asked. */
export function GoalsKept() {
  const now = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => open,
  );
  return now && <Question key={JSON.stringify(now.ask)} {...now} />;
}

function Question({ title, yes, ask, answer }: Open) {
  const [tapped, setTapped] = useState<string | null>(null);
  const sheet = useRef<HTMLElement>(null);
  useEffect(() => sheet.current?.focus(), []);
  const money = (n: number) => formatMoney(n, ask.currency);
  const can = goalsCanGive(ask);
  const picked = can.length === 1 ? can[0] : can.find((g) => g.id === tapped);
  // One goal, once it is known which; or several, when none covers it alone.
  const lower = picked || can.length === 0 ? lowerFor(ask, picked?.id) : [];
  const lines = lower.flatMap((l) => {
    const g = ask.goals.find((x) => x.id === l.goalId);
    return g ? [{ ...g, toMinor: g.leftMinor - l.amountMinor }] : [];
  });
  const one = lines.length === 1 ? lines[0] : undefined;
  return (
    <div className="sheet-back over" onClick={() => answer(null)}>
      <section
        ref={sheet}
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="goals-kept-h"
        data-testid="goals-kept"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === "Escape" && answer(null)}
      >
        <h2 id="goals-kept-h">{title}</h2>
        {can.length === 1 && picked ? (
          <p>
            {money(ask.needMinor)} of it is counted in {picked.name}.
          </p>
        ) : can.length > 1 ? (
          <>
            <p>{money(ask.needMinor)} of it is counted in a goal. Which one goes down?</p>
            <fieldset className="chips" aria-label="Which goal?">
              {can.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  className="btn"
                  aria-pressed={g.id === tapped}
                  onClick={() => setTapped(g.id)}
                >
                  {g.name}
                </button>
              ))}
            </fieldset>
          </>
        ) : (
          <>
            <p>{money(ask.needMinor)} of it is counted in your goals. They would go down:</p>
            <div>
              {lines.map((g) => (
                <div className="li" key={g.id}>
                  <span className="grow">{g.name}</span>
                  <span className="num">
                    {money(g.leftMinor)} → {money(g.toMinor)}
                  </span>
                </div>
              ))}
            </div>
          </>
        )}
        <button type="button" className="btn pri" disabled={lower.length === 0} onClick={() => answer(lower)}>
          {one
            ? `${yes}, and ${one.name} goes to ${money(one.toMinor)}`
            : lines.length
              ? `${yes}, and these goals go down`
              : yes}
        </button>
        <button type="button" className="btn" onClick={() => answer(null)}>
          Keep it
        </button>
      </section>
    </div>
  );
}
