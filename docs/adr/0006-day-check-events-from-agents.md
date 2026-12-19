# Day check: events of a day sent in by agents

Decided 2026-12-20 (SAB-115). The user wants one place to pick a day and see whether everything that happened that day got recorded, instead of looking in several places. The things that happen are not all in Setaside: bank messages are read by an agent in a chat, and laptop sessions and shared work live on the user's own computer. Setaside runs on Cloudflare and cannot read any of them.

So agents **send the events in**, with the agent key they already have (ADR 0005): `POST /api/agent/events`, up to 100 at once. Each event has the sender's own `ref` (sending it again changes the same row, so a sender can resend a whole day safely), a `kind` label the sender picks ("Bank message", "Laptop session", "Shared work"), the day, an optional time, a title, and either:

- **an amount and currency**: Setaside decides. It is recorded once a spend or money lent of that amount and currency is in Setaside that day; each entry answers one event, the closest in time. Saving the spend later turns it to recorded with no resend.
- **a status** (recorded or missing) and where it got recorded: the sender checked it itself (a laptop session that has a ticket, a shared work item that was written up).

The user can mark an event **Recorded** or **Not needed** in the app; a resend keeps the mark. Spends and money lent no event names are listed too, as recorded.

- Same agent key, no new kind of key: the event route sits in `agentRoutes` behind the agent check; reading and marking sit behind the user check.
- Free labels, not a fixed list of kinds, so a new source needs no release.
- Events hold titles, not message text: a sender writes a short title ("Card used at a shop"), never the bank message or card number.

Rejected: Setaside reading the laptop or the chats itself (it can't reach them, and giving it access would widen what a leak exposes), a fixed list of event kinds (every new source would need a release), matching bank messages on the agent's side (the spend is often saved after the message, so the answer would go stale).

## Consequences

- A key can now add events as well as spends and money lent; Remove still stops it at once.
- Events are in Download my data and go with Delete account, like any owned table.
