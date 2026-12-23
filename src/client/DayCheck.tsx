import { useCallback, useEffect, useState } from "react";
import { addDays, type DayRow, type DaySummary, dayLabel, formatMoney } from "../money";
import { api } from "./api";
import { type Ready, useToday } from "./data";
import { BackLink } from "./nav";
import { Envelope, Money } from "./Paper";

/** `GET /api/day-check?day=`: one day's events, its counts, and the last 7 days' counts. */
interface Check {
  day: string;
  rows: DayRow[];
  recorded: number;
  missing: number;
  days: DaySummary[];
}

type Load = { kind: "loading" } | { kind: "error" } | { kind: "ok"; data: Check };

/** "Today", "Yesterday", else "Tue 2 Dec". */
function dayName(day: string, today: string) {
  if (day === today) return "Today";
  if (day === addDays(today, -1)) return "Yesterday";
  return dayLabel(day);
}

/** Short name for a day in the strip: "Today", else "Tue 2". */
function stripName(day: string, today: string) {
  if (day === today) return "Today";
  return dayLabel(day).split(" ").slice(0, 2).join(" ");
}

function stateWords(r: DayRow) {
  if (r.state === "not_needed") return "Not needed";
  if (r.state === "missing") return "Not recorded";
  return r.recordedIn ? `Recorded · ${r.recordedIn}` : "Recorded";
}

/**
 * Past › Day check (SAB-115, spec 10): pick a day and see every money event of it, each marked
 * recorded or not recorded: Setaside's own spends and money lent, and the payments an agent saw
 * (bank messages, purse spends). A row not recorded can be marked recorded or not needed.
 */
export function DayCheckPage({ data, day }: { data: Ready; day?: string }) {
  const today = useToday(data.settings.homeTimeZone);
  const shown = day && /^\d{4}-\d{2}-\d{2}$/.test(day) && day <= today ? day : today;
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const fetchDay = useCallback(async () => {
    const res = await api.api["day-check"].$get({ query: { day: shown } }).catch(() => null);
    if (!res?.ok) return setLoad({ kind: "error" });
    setLoad({ kind: "ok", data: (await res.json()) as unknown as Check });
  }, [shown]);

  useEffect(() => {
    setLoad({ kind: "loading" });
    setNote(null);
    void fetchDay();
  }, [fetchDay]);

  const go = (d: string) => {
    window.location.hash = `DayCheck/${d}`;
  };

  async function mark(r: DayRow, m: "recorded" | "not_needed" | null) {
    if (!r.eventId) return;
    setNote(null);
    const res = await api.api["day-check"][":id"].mark
      .$post({ param: { id: r.eventId }, json: { mark: m } })
      .catch(() => null);
    if (res?.ok) await fetchDay();
    else setNote("Not saved. Check the connection and try again.");
  }

  const check = load.kind === "ok" ? load.data : null;
  const rows = check ? check.rows.filter((r) => !onlyMissing || r.state === "missing") : [];

  return (
    <>
      <BackLink parent="Past" />
      <h1>Day check</h1>
      <div className="row day-pick">
        <button
          type="button"
          className="btn ghost"
          aria-label="Day before"
          onClick={() => go(addDays(shown, -1))}
        >
          ‹
        </button>
        <label className="grow day-pick-label">
          <input
            type="date"
            value={shown}
            max={today}
            onChange={(e) => e.target.value && go(e.target.value)}
            aria-label="Day"
          />
        </label>
        <button
          type="button"
          className="btn ghost"
          aria-label="Day after"
          disabled={shown >= today}
          onClick={() => go(addDays(shown, 1))}
        >
          ›
        </button>
      </div>

      {load.kind === "loading" && <p className="mute">Loading…</p>}
      {load.kind === "error" && (
        <p className="mute">
          Couldn't load.{" "}
          <button type="button" className="btn ghost" onClick={() => void fetchDay()}>
            Try again
          </button>
        </p>
      )}
      {check && (
        <>
          <Envelope
            paper="plum"
            size="hero"
            className="day-summary"
            role="region"
            aria-label="Day summary"
            data-testid="day-summary"
            note={
              <>
                <h2 className={check.missing ? "bad" : check.rows.length ? "good" : undefined}>
                  {check.rows.length === 0
                    ? "Nothing on this day"
                    : check.missing
                      ? `${check.missing} not recorded`
                      : "All recorded"}
                </h2>
                <p className="small mute">
                  {dayName(check.day, today)} · {check.rows.length}{" "}
                  {check.rows.length === 1 ? "event" : "events"} · {check.recorded} recorded
                </p>
              </>
            }
          >
            <div className="day-strip" role="list" aria-label="Last 7 days">
              {[...check.days].reverse().map((d) => (
                <a
                  key={d.day}
                  role="listitem"
                  href={`#DayCheck/${d.day}`}
                  className={`day-dot${d.day === check.day ? " on" : ""}`}
                  aria-current={d.day === check.day ? "date" : undefined}
                  data-testid="day-dot"
                >
                  <span className="tiny">{stripName(d.day, today)}</span>
                  <span className={d.missing ? "bad small" : d.recorded ? "good small" : "mute small"}>
                    {d.missing ? `${d.missing} ✗` : d.recorded ? "✓" : "–"}
                  </span>
                </a>
              ))}
            </div>
          </Envelope>

          {check.rows.length > 0 && (
            <div className="chips" role="group" aria-label="Show">
              <button
                type="button"
                className="btn"
                aria-pressed={!onlyMissing}
                onClick={() => setOnlyMissing(false)}
              >
                All
              </button>
              <button
                type="button"
                className="btn"
                aria-pressed={onlyMissing}
                onClick={() => setOnlyMissing(true)}
              >
                Not recorded ({check.missing})
              </button>
            </div>
          )}

          {rows.length > 0 && (
            <section className="card" aria-label="Events">
              {rows.map((r) => (
                <div
                  key={r.eventId ?? r.entryId ?? `${r.kind}-${r.title}`}
                  className={`li day-event${r.state === "not_needed" ? " done" : ""}`}
                  data-testid="day-event"
                >
                  <span className={`day-mark ${r.state}`} aria-hidden="true">
                    {r.state === "recorded" ? "✓" : r.state === "missing" ? "✗" : "–"}
                  </span>
                  <span className="grow">
                    <span className="tiny mute block">
                      {r.at ? `${r.at} · ` : ""}
                      {r.kind}
                    </span>
                    {r.title}
                    <span className={`tiny block ${r.state === "missing" ? "bad" : "mute"}`}>
                      {stateWords(r)}
                    </span>
                    {r.eventId && (r.state === "missing" || r.marked) && (
                      <span className="row day-actions">
                        {r.marked ? (
                          <button type="button" className="btn ghost small" onClick={() => mark(r, null)}>
                            Undo
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="btn ghost small"
                              onClick={() => mark(r, "recorded")}
                            >
                              Recorded
                            </button>
                            <button
                              type="button"
                              className="btn ghost small"
                              onClick={() => mark(r, "not_needed")}
                            >
                              Not needed
                            </button>
                          </>
                        )}
                      </span>
                    )}
                  </span>
                  <b>
                    <Money>{formatMoney(r.amount.minor, r.amount.currency)}</Money>
                  </b>
                </div>
              ))}
            </section>
          )}
          {check.rows.length === 0 && (
            <p className="tiny mute">
              No spend or money lent was saved this day, and no agent sent an event for it.
            </p>
          )}
          {note && (
            <p className="tiny mute" role="status">
              {note}
            </p>
          )}
        </>
      )}
    </>
  );
}
