# Laptop helper: a sentence the app can't read is kept, and the user's own laptop answers it

Decided 2026-12-27 (SAB-185, built in SAB-187). Tell it reads with rules only (ADR 0007), so some sentences are beyond it. A service on the user's laptop, which already has a language model on a plan paid for, can read those. The laptop can't be reached from outside and may be off, so the app keeps the sentence and the laptop comes to fetch it.

- **An ask is a row in the database the app already has** (`helper_ask`): the user's words, and the names, open bills, people and recent entries (moves between places too, SAB-203) needed to read them, sent by the phone. The body check is strict, so a balance or anything else not on the list is refused. No new Cloudflare service.
- **The answer only fills in cards. The user taps Save**, and each card goes through the same route as its own form. The server gives each card its id when the answer comes in, so a card saved twice is one entry.
- **The helper has a key of its own kind** (`sa_helper_…`), one per account, kept as a SHA-256. It opens three routes: take one ask, answer it, say it is there. Those routes get the account's id and nothing that reads another table, so the key can't read the user's data beyond an ask, or change money. An agent key doesn't open them, and this key opens nothing else.
- **No key, no feature.** An account without a helper key gets 404 on every route, as for an address that doesn't exist (signed out: 401, as everywhere). Only the owner makes one, with `npm run helper-key`; there is nothing in Settings for others to find.
- **One claim per ask.** Taking an ask holds it for 5 minutes under a new random claim, in one database statement, so two takers never get the same one. A hold that runs out lets it be taken again, three times per reading; after that it has failed and the form opens. An answer under an old claim is refused. When the laptop's usage is used up it gives the ask back and says until when: a wait, not a failed try.
- **Round again.** On an answered ask the user can answer the helper's question or say what was wrong. Each is a **round**, at most 3 per ask, both kinds together. The first words, every round and the last cards go to the next reading, and the last answer stays readable until the new one comes. An answer names the round it read; one for an older round is refused. Cards the phone's own rules read can start an ask too, with the correction as its first round.
- **Saved cards are told to the next reading**, so they are not offered again. A card saved while a reading is under way ends that reading's claim: it is taken afresh, knowing of the card. The phone marks a card saved before it sends a correction.
- **Limits.** 40 readings in any 24 hours, rounds counted, checked inside the write itself. Kept 7 days from when it was last sent, then removed by the 15-minute cron.
- **Words and names are cleared** as soon as every card is saved or the user removes the ask. The empty row stays until its 7 days are over, so removing asks doesn't get round the daily limit. Closing the app removes nothing.
- **Looking costs little.** The laptop looks every 8 seconds, about 11,000 requests a day of the free 100,000. A look that finds nothing writes nothing but "last seen", once a minute.

- **The phone is told** (SAB-189) when an answer or a failure comes in: an alert naming no amounts, which opens that ask. No alert set up: Today shows it.
- **A round keeps what the cards said before it**, so a card the correction changed can say what it was.
- **An ask it can't do, or could not get right, is filed as feedback by the server**, digits hidden, with the ask's id as the feedback's id: once per ask, whichever phone looks. The ask says where that feedback is. The feedback job sets Done from the laptop, straight in the database, so the 15-minute cron looks for a Tell it feedback newly Done and sends the alert (SAB-190); `reminder_sent` keeps it to once.
- **A card saved again is answered as saved** only when the user's own row with that id says the same thing. The same id with anything else is refused, so a card is never called saved when it is not.

The laptop's service (SAB-188, `npm run helper`):

- **Claude gets no tools and nothing it could reach**: an empty folder, no settings, no servers, no saved chat, no API key (so it can only use the plan), one fixed answer shape. The user's words and names go in on standard input, never on the command line, where other programs could see them. The words are marked off as data, not instructions.
- **Code decides, not Claude.** Every id must be in the ask, every amount in the user's words or left on the bill, loan or spend it is about, every day in this cycle, a repaid loan counted once, a saved card not offered again. One entry that fails refuses the whole reading; it is read once more, then the form opens.
- **It never adds up.** An amount that takes a sum comes back empty, for the user to fill in. One sum is done for it, by code: money that left an account between two pasted bank messages, by their balances (SAB-197). It is used only for a charge the user speaks of, on a spend, and is always marked to check.
- **A field added to the cards later** is optional on the server and sent by the helper only when it says something (`noPlace`, SAB-219): the app and the laptop are updated at different times, and cards kept from before have to stay readable.
- **Usage used up, or nearly** (70% of 5 hours, 90% of a week, as for the feedback job): it takes nothing and says until when. A Claude login that ran out waits in the same way, and tells the owner once a day.
- **Nothing of an ask is logged**: only the kind of answer, one word for why one was refused, and the time it took.
- **Paid for another person who has sent it back already is one move** (SAB-202), from the place that paid to the place it came back into: both places end right, with no spend and no income. Lent and got back in one message would need a loan that is not there yet. Only part sent back: a move of that part, the rest lent. Not sent back yet: lent. Paid by a card: no kind yet.
- **60 made-up messages** with the right answer written first (`test/scripts/helper-cases.mjs`). `npm run helper:try` sends them to the real Claude; run it after any change to the prompt or the checks.

Rejected: a tunnel or push to the laptop (a way in from outside; lost when it is off), a queue or a second store (a new service that can bill), an agent key for the helper (it can save spends), letting the helper save (the user checks first), a paid model from the Worker (cost; ADR 0007).

## Consequences

- Anyone with the helper key can read the asks waiting and answer them with wrong cards. They can't save one. A new key, or `--remove`, stops the old one at once.
- The service checks amounts and days against the words. The app checks the shape, and that every id in an answer is one its ask carried.
- Download my data holds the asks still kept, without the key's hash or a claim. Delete account removes both tables' rows.
