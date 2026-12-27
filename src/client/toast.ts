import { useCallback, useRef, useState } from "react";
import { unlessKept } from "./GoalsKept";

/** What the toast says and how its Undo puts things back (spec 2: the only undo is on screen). */
export interface Toast {
  text: string;
  undo?: () => Promise<boolean>;
  /** Something failed: the toast offers "Report this" (ticket SAB-55). */
  report?: boolean;
}

/** The one toast with Undo; every change reloads the numbers, then shows it. */
export function useToast(reload: () => Promise<void>) {
  const [toast, setToast] = useState<Toast | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const group = useRef<Toast[] | null>(null);

  const show = useCallback((t: Toast | null) => {
    clearTimeout(timer.current);
    setToast(t);
    if (t) timer.current = setTimeout(() => setToast(null), 6000);
  }, []);

  /** After a write: reload, and show the toast if it worked. Returns whether it worked. */
  const done = useCallback(
    async (ok: boolean, t: Toast) => {
      if (group.current) {
        if (ok) group.current.push(t);
        return ok;
      }
      await reload();
      if (ok) show(t);
      return ok;
    },
    [reload, show],
  );

  return {
    toast,
    done,
    /**
     * Several writes as one (Save all, SAB-189): one reload and one toast at the end, whose Undo takes them back,
     * the last one first. `onUndone` hears that it did.
     */
    async together(write: () => Promise<void>, text: (n: number) => string, onUndone: () => void) {
      const made: Toast[] = [];
      group.current = made;
      try {
        await write();
      } finally {
        group.current = null;
      }
      const undo = async () => {
        let ok = true;
        for (const t of [...made].reverse()) {
          const r = t.undo ? await unlessKept(t.undo) : true;
          if (r === "kept") return ok;
          ok = r && ok;
        }
        if (ok) onUndone();
        return ok;
      };
      const [first] = made;
      await done(!!first, { text: made.length === 1 ? (first?.text ?? "") : text(made.length), undo });
    },
    /** A toast with only text. */
    say: (text: string) => show({ text }),
    dismiss: () => show(null),
    async undo() {
      if (!toast?.undo) return;
      const t = { undo: toast.undo };
      show(null);
      const ok = await unlessKept(t.undo);
      // "Keep it" (SAB-135) changed nothing.
      if (ok === "kept") return;
      await reload();
      if (!ok) show({ text: "Couldn't undo. Check the connection.", report: true });
    },
  };
}

export type Toaster = ReturnType<typeof useToast>;
