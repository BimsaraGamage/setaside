# Day check: payments seen outside the app, sent in by agents

Decided 2026-12-20 (SAB-115). The user wants one place to pick a day and see whether every money event of that day got recorded in Setaside, instead of checking the bank messages against the spends by hand. Bank messages and purse spends never reach Setaside: the user pastes them into a chat, and an agent saves the spend with its agent key (ADR 0005). So Setaside only knows a payment happened if the agent tells it.

So agents **send the payments in**, with the agent key they already have: `POST /api/agent/events`, up to 100 at once. Each has the sender's own `ref` (sending it again changes the same row, so a sender can resend safely), a `kind` label ("Bank message", "Purse"), the day, an optional time, a short title, and its amount and currency. Setaside decides: it is recorded once a spend or money lent of that amount and currency is in Setaside that day; each entry answers one payment, the closest in time. Saving the spend later turns it to recorded with no resend.

The user can mark one **Recorded** or **Not needed** in the app; a resend keeps the mark. Spends and money lent no payment names are listed too, as recorded.

- Same agent key, no new kind of key: the event route sits in `agentRoutes` behind the agent check; reading and marking sit behind the user check.
- A free label, not a fixed list, so a new source of payments needs no release.
- Titles, not message text: a sender writes "Card used at a shop", never the bank message or a card number.
- Only money: events of the user's day outside money (work, sessions) are out of scope.

Rejected: matching on the agent's side (the spend is often saved after the message, so the answer would go stale), a sender-set "recorded" status (only Setaside's own entries decide).

## Consequences

- A key can now send payments seen as well as save spends and money lent; Remove still stops it at once.
- Events are in Download my data and go with Delete account, like any owned table.
