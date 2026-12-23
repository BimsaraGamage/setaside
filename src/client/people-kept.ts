import type { NotSame } from "../money";

/**
 * What People remembers on this phone (SAB-149): two names the user said are not one person, and the entry
 * whose person is open, so Back from an entry returns to it. Only entry ids are kept, no name and no amount.
 */
const NOT_SAME = "setaside.notSamePerson";
const OPENED = "setaside.openPerson";

export function notSame(): NotSame[] {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(NOT_SAME) ?? "[]");
    return Array.isArray(all) ? all.filter((x) => Array.isArray(x) && x.length === 2) : [];
  } catch {
    // Unreadable or blocked storage: nothing remembered, so it asks again.
    return [];
  }
}

export function rememberNotSame(pair: NotSame): void {
  try {
    localStorage.setItem(NOT_SAME, JSON.stringify([...notSame(), pair]));
  } catch {
    // Storage full or blocked: not remembered.
  }
}

export function openedEntry(): string | null {
  try {
    return sessionStorage.getItem(OPENED);
  } catch {
    return null;
  }
}

export function rememberOpened(id: string | null): void {
  try {
    if (id) sessionStorage.setItem(OPENED, id);
    else sessionStorage.removeItem(OPENED);
  } catch {
    // Blocked: Back shows everyone closed.
  }
}
