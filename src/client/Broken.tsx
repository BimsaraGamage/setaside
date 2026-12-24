import { Component, type ReactNode, useEffect, useState } from "react";
import { FeedbackHost, openFeedback } from "./Feedback";
import { noteError, screenOf } from "./trail";
import { outbox, waiting } from "./unsent";
import { update } from "./update";

/**
 * A screen that fails while drawing (SAB-143, spec 10): React takes away everything up to the nearest guard, so
 * without one the whole app is an empty page. `App.tsx` has a guard around the screen (the tabs stay), one
 * around each part over it, and one around the signed-in app; `main.tsx` has the last one, around everything.
 * Nothing here reloads by itself: a screen that is still broken after a reload would go round for ever.
 */

/** Draws its children; once one of them fails, `fallback` in their place, until `retry`. */
export class Guard extends Component<
  {
    children: ReactNode;
    fallback: (retry: () => void) => ReactNode;
    /** The children are tried again when this changes: new numbers may draw. */
    retryOn?: unknown;
  },
  { broken: boolean }
> {
  state = { broken: false };

  static getDerivedStateFromError() {
    return { broken: true };
  }

  componentDidCatch(error: unknown) {
    noteError(error);
  }

  componentDidUpdate(before: { retryOn?: unknown }) {
    if (this.state.broken && before.retryOn !== this.props.retryOn) this.retry();
  }

  retry = () => this.setState({ broken: false });

  render() {
    return this.state.broken ? this.props.fallback(this.retry) : this.props.children;
  }
}

/** Calls `draw` as it is drawn itself, so a guard around it catches what goes wrong in there. */
export function Drawn({ draw }: { draw: () => ReactNode }) {
  return draw();
}

/** Tries again once another screen is opened (a tab, the browser's Back). */
function useRetryOnMove(retry: () => void) {
  useEffect(() => {
    window.addEventListener("hashchange", retry);
    return () => window.removeEventListener("hashchange", retry);
  }, [retry]);
}

function Reload() {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="btn pri"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        // A newer release may have the fix: looked for first.
        void update();
      }}
    >
      {busy ? "Reloading…" : "Reload"}
    </button>
  );
}

/** Not offered on Today itself: it would lead nowhere. */
function ToToday() {
  if (screenOf(window.location.hash) === "Today") return null;
  return (
    <a className="btn link" href="#Today">
      Go to Today
    </a>
  );
}

function SendFeedback() {
  return (
    <button type="button" className="btn ghost" onClick={() => openFeedback("broken")}>
      Send feedback
    </button>
  );
}

/** In place of the one screen that broke; the tabs and the rest of the app still work. */
export function BrokenScreen({ retry }: { retry: () => void }) {
  useRetryOnMove(retry);
  return (
    <section className="card stack airmail broken-screen" role="alert" data-testid="broken-screen">
      <h1>This screen didn't open</h1>
      <p>Something went wrong here. Your records are safe.</p>
      <Reload />
      <ToToday />
      <SendFeedback />
    </section>
  );
}

/** In place of a sheet that broke: closing it is enough to go on. */
export function BrokenSheet({ onClose, feedback = true }: { onClose: () => void; feedback?: boolean }) {
  return (
    <div className="sheet-back">
      <section className="sheet stack" role="alertdialog" aria-modal="true" aria-label="This didn't open">
        <h2>This didn't open</h2>
        <p>Something went wrong here. Your records are safe.</p>
        <button type="button" className="btn pri" onClick={onClose}>
          Close
        </button>
        {feedback && <SendFeedback />}
      </section>
    </div>
  );
}

/** Unsent items kept on this phone; none when even those can't be read: this page must always show. */
function notSent(userId: string | undefined): number {
  try {
    return userId ? waiting(outbox(userId).get()).length : 0;
  } catch {
    return 0;
  }
}

/**
 * In place of the whole app, on a plain page of its own. Signed in, it can still send feedback; the sheet for
 * that is guarded too, so the message and Reload are there whatever broke.
 */
export function BrokenApp({ userId, retry }: { userId?: string; retry: () => void }) {
  useRetryOnMove(retry);
  const [sent, setSent] = useState(false);
  const unsent = notSent(userId);
  return (
    <>
      <main className="broken-app" role="alert" data-testid="broken-app">
        <div className="card stack airmail">
          <h1>Setaside didn't open</h1>
          <p>Something went wrong. Your records are safe.</p>
          {unsent > 0 && <p>{unsent} not sent yet, kept on this phone.</p>}
          <Reload />
          <ToToday />
          {userId && (sent ? <p>Thanks, saved</p> : <SendFeedback />)}
        </div>
      </main>
      {userId && (
        <Guard fallback={() => null}>
          <FeedbackHost today={null} unsent={unsent} onSent={() => setSent(true)} />
        </Guard>
      )}
    </>
  );
}
