import { formatMoney, type PaymentMade, paidTotals } from "../money";
import type { Commitment } from "./data";
import { Money } from "./Paper";

/** TEMPORARY: which of the two pictures to draw (SAB-171), "?look=b" for the second. */
export const lookB = () => new URLSearchParams(window.location.search).get("look") === "b";

const KIND: Record<string, string> = {
  card_bill: "Card bill",
  plan_payment: "Instalment",
  person_payback: "Payback",
};

/** "Rs 20,000 and $15": what payments come to, each currency as it was paid. */
export function PaidSum({ made, first }: { made: PaymentMade<Commitment>[]; first: string }) {
  return paidTotals(made, first).map((t, i) => (
    <span key={t.currency}>
      {i > 0 && " and "}
      <Money>{formatMoney(t.minor, t.currency)}</Money>
    </span>
  ));
}

/** Payments among spends (SAB-171): the bill's name and "Bill · part paid"; tapping one opens that payment. */
export function PaymentRows({ made }: { made: PaymentMade<Commitment>[] }) {
  return made.map(({ commitment: c, payment: p, part }) => (
    <a
      key={p.id}
      className="li tap link"
      href={`#Payment/${encodeURIComponent(p.id)}`}
      data-testid="paid-row"
    >
      <span className="grow">
        {c.name}
        <span className="tiny mute block">
          {[p.unsent && "Not sent", KIND[c.kind] ?? "Bill", part ? "part paid" : "paid"]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </span>
      <b className="when">
        <Money>{formatMoney(p.amountMinor, p.currency)}</Money>
      </b>
    </a>
  ));
}
