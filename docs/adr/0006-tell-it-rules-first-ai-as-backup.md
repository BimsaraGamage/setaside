# Tell it: rules first, Workers AI only as a backup reader

Decided 2026-12-20 (SAB-120, built in SAB-121). The user wants to say what happened in plain words and have the entry filled in, instead of tapping through a form each time.

- **Rules first, on the phone.** A pure money module (`src/money/plain-words.ts`) reads the common lines: an amount, a currency, a day and the user's own pot, place, card, person and bill names. It works offline, costs nothing and answers at once. A line with more than one amount, or none of the kinds it knows, is left unread rather than guessed.
- **Workers AI only as a backup reader**, for lines the rules leave, while online: `@cf/meta/llama-3.1-8b-instruct` in JSON mode behind `POST /api/tell-it`, the small model the free plan covers. It is sent **only the sentence and the user's own names** (pots, places, cards, people with money still out, this cycle's open bills); never amounts, balances, history or ids. Its answer is mapped to the user's own ids and kept only if every field checks (`checkTold`); otherwise it is refused.
- **Nothing is saved without a tap.** Both readers only fill in cards; Save goes through the same route and checks as the form, so the money rules and the second-user guarantees stay as they are.
- **Free plan only.** The account stays on Workers Free: past 10,000 Neurons a day the reader answers "limit" and the form opens; it never bills.

Rejected: an AI model as the first reader (slow, needs a connection, uses the daily Neurons on easy lines and sends every sentence out); a paid model or a bigger one (costs money); letting the model save directly (an unchecked guess would change money).

## Consequences

- Lines the rules can't read, with the user's names, are sent to Workers AI, which runs on Cloudflare in the same account as the Worker; no other service sees them.
- The free Neurons are shared with anything else on the account; on a busy day the backup reader answers "limit" more often, and the rules still work.
- A self-host can drop the `ai` block from `wrangler.jsonc` and keep the rules only.
