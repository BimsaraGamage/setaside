import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { cardCredit, cardInHand, formatMoney, isCardLimit, parseAmount } from "../money";
import type { CardActions } from "./Cards";
import { type Card, cardBalance, type Ready } from "./data";
import { Money, Sum } from "./Paper";
import { toText } from "./SpendSheet";

/**
 * A credit card drawn as the card itself (SAB-210, SAB-211): what he owes on it, its stripe filled as far as the
 * limit is used, and in words what is left. Credit left is only shown: it is the bank's money, never free money.
 */

const COLOURS = ["blue", "green", "plum"] as const;

/** A card's colour, by its place among the cards, so the first three never look the same. */
const colourOf = (data: Ready, card: Card) =>
  COLOURS[Math.max(0, data.cards.indexOf(card)) % COLOURS.length] as string;

const creditOf = (data: Ready, card: Card) => cardCredit(card.limitMinor, cardBalance(data, card));

/** "Rs 137,600 left to use", or a label that stands out: "Over the limit by Rs 1,500". Nothing without a limit. */
function Left({ data, card, words }: { data: Ready; card: Card; words: string }) {
  const credit = creditOf(data, card);
  if (!credit) return null;
  return credit.overMinor > 0 ? (
    <span className="over-limit" data-testid={`card-left-${card.name}`}>
      Over the limit by <Money>{formatMoney(credit.overMinor, card.currency)}</Money>
    </span>
  ) : (
    <span data-testid={`card-left-${card.name}`}>
      <b>
        <Money>{formatMoney(credit.leftMinor, card.currency)}</Money>
      </b>{" "}
      {words}
    </span>
  );
}

/** The drawn card. `foot`: the line under what he owes. One not in use is only an outline, with what he owes. */
function Plastic({
  data,
  card: k,
  foot,
  href,
  testId,
}: {
  data: Ready;
  card: Card;
  foot?: ReactNode;
  href?: string;
  testId: string;
}) {
  const balance = cardBalance(data, k);
  const credit = k.archived ? null : creditOf(data, k);
  const Tag = href ? "a" : ("div" as "a");
  return (
    <Tag className={`plastic ${k.archived ? "off" : colourOf(data, k)}`} href={href}>
      <span className="row">
        <b className="grow">{k.name}</b>
        <span className="chip-gold" aria-hidden="true" />
      </span>
      {credit && (
        <span className={`stripe${credit.overMinor > 0 ? " over" : ""}`} aria-hidden="true">
          <span style={{ width: `${credit.used * 100}%` }} />
        </span>
      )}
      <span>
        <span className="small block">{balance < 0 ? "In credit" : "You owe"}</span>
        <Sum data-testid={testId}>{formatMoney(Math.abs(balance), k.currency)}</Sum>
      </span>
      {foot && <span className="ends">{foot}</span>}
    </Tag>
  );
}

/** The card with what is left and its limit under it: Money's list and the card's own page. */
export function CardFace({ data, card, href }: { data: Ready; card: Card; href?: string }) {
  const limit = card.limitMinor ? <Money>{formatMoney(card.limitMinor, card.currency)}</Money> : null;
  const foot = card.archived ? (
    "Not in use"
  ) : limit ? (
    <>
      <Left data={data} card={card} words={href ? "left" : "left to use"} />
      <span>
        {href ? "of" : "Limit"} {limit}
      </span>
    </>
  ) : (
    "No limit set"
  );
  return (
    <Plastic
      data={data}
      card={card}
      foot={foot}
      href={href}
      testId={href ? `card-balance-${card.name}` : "card-balance"}
    />
  );
}

/** Today's card (SAB-210): the one used last, in a pocket that says what is left; the others behind one tap. */
export function TodayCard({ data, actions }: { data: Ready; actions: CardActions }) {
  const [setting, setSetting] = useState(false);
  const card = cardInHand(data.cards, data.spends);
  if (!card) return null;
  const others = data.cards.filter((k) => !k.archived && k.id !== card.id);
  const over = others.filter((k) => (creditOf(data, k)?.overMinor ?? 0) > 0).length;
  return (
    <section aria-label="Card" className="slot" data-testid="today-card">
      <Plastic data={data} card={card} href={`#Card/${card.id}`} testId="today-card-balance" />
      <div className="slot-front">
        {card.limitMinor ? (
          <Left data={data} card={card} words="left to use" />
        ) : (
          <button type="button" className="btn" onClick={() => setSetting(true)}>
            Set the limit
          </button>
        )}
        {others.length > 0 && (
          <a href="#Money" data-testid="more-cards">
            +{others.length} {others.length === 1 ? "card" : "cards"}
            {over > 0 && `, ${others.length === 1 ? "" : `${over} `}over the limit`} ›
          </a>
        )}
      </div>
      {setting && <LimitSheet data={data} card={card} actions={actions} onClose={() => setSetting(false)} />}
    </section>
  );
}

/** Set, change or take off a card's limit; says what it leaves before it is saved. */
export function LimitSheet({
  data,
  card: k,
  actions,
  onClose,
}: {
  data: Ready;
  card: Card;
  actions: CardActions;
  onClose: () => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);
  const [text, setText] = useState(k.limitMinor ? toText(k.limitMinor, k.currency) : "");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const money = (m: number) => formatMoney(m, k.currency);
  const typed = text.trim() === "" ? null : parseAmount(text, k.currency);
  const valid = (text.trim() === "" || typed !== null) && isCardLimit(typed);
  const balance = cardBalance(data, k);
  const credit = valid ? cardCredit(typed, balance) : null;
  const owes = balance < 0 ? `In credit ${money(-balance)}` : `You owe ${money(balance)}`;

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setFailed(false);
    const done = await actions.setLimit(k, typed);
    setBusy(false);
    if (done) onClose();
    else setFailed(true);
  }

  return (
    <div className="sheet-back" onClick={onClose} onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <section
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="limit-h"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="limit-h">Card limit</h2>
        <form className="stack limit-form" onSubmit={save}>
          <label className="field">
            Limit ({k.currency})
            <input
              ref={field}
              value={text}
              inputMode="decimal"
              onChange={(e) => {
                const t = e.target.value;
                if (t === "" || parseAmount(t.replace(/\.$/, ""), k.currency) !== null) setText(t);
              }}
            />
            <span className="tiny mute">
              It is on your statement or in the bank's app. Leave it empty for no limit.
            </span>
          </label>
          {credit && (
            <p className="small" data-testid="limit-leaves">
              {credit.overMinor > 0
                ? `${owes}: over the limit by ${money(credit.overMinor)}.`
                : `${owes}, so ${money(credit.leftMinor)} is left to use.`}
            </p>
          )}
          <p className="tiny mute">Left on the card is the bank's money. It never adds to free money.</p>
          {failed && <p className="error">Not saved. Check the connection and try again.</p>}
          <button
            type="submit"
            className="btn pri"
            disabled={busy || !valid || typed === (k.limitMinor ?? null)}
          >
            Save
          </button>
        </form>
      </section>
    </div>
  );
}
