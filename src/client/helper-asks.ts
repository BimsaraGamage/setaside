import type { InferResponseType } from "hono/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type MoveIn, stillToPayMinor } from "../money";
import type { HelperCard } from "../money/helper-card";
import type { AskData } from "../worker/helper-asks";
import { api } from "./api";
import type { Ready } from "./data";

/** The laptop helper on the phone (SAB-189, ADR 0009): what goes along with an ask, and the open asks. */

type Listed = InferResponseType<(typeof api.api)["helper-asks"]["$get"], 200>;
export type HelperAsk = Listed["asks"][number];

const MOST = 100;

/** What the laptop needs to read a sentence: names and recent entries, no balance. `must`: entries to include. */
export function askDataOf(
  data: Ready,
  today: string,
  moves: MoveIn[],
  must: (string | null)[] = [],
): AskData {
  const named = <T extends { id: string; name: string; currency: string; archived: boolean }>(l: T[]) =>
    l
      .filter((x) => !x.archived)
      .map(({ id, name, currency }) => ({ id, name: name.slice(0, 120), currency }));
  const open = data.commitments.filter((c) => c.state === "open");
  const person = (id: string | null) => data.people.find((p) => p.id === id);
  const recent: AskData["recent"] = [
    ...data.spends.map((s) => ({
      id: s.id,
      kind: "spend",
      note: s.note?.slice(0, 200),
      amountMinor: s.amountMinor,
      currency: s.currency,
      on: s.spentOn,
      at: s.spentAt,
      potId: s.potId,
      placeId: s.placeId,
      cardId: s.cardId,
    })),
    ...data.commitments.flatMap((c) =>
      c.payments.map((p) => ({
        id: p.id,
        kind: c.kind === "person_payback" ? "paidBack" : "payment",
        note: c.name.slice(0, 200),
        amountMinor: p.amountMinor,
        currency: p.currency,
        on: p.paidOn,
        placeId: p.placeId,
      })),
    ),
    ...data.incomes
      // Borrowed money is told with its person.
      .filter((i) => i.kind !== "borrowed")
      .map((i) => ({
        id: i.id,
        kind: i.kind === "paid_back" ? "gotBack" : i.kind === "salary" ? "salary" : "income",
        note: (i.note ?? person(i.personDebtId ?? null)?.personName)?.slice(0, 200),
        amountMinor: i.amountMinor,
        currency: i.currency,
        on: i.receivedOn,
        placeId: i.placeId,
      })),
    ...data.people.map((p) => ({
      id: p.id,
      kind: p.direction,
      note: p.personName,
      amountMinor: p.amountMinor,
      currency: p.currency,
      on: p.madeOn,
      placeId: p.placeId,
    })),
    ...moves.map((m) => ({ ...m, kind: "move" })),
  ].sort(
    (a, b) =>
      Number(must.includes(b.id)) - Number(must.includes(a.id)) ||
      `${b.on} ${("at" in b && b.at) || ""}`.localeCompare(`${a.on} ${("at" in a && a.at) || ""}`),
  );
  return {
    today,
    cycle: { startedOn: data.cycle.startedOn, endsOn: data.cycle.expectedSalaryOn },
    spendingCurrency: data.settings.spendingCurrency,
    places: named(data.places).slice(0, 50),
    cards: named(data.cards).slice(0, 50),
    pots: named(data.pots).slice(0, MOST),
    people: data.people
      .filter((p) => p.settledOn === null)
      .map((p) => ({
        id: p.id,
        name: p.personName.slice(0, 120),
        currency: p.currency,
        direction: p.direction,
        leftMinor: Math.max(0, p.amountMinor - p.backMinor),
      }))
      .slice(0, MOST),
    openBills: open
      .filter((c) => ["bill", "card_bill", "plan_payment", "person_payback"].includes(c.kind))
      .map((c) => ({
        id: c.id,
        name: (person(c.personDebtId)?.personName ?? c.name).slice(0, 120),
        currency: c.currency,
        leftMinor: Math.max(0, stillToPayMinor(c)),
        dueOn: c.dueOn,
      }))
      .slice(0, MOST),
    recent: recent.slice(0, MOST),
  };
}

/** Ids of everything entered, to know a card saved from another place (its form, another phone). */
export const entryIds = (data: Ready): Set<string> =>
  new Set([
    ...data.spends.map((s) => s.id),
    ...data.commitments.flatMap((c) => c.payments.map((p) => p.id)),
    ...data.incomes.map((i) => i.id),
    ...data.people.map((p) => p.id),
    ...data.pots.map((p) => p.id),
    ...data.conversions.map((c) => c.id),
  ]);

// Kept on this phone, ids only: cards saved that the server may not have heard of, cards whose own page was
// opened, and whether he has been told where his words go.
const keyOf = (userId: string) => `setaside.helper.${userId}`;
interface Kept {
  told: boolean;
  saved: Record<string, string[]>;
  opened: string[];
}
function kept(userId: string): Kept {
  try {
    const k = JSON.parse(localStorage.getItem(keyOf(userId)) ?? "{}") as Partial<Kept> | null;
    return {
      told: k?.told === true,
      saved: { ...k?.saved },
      opened: Array.isArray(k?.opened) ? k.opened : [],
    };
  } catch {
    return { told: false, saved: {}, opened: [] };
  }
}
function keepFor(userId: string, change: (k: Kept) => Kept) {
  try {
    localStorage.setItem(keyOf(userId), JSON.stringify(change(kept(userId))));
  } catch {
    // Blocked storage: the server's own list still holds.
  }
}

/** The laptop looks every few seconds; quiet this long, it is off. */
const OFF_AFTER_MS = 2 * 60_000;

export type SendResult = "ok" | "day_used" | "changed" | "failed";
const resultOf = async (res: Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>) => {
  const r = await res.catch(() => null);
  if (!r) return "failed" as const;
  if (r.ok) return "ok" as const;
  if (r.status === 429) return "day_used" as const;
  return r.status === 409 ? ("changed" as const) : ("failed" as const);
};

/** Waiting for the laptop, or being read by it. */
export const isWaiting = (a: HelperAsk) => a.state === "waiting" || a.state === "reading";

/**
 * The open asks (`GET /api/helper-asks`). An account without a helper is answered 404 once and never asked
 * again while the app is open, and sees nothing of this. While one waits it looks every 2 seconds, later every
 * 8 and then 30, only with the app on screen.
 */
export function useHelperAsks(userId: string, ready: boolean) {
  const [list, setList] = useState<Listed | null>(null);
  const [off, setOff] = useState(false);
  const [local, setLocal] = useState(() => kept(userId));
  /** Words not sent yet: they last while this account is signed in with the app open, on this phone only. */
  const drafts = useRef(new Map<string, string>());
  const [undone, setUndone] = useState<Set<string>>(new Set());

  const reload = useCallback(async () => {
    const res = await api.api["helper-asks"].$get().catch(() => null);
    if (!res) return;
    if ((res.status as number) === 404) return setOff(true);
    if (!res.ok) return;
    const got = (await res.json()) as Listed;
    // Cards of asks that are gone need no remembering.
    keepFor(userId, (k) => ({
      ...k,
      saved: Object.fromEntries(Object.entries(k.saved).filter(([a]) => got.asks.some((x) => x.id === a))),
      opened: k.opened.filter((o) => got.asks.some((a) => a.cards.some((c) => c.id === o))),
    }));
    setLocal(kept(userId));
    setList(got);
  }, [userId]);

  const on = ready && !off;
  useEffect(() => {
    if (!on) return;
    void reload();
    const shown = () => document.visibilityState === "visible" && void reload();
    document.addEventListener("visibilitychange", shown);
    window.addEventListener("online", shown);
    return () => {
      document.removeEventListener("visibilitychange", shown);
      window.removeEventListener("online", shown);
    };
  }, [on, reload]);

  const waiting = !!list?.asks.some(isWaiting);
  const since = useRef(0);
  const [looks, setLooks] = useState(0);
  const restart = useCallback(() => {
    since.current = Date.now();
  }, []);
  useEffect(() => {
    if (!on || !waiting) return;
    const waited = Date.now() - since.current;
    const timer = setTimeout(
      async () => {
        if (document.visibilityState === "visible") await reload();
        setLooks(looks + 1);
      },
      waited < 40_000 ? 2000 : waited < 5 * 60_000 ? 8000 : 30_000,
    );
    return () => clearTimeout(timer);
  }, [on, waiting, looks, reload]);

  return useMemo(() => {
    /** Tells the server which cards are saved; true when nothing is left untold. */
    const tellSaved = async (askId: string): Promise<boolean> => {
      const known = list?.asks.find((a) => a.id === askId);
      const ids = (kept(userId).saved[askId] ?? []).filter((x) => !known?.savedIds.includes(x));
      if (!known || ids.length === 0) return true;
      const r = await resultOf(
        api.api["helper-asks"][":id"].saved.$post({ param: { id: askId }, json: { ids: ids.slice(0, 10) } }),
      );
      return r === "ok";
    };
    const isSaved = (askId: string, cardId: string) =>
      !undone.has(cardId) &&
      (!!list?.asks.find((a) => a.id === askId)?.savedIds.includes(cardId) ||
        !!local.saved[askId]?.includes(cardId));
    return {
      /** This account has a helper. */
      on: on && list !== null,
      asks: list?.asks ?? [],
      draft: (key: string) => drafts.current.get(key) ?? "",
      keepDraft: (key: string, words: string) => {
        if (words.trim()) drafts.current.set(key, words);
        else drafts.current.delete(key);
      },
      /** Whether he was told already that his words go to Claude. */
      told: local.told,
      /** When the usage is used up, until when; when the laptop is quiet, since when (null: never seen). */
      stop: ((): { until: number } | { seen: number | null } | null => {
        if (!list) return null;
        const { waitsUntil, lastSeenAt } = list.helper;
        if (waitsUntil !== null) return { until: waitsUntil };
        return lastSeenAt === null || lastSeenAt < Date.now() - OFF_AFTER_MS ? { seen: lastSeenAt } : null;
      })(),
      reload,
      async ask(
        id: string,
        text: string,
        data: AskData,
        misread?: { cards: HelperCard[]; saved: string[]; words: string },
      ): Promise<SendResult> {
        const r = await resultOf(
          api.api["helper-asks"].$post({ json: { id, text, data, ...(misread ? { misread } : {}) } }),
        );
        if (r === "ok") {
          keepFor(userId, (k) => ({ ...k, told: true }));
          restart();
          await reload();
        }
        return r;
      },
      /** His answer to its question, or what is wrong. Saved cards go first, so they are not offered again. */
      async round(
        a: HelperAsk,
        kind: "answer" | "correction",
        words: string,
        data: AskData,
      ): Promise<SendResult> {
        if (!(await tellSaved(a.id))) return "failed";
        const r = await resultOf(
          api.api["helper-asks"][":id"].rounds.$post({
            param: { id: a.id },
            json: { round: a.rounds.length + 1, kind, words, data },
          }),
        );
        if (r === "ok") restart();
        if (r !== "failed") await reload();
        return r;
      },
      isSaved,
      /** Cards saved or skipped: kept here at once, then told to the server (again later if that fails). */
      async saved(askId: string, ids: string[]) {
        keepFor(userId, (k) => ({
          ...k,
          saved: { ...k.saved, [askId]: [...new Set([...(k.saved[askId] ?? []), ...ids])] },
        }));
        setLocal(kept(userId));
        setUndone((u) => new Set([...u].filter((x) => !ids.includes(x))));
        if (await tellSaved(askId)) await reload();
      },
      /** Undo took these entries out again: the cards can be saved. */
      unsaved: (ids: string[]) => {
        keepFor(userId, (k) => ({
          ...k,
          saved: Object.fromEntries(
            Object.entries(k.saved).map(([a, l]) => [a, l.filter((x) => !ids.includes(x))]),
          ),
        }));
        setLocal(kept(userId));
        setUndone((u) => new Set([...u, ...ids]));
      },
      /** The card's own page was opened, so it may be entered by hand. */
      opened: (id: string) => {
        keepFor(userId, (k) => ({ ...k, opened: [...k.opened.filter((x) => x !== id), id] }));
        setLocal(kept(userId));
      },
      wasOpened: (id: string) => local.opened.includes(id),
      async remove(askId: string): Promise<boolean> {
        const r = await api.api["helper-asks"][":id"].$delete({ param: { id: askId } }).catch(() => null);
        const gone = !!r && (r.ok || (r.status as number) === 404);
        if (gone) await reload();
        return gone;
      },
    };
  }, [userId, list, local, undone, on, reload, restart]);
}

export type HelperAsks = ReturnType<typeof useHelperAsks>;
