import { useEffect, useState } from "react";
import { type MoveIn, todayIn } from "../money";
import { api } from "./api";
import type { Ready } from "./data";

const WAIT_MS = 5_000;

/**
 * This cycle's Move money entries (SAB-203), or null when they can't be had. Only Tell it needs them, so they
 * are asked for there and are no part of the data every opening of the app loads.
 */
export async function loadMoves(data: Ready): Promise<MoveIn[] | null> {
  // Save waits for this, so a connection that hangs must not hold it for good.
  const signal = AbortSignal.timeout(WAIT_MS);
  const moves = await api.api.places.moves
    .$get({ query: { since: data.cycle.startedOn } }, { init: { signal } })
    .then(async (res) => (res.ok ? (await res.json()).moves : null))
    .catch(() => null);
  if (!moves) return null;
  return moves.flatMap(({ id, fromPlaceId, toPlaceId, amountMinor, createdAt }) => {
    const currency = data.places.find((p) => p.id === fromPlaceId)?.currency;
    const on = todayIn(data.settings.homeTimeZone, createdAt);
    return currency ? [{ id, placeId: fromPlaceId, toPlaceId, amountMinor, currency, on }] : [];
  });
}

/**
 * The moves in already, for the cards of one `reading`; asked for only when `wanted`, and again when what the
 * places hold changes. `checking` until the first answer; `failed` when it could not be had.
 */
export function useMoves(data: Ready, reading: string, wanted: boolean) {
  const [got, setGot] = useState<{ reading: string; moves: MoveIn[] | null } | null>(null);
  const held = data.places.map((p) => `${p.id} ${p.balanceMinor} ${p.movedMinor}`).join();
  // `data` is a new object on every draw; `held` says when a move was entered or undone.
  useEffect(() => {
    if (!wanted) return;
    let gone = false;
    void loadMoves(data).then((moves) => !gone && setGot({ reading, moves }));
    return () => {
      gone = true;
    };
  }, [wanted, reading, held]);
  const now = got?.reading === reading ? got : null;
  return { moves: now?.moves ?? [], checking: wanted && !now, failed: wanted && now?.moves === null };
}
