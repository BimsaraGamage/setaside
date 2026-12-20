# Bank messages: every bank SMS read on arrival, with a nudge to add it

Decided 2026-12-20 (SAB-119). The user wants every bank SMS that comes in to be read, the spend filled in, and a phone notification asking to add it as it is, change it, or skip it, instead of typing each card payment by hand. Old messages are not needed for now.

- **A free SMS forwarder on the phone posts each SMS to Setaside.** Android lets a web app read no SMS, so a small open-source app does it: "SMS to URL Forwarder" (F-Droid, MIT, free, no account). It posts `{from, text, sentStamp, receivedStamp}` to `POST /api/agent/sms` with an agent key (ADR 0005) in its Authorization header, only for the senders its filter lets through. iPhone can't forward SMS by itself; there a Shortcuts automation or the laptop sender can post the same body.
- **Rules read the message, on the server** (`src/money/bank-message.ts`). The amount reader is Tell it's (`readAmounts`, ADR 0007). A message with no money-out word, or an OTP, a decline, a statement, a due date, a refund, a credit or an ATM withdrawal, is answered 200 "not a spend" and nothing is kept, so the forwarder doesn't retry. The amount is the first one marked with a currency that isn't a balance or a limit; the shop is the words after "at" or "paid to".
- **One message is one Day check event** (ADR 0006), with the same `ref` as the laptop sender (`msg-` + sha256 of the message with spaces collapsed), so the same SMS sent from both is one event. The **message text is never stored**: only the ref, the sender name, the reading (day, time, shop as title, amount) and the place or card it was matched to.
- **Ask only when it isn't recorded.** When the Day check already finds a spend of that amount that day, the event is saved quietly. Otherwise it is an **ask**: a push to every device with alerts on, "Rs 450 · Tea Hut?", and a card on Today, "N bank messages to add".
- **Three answers.** **Add** saves the spend as read (Android notification button, or the Today card); **Change** opens the spend sheet filled in (a tap on the notification, or the card); **Skip** marks the event Not needed. Add makes a spend with an id fixed by the user and the message, so Add pressed twice (notification and card) saves once. A message in a currency the user doesn't hold, or with no amount, has no Add: only Change and Skip.
- **It learns where the money came from.** The place or card is filled from a name in the message ("card ending … at", a place or card name), and otherwise from the last answered message of the same sender.

- **Share › Setaside as the backup** (SAB-118, decided 2026-12-20): without the forwarder, a message shared from Android's Share menu into the installed app goes through the same reader and ask. The service worker answers the share target, so the text never travels in a URL and needs no sign-in cookie on a cross-app post; the app deletes it from the phone at once and shows it, and sends it with its own sign-in only when he taps Read it: inside the service worker a real share can't be told from a web page posting to the share target, so a page could otherwise slip in a made-up message (and with it block a real one later).

Rejected: an Android app of our own (a store listing, a release line and SMS permission review for one user), reading old messages (not needed now), an AI model as a reader (cost and data leaving; ADR 0007), keeping the text for later re-reading (privacy).

## Consequences

- Anyone with an agent key can now cause a notification; Remove stops the key at once.
- Income in SMS is not read yet. ATM withdrawals are still "not a spend" here; pasted into Tell it they become a Move money card (SAB-123), since a move needs the user to confirm the cash place.
- A bank that writes its messages in a shape the rules don't know gets no ask; the rules grow from those messages, using made-up examples in tests.
