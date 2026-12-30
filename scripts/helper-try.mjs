// `npm run helper:try`: the made-up messages through the real Claude and the real checks (SAB-188).
import { CASES, DATA } from "../test/scripts/helper-cases.mjs";
import { checkReading, promptFor } from "./helper-read-core.mjs";

/** The ask as the service takes it, for a made-up case. */
export const askOf = (c) => ({
  id: "made-up",
  claim: "made-up",
  round: c.rounds?.length ?? 0,
  text: c.text,
  data: c.data ?? DATA,
  rounds: c.rounds ?? [],
  lastAnswer: null,
  lastCards: c.lastCards ?? [],
  saved: c.saved ?? [],
});

const fits = (want, got) =>
  Object.entries(want).every(([k, v]) =>
    k === "unsure" ? v.every((f) => got.unsure.includes(f)) : got[k] === v,
  );

/** What is wrong with an answer to a case, or "". */
export function misses(c, answer) {
  const { silent = [] } = c;
  if (silent.some((w) => JSON.stringify(answer.say ?? "").includes(w))) return "names what it must not";
  const one = (want) => {
    if (typeof want === "string") return answer.kind === want ? "" : `${answer.kind}, not ${want}`;
    if (answer.kind !== "cards") return `${answer.kind}, not cards`;
    const left = [...answer.entries];
    for (const w of want) {
      const i = left.findIndex((e) => fits(w, e));
      if (i < 0) return `no entry like ${JSON.stringify(w)}`;
      left.splice(i, 1);
    }
    return left.length ? `${left.length} too many` : "";
  };
  const all = (c.anyOf ?? [c.expect]).map(one);
  return all.includes("") ? "" : all.join("; ");
}

export async function tryAll({ read, words = [], log, atOnce = 2 }) {
  const cases = CASES.filter((c) => !words.length || words.some((w) => c.name.includes(w)));
  const todo = [...cases];
  const times = [];
  let good = 0;
  await Promise.all(
    Array.from({ length: atOnce }, async () => {
      for (let c = todo.shift(); c; c = todo.shift()) {
        const from = Date.now();
        const ask = askOf(c);
        const got = await read(promptFor(ask));
        const { answer, why } = got.why
          ? { answer: { kind: "form" }, why: got.why }
          : checkReading(got.reading, ask);
        const bad = misses(c, answer);
        times.push(Date.now() - from);
        if (!bad) good += 1;
        log(`${bad ? "BAD " : "ok  "} ${c.name}${bad ? `: ${bad}${why ? ` (refused: ${why})` : ""}` : ""}`);
        if (bad) log(`     ${JSON.stringify(got.reading)}`);
      }
    }),
  );
  times.sort((a, b) => a - b);
  const s = (ms) => (ms / 1000).toFixed(1);
  log(
    `${good} of ${cases.length}; half within ${s(times[times.length >> 1])} s, the slowest ${s(times.at(-1))} s`,
  );
  return good === cases.length;
}
