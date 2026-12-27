# Tell it: plain words read by rules on the phone

Decided 2026-12-20 (SAB-120, built in SAB-121). The user wants to say what happened in plain words and have the entry filled in, instead of tapping through a form each time.

- **Rules on the phone.** A pure money module (`src/money/plain-words.ts`) reads the common lines: an amount, a currency, a day and the user's own pot, place, card, person and bill names, for spends, bill payments, extra income, money lent, borrowed and got back. It works offline, costs nothing, answers at once and sends nothing anywhere.
- **No guessing.** A line with none of the kinds it knows is left unread: the spend form opens instead. Several things in one line are read only when each part is clear on its own, else the whole line is left unread (SAB-182, 2026-12-27; before, any second amount left it unread). A guessed day, kind, place or spend is marked `?` on its card.
- **Nothing is saved without a tap.** The reader only fills in cards; Save goes through the same route and checks as the form, so the money rules and the second-user guarantees stay as they are.

Rejected for now: an AI model as a reader. A Workers AI backup reader for lines the rules leave is built and kept on a branch (`feat/tell-it-backup-reader`) until the user decides on it; it is a new Cloudflare service, so it waits for that yes.

## Consequences

- Lines the rules don't know need the form; the rules grow from the lines that fail.
- The amount reader (`readAmounts`, `toldMinor`) is shared with the bank message parser (SAB-118).
