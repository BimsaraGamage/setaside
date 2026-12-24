import { useLayoutEffect, useRef } from "react";
import type { Toast } from "./toast";

const CONTROLS = "a[href], button, input, select, textarea, summary, label";
/** Kept free round the message, and how far apart the places it can take are. */
const GAP = 4;
const STEP = 8;

/** What can be tapped now: only the open sheet's own controls when there is one. */
function controls(toast: HTMLElement): DOMRect[] {
  const sheet = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].at(-1);
  return [...(sheet ?? document).querySelectorAll(CONTROLS)]
    .filter((el) => !toast.contains(el))
    .map((el) => el.getBoundingClientRect())
    .filter((r) => r.width > 0 && r.bottom > 0 && r.top < window.innerHeight);
}

/** How much a message from `top` to `bottom` is in the way: 0 when it touches nothing that can be tapped. */
function inTheWay(rects: DOMRect[], top: number, bottom: number): number {
  let sum = 0;
  for (const r of rects) {
    const covered = Math.min(bottom + GAP, r.bottom) - Math.max(top - GAP, r.top);
    if (covered <= 0) continue;
    const middle = (r.top + r.bottom) / 2;
    sum += covered / r.height + (middle > top - GAP && middle < bottom + GAP ? 1 : 0);
  }
  return sum;
}

/**
 * The message about the last change, with its Undo. It floats, so it could lie on the button he needs next
 * (SAB-165): it takes the lowest place over the tabs where nothing can be tapped, looks again when the page
 * scrolls or changes, and moves only when it is in the way. On a page full of rows it covers as little as it can.
 */
export function ToastView({
  toast,
  page,
  onUndo,
  onReport,
}: {
  toast: Toast;
  /** The page shown: on another one it starts from the lowest place again. */
  page: string;
  onUndo: () => void;
  onReport: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let at: number | null = null;
    let frame = 0;
    const place = () => {
      frame = 0;
      const height = el.offsetHeight;
      const rects = controls(el);
      // The phone's own edges (notch, home bar) come from the styles, which can read them.
      const edge = getComputedStyle(el);
      // Hidden on a page opened from a tab: then it measures nothing.
      const tabs = document.querySelector(".tabs")?.getBoundingClientRect();
      const floor = tabs?.height ? tabs.top : window.innerHeight - Number.parseFloat(edge.scrollMarginBottom);
      const lowest = floor - height - STEP;
      const highest = Number.parseFloat(edge.scrollMarginTop);
      let best = at !== null && at >= highest && at <= lowest ? at : lowest;
      let least = inTheWay(rects, best, best + height);
      for (let top = lowest; least > 0 && top >= highest; top -= STEP) {
        const cost = inTheWay(rects, top, top + height);
        if (cost < least) {
          best = top;
          least = cost;
        }
      }
      at = best;
      el.style.top = `${best}px`;
    };
    const soon = () => {
      frame ||= requestAnimationFrame(place);
    };
    place();
    const changes = new MutationObserver(soon);
    changes.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("scroll", soon, { capture: true, passive: true });
    window.addEventListener("resize", soon);
    return () => {
      cancelAnimationFrame(frame);
      changes.disconnect();
      window.removeEventListener("scroll", soon, { capture: true });
      window.removeEventListener("resize", soon);
    };
  }, [toast, page]);

  return (
    <div className="toast" role="status" ref={ref}>
      <span className="grow">{toast.text}</span>
      {toast.undo && (
        <button type="button" className="btn" onClick={onUndo}>
          Undo
        </button>
      )}
      {toast.report && (
        <button type="button" className="btn" onClick={onReport}>
          Report this
        </button>
      )}
    </div>
  );
}
