import { useLayoutEffect } from "react";

/**
 * The opening screen (SAB-175): while the sign-in is checked and the numbers load. Its picture is in index.html,
 * there before this code is, and stays one and the same element all the time, so nothing jumps or starts again.
 * This only keeps it on screen. With `retry` the load failed: "Couldn't load" takes the place of the words.
 */
export function Opening({ retry }: { retry?: () => void }) {
  const failed = Boolean(retry);
  useLayoutEffect(() => {
    const picture = document.getElementById("opening");
    picture?.classList.add("on");
    picture?.classList.toggle("failed", failed);
    return () => picture?.classList.remove("on", "failed");
  }, [failed]);
  if (!retry) return <main aria-busy="true" />;
  return (
    <main className="opening-failed">
      <p>Couldn't load.</p>
      <button type="button" className="btn pri" onClick={retry}>
        Try again
      </button>
    </main>
  );
}
