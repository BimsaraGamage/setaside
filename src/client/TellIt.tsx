import { type ReactNode, useEffect, useRef, useState } from "react";
import { readTold, readToldBank, type TellCant, type Told, timeIn } from "../money";
import type { StillIn } from "../money/entered";
import { cardOfTold, changesOf } from "../money/helper-card";
import type { Ready, Spend } from "./data";
import { askDataOf, type HelperAsk, type HelperAsks, isWaiting, type SendResult } from "./helper-asks";
import { newId } from "./id";
import { loadMoves } from "./moves";
import { Envelope } from "./Paper";
import { dayName } from "./SpendSheet";
import {
  asRead,
  cardNamesOf,
  cardPage,
  isChange,
  itemOfCard,
  namesOf,
  type PotPicks,
  type SpendPrefill,
  sendTellMiss,
  spendOfEdit,
  spendPrefill,
  type TellActions,
  ToldCards,
  type ToldItem,
  withPot,
  wordsOf,
} from "./ToldCards";
import { STATUS_WORDS } from "./YourFeedback";

/** Things a sentence can't do yet (SAB-120): where each is done instead. */
const CANT: Record<TellCant, { text: string; href: string; link: string }> = {
  salary: { text: "Salary goes in on its own page.", href: "#SalaryDay", link: "Open Salary day" },
  savings: {
    text: "Moving money to or from savings has its own page.",
    href: "#SavingsMove",
    link: "Open Move savings",
  },
  dollars: { text: "Changing money has its own page.", href: "#ChangeDollars", link: "Open Change money" },
  edit: {
    text: "To change or delete an entry, tap it in its list.",
    href: "#Spends",
    link: "Open Spends",
  },
  payback: {
    text: "No pay back is set aside for them this cycle. Add it on their page, then pay it.",
    href: "#People",
    link: "Open People",
  },
};

type Read =
  | { state: "idle" }
  | { state: "cards"; items: ToldItem[] }
  | { state: "cant"; cant: TellCant }
  | { state: "unread"; amount: string | null };

const NOT_SENT: Record<Exclude<SendResult, "ok">, string> = {
  day_used: "Your laptop has read enough for today. Try again tomorrow, or fill in the form.",
  changed: "This changed in the meantime. Look again.",
  failed: "Couldn't send it. Your words are still here: check the connection and try again.",
};

/**
 * Tell it as it was when Change opened a form for one of several cards (SAB-205), to come back to with the
 * cards still to save.
 */
export interface TellKept {
  text: string;
  read: Read;
  saved: string[];
  /** Pots tapped on the cards (SAB-215). */
  picks: PotPicks;
  askId: string | null;
  /** The card whose form was opened. */
  item: ToldItem;
  /** Every card shown. */
  ids: string[];
  /** Cards entered on their own form, each until Undo takes it out again. */
  entered: { id: string; still: StillIn }[];
  /** Cards whose form was opened, when the data can't say if they were entered there. */
  unsure: string[];
  reported: Set<string>;
}

/**
 * Tell it (SAB-120/121): one or two lines in plain words become entries to confirm.
 * Rules read it on the phone, offline too, at no cost. What they can't read goes to the user's own laptop
 * helper when the account has one (SAB-189), else the form opens instead of guessing. Each entry shows as a
 * card: Save, or Change to open its usual form. Nothing is saved before Save.
 */
export function TellIt({
  data,
  today,
  actions,
  helper,
  ask: openAt,
  kept,
  onSpendForm,
  onSpend,
  onPage,
  onClose,
}: {
  data: Ready;
  today: string;
  actions: TellActions;
  helper: HelperAsks;
  /** The ask to open: tapped on Today or on its phone alert. */
  ask?: string;
  /** Back from the form Change opened: as it was then. */
  kept?: TellKept;
  /** Opens the spend sheet with these fields (Change, or the form when nothing could be read). */
  onSpendForm: (p: SpendPrefill, kept?: TellKept) => void;
  /** Opens a spend entered already (Change on a new amount). */
  onSpend: (s: Spend, kept?: TellKept) => void;
  /** Opens the page that enters a card (Change). `kept`: other cards wait, so Tell it comes back. */
  onPage: (page: string, kept?: TellKept) => void;
  onClose: () => void;
}) {
  const [text, setWords] = useState(() => kept?.text ?? (helper.on && !openAt ? helper.draft("") : ""));
  const [read, setRead] = useState<Read>(kept?.read ?? { state: "idle" });
  const [marked, setSaved] = useState<string[]>(kept?.saved ?? []);
  const [picks, setPicks] = useState<PotPicks>(kept?.picks ?? {});
  const onPot = (id: string, potId: string | null) => setPicks((p) => ({ ...p, [id]: potId }));
  const [askId, setAskId] = useState(kept ? kept.askId : (openAt ?? null));
  const entered = kept?.entered ?? [];
  const saved = [...marked, ...entered.filter((x) => x.still(data)).map((x) => x.id)];
  const unsure = kept?.unsure ?? [];
  /** The "Not right?" box is open. */
  const [box, setBox] = useState(false);
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState<string | null>(null);
  const names = namesOf(data, today);
  const zone = data.settings.homeTimeZone;
  const ask = helper.asks.find((a) => a.id === askId);

  const setText = (words: string) => {
    setWords(words);
    if (helper.on) helper.keepDraft("", words);
  };
  // Each text is reported once, however often it is read again.
  const reported = useRef(kept?.reported ?? new Set<string>());
  const report = (what: string) => {
    const key = `${what}|${text.trim()}`;
    if (reported.current.has(key)) return;
    reported.current.add(key);
    void sendTellMiss(text, what);
  };
  // The same words sent again after a lost answer are the same ask.
  const askIds = useRef(new Map<string, string>());

  /** Sends one thing to the laptop; his words stay on screen when it did not go. */
  const send = async (job: () => Promise<SendResult>): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    setTrouble(null);
    const r = await job();
    setBusy(false);
    if (r !== "ok") setTrouble(NOT_SENT[r]);
    return r === "ok";
  };
  const askLaptop = async (words: string, about?: { items: ToldItem[]; words: string }) => {
    const key = `${words}|${about?.words ?? ""}`;
    const id = askIds.current.get(key) ?? newId();
    askIds.current.set(key, id);
    const tolds = about?.items.map((i) => i.told).filter((e): e is Told => !!e) ?? [];
    const must = tolds.flatMap((e) =>
      e.kind === "edit" ? [e.spendId] : e.kind === "payment" ? [e.commitmentId] : [],
    );
    const cardNames = cardNamesOf(data);
    const misread = about && {
      cards: about.items.flatMap((i) =>
        i.told ? [cardOfTold(i.told, { id: i.id, otherId: i.otherId }, cardNames)] : [],
      ),
      saved,
      words: about.words,
    };
    const ok = await send(async () =>
      helper.ask(id, words, askDataOf(data, today, (await loadMoves(data)) ?? [], must), misread),
    );
    if (!ok) return false;
    setText("");
    setRead({ state: "idle" });
    setSaved([]);
    setBox(false);
    setAskId(id);
    return true;
  };

  const readIt = () => {
    setSaved([]);
    setTrouble(null);
    const cards = (entries: Told[]) =>
      setRead({ state: "cards", items: entries.map((told) => ({ id: newId(), otherId: newId(), told })) });
    // A bank message pasted in (SAB-123): its own reader, an ATM one becomes Move money.
    const bank = readToldBank(text, names);
    if (bank) return cards(bank);
    const r = readTold(text, names);
    if ("entries" in r) return cards(r.entries);
    if ("cant" in r) {
      // A pay back to add first is no gap in the reading.
      if (r.cant !== "payback") report(`couldn't do this from a sentence (${r.cant})`);
      return setRead({ state: "cant", cant: r.cant });
    }
    if (helper.on) return void askLaptop(text.trim());
    report("couldn't read this");
    setRead({ state: "unread", amount: r.amount });
  };

  const amountIn = (words: string) => {
    const r = readTold(words, names);
    return "amount" in r ? (r.amount ?? undefined) : undefined;
  };

  /** Change: the entry's own form, filled in where the form can take it. */
  const change = (item: ToldItem, page: string, of?: HelperAsk) => {
    const e = item.told;
    // What was read, not the pot tapped on the card since.
    const what = `read it wrong, Change tapped (read as: ${wordsOf(asRead(item), data, today).title})`;
    // The laptop's reading is filed once an ask: the ask's own id. Dollars changed are read right: only their page saves them.
    if (of && !isChange(item)) void sendTellMiss(of.text, what, of.id);
    else if (!of) {
      report(what);
      if (read.state === "cards" && read.items.length === 1) helper.keepDraft("", "");
    }
    const ids = (of ? of.cards : read.state === "cards" ? read.items : []).map((i) => i.id);
    // The other cards wait here while the form is open; one card alone is done with.
    const keep: TellKept | undefined =
      ids.length > 1
        ? { text, read, saved: marked, picks, askId, item, ids, entered, unsure, reported: reported.current }
        : undefined;
    // Saved under the card's own id, so the card and its form never make two spends.
    if (e?.kind === "spend")
      return onSpendForm(spendPrefill(e, { id: item.id, ...(of ? { askId: of.id } : {}) }), keep);
    if (of) helper.opened(item.id);
    // Which spend was meant: open it, or the list when several fit.
    const old = e && spendOfEdit(e, data);
    if (old) onSpend(old, keep);
    else onPage(page, keep);
  };

  const notRight = (
    <button
      type="button"
      className="btn"
      onClick={() => {
        setTrouble(null);
        setBox(true);
      }}
    >
      Not right?
    </button>
  );
  const toForm = (words: string, pri = false) => (
    <button
      type="button"
      className={pri ? "btn pri" : "btn"}
      onClick={() => onSpendForm({ amountText: amountIn(words) })}
    >
      Fill in the form{pri ? "" : " instead"}
    </button>
  );
  const troubled = trouble && (
    <p className="small" role="alert">
      {trouble}
    </p>
  );
  const note = (words: string, a?: HelperAsk) => {
    const last = a?.rounds.at(-1);
    return (
      <>
        <p className="tell-words">{words}</p>
        {last && <p className="tell-words small">You said: {last.words}</p>}
      </>
    );
  };

  let shown: ReactNode;
  if (ask) {
    const names = cardNamesOf(data);
    const items = ask.cards.map((c) => withPot(itemOfCard(c, names), picks, data));
    const isSaved = (id: string) => helper.isSaved(ask.id, id);
    const waiting = isWaiting(ask);
    const stop = ask.state === "waiting" ? helper.stop : null;
    const last = ask.rounds.at(-1);
    // Readings used up: the form is what is left.
    const formOnly = ask.state === "failed" || (box && !waiting && ask.roundsLeft === 0);
    const must = ask.cards.flatMap((c) => [c.spendId, c.commitmentId, c.sameAs]);
    const round = (kind: "answer" | "correction", words: string) =>
      send(async () =>
        helper.round(ask, kind, words, askDataOf(data, today, (await loadMoves(data)) ?? [], must)),
      );
    const remove = async () => {
      setBusy(true);
      const gone = await helper.remove(ask.id);
      setBusy(false);
      if (gone) setAskId(null);
      else setTrouble("Couldn't remove it. Check the connection.");
      return gone;
    };
    // What it could not do works now: his words go back in the box, for the phone's own rules first.
    const tryAgain = async () => {
      const words = ask.text;
      if (!(await remove())) return;
      askIds.current.clear();
      setText(words);
    };
    const anySaved = items.some((i) => isSaved(i.id));
    // What is saved stays saved: only the cards left go.
    const removeBtn = (
      <button type="button" className="btn" disabled={busy} onClick={remove}>
        {anySaved ? "Remove the rest" : "Remove"}
      </button>
    );
    const clock = (at: number) => {
      const day = new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(at);
      return `${day === today ? "" : `${dayName(day, today)}, `}${timeIn(zone, at)}`;
    };
    const status =
      box && !formOnly
        ? "Nothing is saved yet."
        : formOnly
          ? "Read by your laptop."
          : waiting
            ? stop
              ? "until" in stop
                ? "Your laptop's Claude use is used up for now."
                : "Your laptop is not answering."
              : "Asking your laptop. Usually under 15 seconds."
            : ask.answer?.kind === "cards"
              ? "Read by your laptop. Check it, then save."
              : "Read by your laptop.";
    const before =
      ask.state === "answered" && last?.kind === "correction"
        ? (last.was ?? []).filter((c) => !isSaved(c.id))
        : null;
    const changes = before && changesOf(ask.cards, before);
    shown = (
      <>
        <Envelope paper="plum" size="hero" note={note(ask.text, ask)}>
          <p className="small" role="status">
            {box && !formOnly && anySaved ? "What you saved stays saved." : status}
          </p>
          {ask.state === "answered" && !box && ask.answer?.kind === "cards" && ask.answer.say && (
            <p className="tiny">{ask.answer.say}</p>
          )}
        </Envelope>
        {!box && !waiting && ask.filed?.status === "done" && (
          <div className="card" role="status">
            <p>
              <b>This is done: try it again.</b>
            </p>
            {ask.filed.reply && <p className="small">{ask.filed.reply}</p>}
            <div className="row">
              <button type="button" className="btn pri" disabled={busy} onClick={tryAgain}>
                Try it again
              </button>
              {ask.answer?.kind === "cant" && removeBtn}
            </div>
          </div>
        )}
        {box && !formOnly ? (
          <NotRight
            helper={helper}
            draft={ask.id}
            busy={busy}
            canRead={!waiting}
            onRead={async (words) => {
              const ok = await round("correction", words);
              if (ok) setBox(false);
              return ok;
            }}
            onFeedback={(words) => sendTellMiss(ask.text, words)}
            onBack={() => {
              setTrouble(null);
              setBox(false);
            }}
          />
        ) : formOnly ? (
          <div className="card">
            <p>
              <b>Your laptop could not get this right.</b>
            </p>
            <p className="small">
              Sent to be fixed. {ask.filed && ask.filed.status !== "done" && `${howFiled(ask.filed)} `}
              {items.length
                ? "The form has what it read; change what is wrong, then save."
                : "Your words are kept here until you remove them."}
            </p>
            {items
              .filter((i) => !isSaved(i.id))
              .map((i, _, all) => {
                const { title, detail } = wordsOf(i, data, today);
                return (
                  <ToldForm
                    key={i.id}
                    label={
                      all.length === 1 ? "Open the filled-in form" : `Open the form: ${title}, ${detail[0]}`
                    }
                    item={i}
                    onOpen={(page) => change(i, page, ask)}
                  />
                );
              })}
            {items.length === 0 && toForm(ask.text, true)}
            <div className="row">
              <FeedbackBtn label="Send feedback" send={() => sendTellMiss(ask.text, last?.words ?? "")} />
              {removeBtn}
            </div>
          </div>
        ) : waiting ? (
          <div className="card">
            {stop ? (
              <>
                <p>
                  <b>
                    {"until" in stop
                      ? `Kept. It is read after ${clock(stop.until)}.`
                      : "Kept. It is read when the laptop is back."}
                  </b>
                </p>
                <p className="small">
                  {"seen" in stop && stop.seen !== null && `Last seen ${clock(stop.seen)}. `}
                  Nothing is saved until you check it.
                </p>
                <div className="row">
                  {toForm(ask.text, true)}
                  {removeBtn}
                </div>
              </>
            ) : (
              <>
                <p>
                  <b>Reading it…</b>
                </p>
                <p className="small">You can close this. Your phone tells you when it is ready.</p>
                {toForm(ask.text)}
              </>
            )}
          </div>
        ) : ask.answer?.kind === "question" ? (
          <div className="card tell-ask">
            <p>
              <b>{ask.answer.question}</b>
            </p>
            {ask.answer.options.map((o) => (
              <button
                key={o}
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => round("answer", o)}
              >
                {o}
              </button>
            ))}
            {!ask.answer.options.some((o) => /^(neither|none|no\b|other|something else)/i.test(o)) && (
              <button type="button" className="btn ghost" disabled={busy} onClick={() => setBox(true)}>
                {ask.answer.options.length === 2 ? "Neither" : "None of these"}
              </button>
            )}
          </div>
        ) : ask.answer?.kind === "cant" && ask.filed?.status === "done" ? null : ask.answer?.kind ===
          "cant" ? (
          <div className="card">
            <p>
              <b>{ask.answer.say}</b>
            </p>
            <p className="small">
              {ask.filed && `Sent to be built. ${howFiled(ask.filed)} `}Your words are kept here.
            </p>
            <div className="row">
              {ask.filed && (
                <a className="btn link" href="#Settings" onClick={onClose}>
                  See Your feedback
                </a>
              )}
              {notRight}
            </div>
            <div className="row">{removeBtn}</div>
          </div>
        ) : (
          <ToldCards
            data={data}
            today={today}
            items={items}
            isSaved={isSaved}
            wasOpened={helper.wasOpened}
            changed={(item) => {
              const c = changes?.[items.findIndex((i) => i.id === item.id)];
              if (c?.state === "new") return "new";
              return c?.state === "changed" ? itemOfCard(c.was, names) : undefined;
            }}
            actions={actions}
            onSaved={(ids, all) => {
              void helper.saved(ask.id, ids);
              if (all) onClose();
            }}
            onUndone={helper.unsaved}
            onSkip={(id, all) => {
              void helper.saved(ask.id, [id]);
              if (all) onClose();
            }}
            onChange={(item, page) => change(item, page, ask)}
            onPot={onPot}
          >
            {notRight}
            {removeBtn}
          </ToldCards>
        )}
        {troubled}
        {!box && !formOnly && (stop || ask.answer?.kind === "question") && (
          <div className="row">
            {notRight}
            {!stop && removeBtn}
          </div>
        )}
      </>
    );
  } else {
    const done = read.state !== "idle";
    const items = read.state === "cards" ? read.items.map((i) => withPot(i, picks, data)) : [];
    shown = (
      <>
        <Envelope
          paper="plum"
          size="hero"
          note={
            <label className="field">
              <span className="sr">What happened</span>
              <textarea
                // Back from a card's form there is nothing to type: no keyboard over the cards.
                autoFocus={!kept}
                rows={3}
                maxLength={helper.on ? 1000 : 300}
                value={text}
                readOnly={busy}
                placeholder={"lunch 900 from wallet\nfelix paid me 2,000"}
                onChange={(e) => {
                  setText(e.target.value);
                  setRead({ state: "idle" });
                  setBox(false);
                  setTrouble(null);
                }}
              />
            </label>
          }
        >
          <p className="tiny">
            Spends, bill payments, extra income, money lent, borrowed, got back or paid back, pots ("8000 for
            fuel this month"), moves between your places, savings, a new amount ("change lunch to 950"). Or
            paste a bank message.
          </p>
          {helper.on && !helper.told && (
            <p className="tiny">
              What your phone can't read itself, your laptop reads with Claude, on the login it uses. Your
              words go there with the names you use here, what is still to pay or get back, and your recent
              entries.
            </p>
          )}
          {read.state !== "cards" && (
            <button type="button" className="btn pri grow" disabled={!text.trim() || busy} onClick={readIt}>
              Read it
            </button>
          )}
        </Envelope>
        {troubled}
        {trouble && !done && <div className="row">{toForm(text)}</div>}
        {box && done ? (
          <>
            <p className="small">{saved.length ? "What you saved stays saved." : "Nothing is saved yet."}</p>
            <NotRight
              helper={helper}
              draft={`rules|${text}`}
              busy={busy}
              canRead={helper.on}
              onRead={(words) =>
                read.state === "cards"
                  ? askLaptop(text.trim(), { items, words })
                  : askLaptop(`${text.trim()}\n${words}`)
              }
              onFeedback={(words) => sendTellMiss(text, words)}
              onBack={() => {
                setTrouble(null);
                setBox(false);
              }}
            />
          </>
        ) : (
          <>
            {read.state === "cant" && (
              <div className="card" role="status">
                <p>
                  {read.cant !== "payback" && "I can't do that from a sentence yet. "}
                  {CANT[read.cant].text}
                </p>
                {read.cant !== "payback" && <p className="tiny mute">Sent to be fixed: see Your feedback.</p>}
                <a className="btn link" href={CANT[read.cant].href} onClick={onClose}>
                  {CANT[read.cant].link}
                </a>
                {notRight}
              </div>
            )}
            {read.state === "unread" && (
              <div className="card" role="status">
                <p>I couldn't read that. Try one thing a line, or fill in the form.</p>
                <p className="tiny mute">Sent to be fixed: see Your feedback.</p>
                <button
                  type="button"
                  className="btn"
                  onClick={() => onSpendForm({ amountText: read.amount ?? undefined })}
                >
                  Open the spend form
                </button>
                {notRight}
              </div>
            )}
            {read.state === "cards" && (
              <ToldCards
                data={data}
                today={today}
                items={items}
                isSaved={(id) => saved.includes(id)}
                wasOpened={(id) => unsure.includes(id)}
                actions={actions}
                onSaved={(ids, all) => {
                  setSaved((s) => [...s, ...ids]);
                  // Words with saved cards would add them twice when read again.
                  helper.keepDraft("", "");
                  if (all) onClose();
                }}
                onUndone={(ids) => setSaved((s) => s.filter((x) => !ids.includes(x)))}
                onSkip={(id, all) => {
                  setSaved((s) => [...s, id]);
                  helper.keepDraft("", "");
                  if (all) onClose();
                }}
                onChange={(item, page) => change(item, page)}
                onPot={onPot}
              >
                {notRight}
              </ToldCards>
            )}
          </>
        )}
        {!done && helper.asks.length > 0 && (
          <section className="asks" aria-labelledby="tell-open-h">
            <h3 id="tell-open-h">Your laptop has these</h3>
            {helper.asks.map((a) => (
              <AskRow key={a.id} ask={a} onOpen={() => setAskId(a.id)} />
            ))}
          </section>
        )}
      </>
    );
  }

  // Undo took out what a laptop card's own form had saved: the card can be saved again.
  const undone = entered.filter((x) => !x.still(data)).map((x) => x.id);
  useEffect(() => {
    if (askId && undone.length) helper.unsaved(undone);
    // Once for each entry taken out, not on every draw.
  }, [askId, undone.join()]);

  // Saved up or removed on another phone: back to an empty Tell it.
  const had = useRef(false);
  useEffect(() => {
    if (ask) had.current = true;
    else if (had.current) {
      had.current = false;
      setAskId(null);
      setBox(false);
    }
  }, [ask]);

  return (
    <div className="sheet-back" onClick={onClose} onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <section
        className="sheet tell-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tell-h"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <div className="row">
          <h2 id="tell-h" className="grow">
            Tell it
          </h2>
          <button type="button" className="btn ghost shut" aria-label="Close" onClick={onClose}>
            ✕
          </button>
        </div>
        {shown}
      </section>
    </div>
  );
}

/** Opens a card's own form, on the page the card belongs to. */
function ToldForm({
  item,
  label,
  onOpen,
}: {
  item: ToldItem;
  label: string;
  onOpen: (page: string) => void;
}) {
  return (
    <button type="button" className="btn pri" onClick={() => onOpen(cardPage(item))}>
      {label}
    </button>
  );
}

/** Sends feedback on a tap, and says whether it went. */
function FeedbackBtn({
  label,
  send,
  disabled,
}: {
  label: string;
  send: () => Promise<boolean>;
  disabled?: boolean;
}) {
  const [state, setState] = useState<"idle" | "busy" | "sent" | "failed">("idle");
  if (state === "sent")
    return (
      <p className="small" role="status">
        Sent: see Your feedback.
      </p>
    );
  return (
    <>
      <button
        type="button"
        className="btn"
        disabled={disabled || state === "busy"}
        onClick={async () => {
          setState("busy");
          setState((await send()) ? "sent" : "failed");
        }}
      >
        {label}
      </button>
      {state === "failed" && (
        <p className="small" role="alert">
          Couldn't send it. Check the connection.
        </p>
      )}
    </>
  );
}

/** "Not right?": what is wrong, in his words, read again by the laptop or only sent as feedback. */
function NotRight({
  helper,
  draft,
  busy,
  canRead,
  onRead,
  onFeedback,
  onBack,
}: {
  helper: HelperAsks;
  /** Which words these are, so closing keeps them. */
  draft: string;
  busy: boolean;
  /** The account has a helper, and it has something to read again. */
  canRead: boolean;
  onRead: (words: string) => Promise<boolean>;
  onFeedback: (words: string) => Promise<boolean>;
  onBack: () => void;
}) {
  const key = `not-right|${draft}`;
  const [words, setWords] = useState(helper.draft(key));
  const type = (w: string) => {
    setWords(w);
    helper.keepDraft(key, w);
  };
  return (
    <div className="card tell-ask">
      <label className="field">
        <b>What is wrong, or anything else to say?</b>
        <textarea rows={3} maxLength={500} value={words} onChange={(e) => type(e.target.value)} />
      </label>
      {canRead && (
        <button
          type="button"
          className="btn pri"
          disabled={busy || !words.trim()}
          onClick={async () => {
            if (await onRead(words.trim())) helper.keepDraft(key, "");
          }}
        >
          Read it again
        </button>
      )}
      <FeedbackBtn
        key={words}
        label="Just send it as feedback"
        disabled={busy || !words.trim()}
        send={async () => {
          const ok = await onFeedback(words.trim());
          if (ok) helper.keepDraft(key, "");
          return ok;
        }}
      />
      <button type="button" className="btn ghost" onClick={onBack}>
        Back
      </button>
      <p className="tiny mute">Feedback goes to be fixed, with the numbers hidden.</p>
    </div>
  );
}

/** How the feedback about an ask is going; the phone is told once it is done (SAB-190). */
function howFiled({ status, reply }: NonNullable<HelperAsk["filed"]>) {
  if (status === "not doing") return reply ?? "It will not be done.";
  const now = status === "new" ? "" : `Now: ${STATUS_WORDS[status]}. `;
  return `${now}You get an alert when it is done, if alerts are on.`;
}

const ASK_SAYS = { cards: "Ready to check", question: "Has a question", cant: "Can't do it yet" };

/** One open ask in a list: his words and how it is going. */
export function AskRow({ ask, onOpen }: { ask: HelperAsk; onOpen: () => void }) {
  const how = isWaiting(ask)
    ? "Waiting for your laptop"
    : ask.state === "failed"
      ? "Could not read it"
      : ask.filed?.status === "done"
        ? "Done: try it again"
        : ASK_SAYS[ask.answer?.kind ?? "cards"];
  return (
    <div className="env-row paper plum" data-testid="helper-ask">
      <span className="grow">
        <b className="tell-line">{ask.text}</b>
        <span className="tiny mute block">{how}</span>
      </span>
      <button type="button" className="btn" onClick={onOpen}>
        Open
      </button>
    </div>
  );
}
