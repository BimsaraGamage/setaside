import type { ComponentProps, CSSProperties, ReactNode } from "react";
import { dayLabel } from "./data";

/**
 * The parts of the Envelopes look that need more than a class (SAB-157). The rest is in `styles.css`: a paper
 * slip is `.card`, a dashed row is `.li`, a pile of overlapping envelopes is `.pile` with an `.env-row` each.
 */

export const PAPERS = ["rose", "sky", "leaf", "sun", "clay"] as const;
/** A colour of paper. Plum is only for the one main envelope of a screen. */
export type Paper = (typeof PAPERS)[number] | "plum";

/** The paper a thing always has: from its name, so rent is the same colour on every screen. */
export function paperOf(name: string): Paper {
  let n = 0;
  for (const c of name.trim().toLowerCase()) n = (n * 31 + (c.codePointAt(0) ?? 0)) >>> 0;
  return PAPERS[n % PAPERS.length] as Paper;
}

/**
 * An envelope with a note in it that stands higher the fuller it is: `up` 0 (empty) to 1 (full). `note` always
 * shows whole; the children are on the envelope itself. The height is only a picture, so say the amount in words
 * too. With `href` the whole envelope is a link. `size`: "tall" for goals, "hero" for a screen's main one.
 */
export function Envelope({
  paper,
  up = 1,
  size,
  note,
  children,
  className,
  style,
  ...rest
}: {
  paper: Paper;
  up?: number;
  size?: "tall" | "hero";
  note: ReactNode;
} & ComponentProps<"a">) {
  // 0 of 0 is not a number: an empty envelope.
  const height = Math.min(1, Math.max(0, up || 0));
  const Tag = rest.href ? "a" : ("div" as "a");
  return (
    <Tag
      {...rest}
      className={`env paper ${paper}${size ? ` ${size}` : ""}${rest.href ? " link" : ""}${className ? ` ${className}` : ""}`}
      style={{ ...style, "--up": height } as CSSProperties}
    >
      <div className="env-note">{note}</div>
      <div className="env-pocket">{children}</div>
    </Tag>
  );
}

/** The round postmark on an envelope row: a day with its month ("12", "Dec") or its ending ("12", "th"). */
export function Postmark({ day, word }: { day: ReactNode; word: string }) {
  return (
    <span className="postmark">
      <b>{day}</b>
      <span>{word}</span>
    </span>
  );
}

/**
 * An envelope of a pile for something due on a day: the day on its postmark, then the name with its note, and the
 * amount. `off` is only its outline: not set aside now, or finished. Without `href` it is the opened thing's own.
 */
export function DayRow({
  day,
  name,
  note,
  amount,
  off,
  href,
}: {
  day: string;
  name: string;
  note?: string;
  amount: string;
  off?: boolean;
  href?: string;
}) {
  const [weekday, date, month = ""] = dayLabel(day).split(" ");
  const Tag = href ? "a" : ("div" as "a");
  return (
    <Tag className={`env-row paper ${paperOf(name)}${off ? " off" : ""}${href ? " link" : ""}`} href={href}>
      <Postmark day={date} word={month} />
      <span className="grow">
        <b>{name}</b>
        <span className="tiny block">{weekday}</span>
        {note && <span className="tiny mute block">{note}</span>}
      </span>
      <b>
        <Money>{amount}</Money>
      </b>
    </Tag>
  );
}

/** The one big amount on a hero envelope's note, as big as fits on one line. */
export function Sum({ children, ...rest }: { children: string } & Omit<ComponentProps<"b">, "children">) {
  return (
    <div className="sum">
      <b {...rest} style={{ "--chars": children.length } as CSSProperties}>
        <Money>{children}</Money>
      </b>
    </div>
  );
}

/** Money as `formatMoney` writes it, its currency sign small and light: "Rs 4,800", "−$40". */
export function Money({ children }: { children: string }) {
  const [, before = "", sign = "", amount = children] = /^([−-]?)([^\d−-]+)(.*)$/.exec(children) ?? [];
  return (
    <span className="money">
      {before}
      {sign && <span className="sign">{sign}</span>}
      {amount}
    </span>
  );
}
