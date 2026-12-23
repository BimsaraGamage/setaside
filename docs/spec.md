# Setaside · v0.1 spec

Setaside is an open-source, mobile-first web app. After every salary it sets aside the **commitments** of the **pay cycle** and shows the **free money** left, the **daily allowance** for non-essential spending and a **run-out verdict** from the current spending speed. The main view is a list of upcoming commitments plus the allowance, not a chart. It runs on Cloudflare's free plan and costs nothing to deploy or run.

Words in **bold** are defined in [GLOSSARY.md](../GLOSSARY.md). Tables: [data-model.md](data-model.md). Hard-to-reverse choices: [adr/](adr/). Build order: [backlog.md](backlog.md).

Spec written 2026-11-12. It is the source of truth for v0.1; once copied into the repo it is changed through pull requests like the code.

## Contents

1. [Scope of v0.1](#1-scope-of-v01)
2. [Pay cycle](#2-pay-cycle)
3. [Commitments](#3-commitments)
4. [Pots](#4-pots)
5. [Savings, extra income and prepayments](#5-savings-extra-income-and-prepayments)
6. [Cycle end and salary day](#6-cycle-end-and-salary-day)
7. [Daily allowance, spending speed and verdict](#7-daily-allowance-spending-speed-and-verdict)
8. [Two currencies](#8-two-currencies)
9. [Cards, instalment plans and people](#9-cards-instalment-plans-and-people)
10. [Screens](#10-screens)
11. [Offline use](#11-offline-use)
12. [Reminders](#12-reminders)
13. [Login and per-user data](#13-login-and-per-user-data)
14. [Data download and delete account](#14-data-download-and-delete-account)
15. [Stack and architecture](#15-stack-and-architecture)
16. [Testing](#16-testing)
17. [Repo, workflow and releases](#17-repo-workflow-and-releases)
18. [Deploy and self-hosting](#18-deploy-and-self-hosting)
19. [Not in v0.1](#19-not-in-v01)

---

## 1. Scope of v0.1

v0.1 is the version the maintainer uses every day and the version the repo goes public with. It contains everything in this spec:

- pay cycle, commitments, pots, savings, extra income, cycle end and salary day (sections 2–6);
- daily allowance, spending speed and run-out verdict (7);
- two currencies: salary in one, spending in another (8);
- card spends and card balances, instalment plans with their progress page, money lent to or borrowed from people (9);
- places: where the money is, with what can be spent from each (6, Where my money is);
- every screen in section 10, including past cycles;
- offline spend entry (11), reminders (12), login (13), data download and delete account (14);
- feedback with a screenshot and the last steps in the app, for fixing, and what became of it (14, Feedback).

**Users.** v0.1 serves one person, but is ready for many: real login and every record tied to one account from day one. Only addresses on the **allowed-email list** can make an account.

**Spend entry** is manual and phone first: an amount and an optional note, in a few seconds.

**Core model: set aside up front.** On salary day every commitment, pot and savings set-aside of the cycle is reserved; only free money is tracked day to day. There is no cash-flow view and no balance projection; **places** (section 6, Where my money is) only show where the money is now: balances the user types, moved by the entries saved since.

**Locale.** English only. Numbers in Sri Lanka style (`Rs 1,850`, `$1,200`). Dates and "today" follow the user's **home time zone**.

## 2. Pay cycle

- A **pay cycle** starts when a salary is entered and ends when the next salary is entered. No calendar dates are involved.
- The entered salary amount is the truth. A salary that differs from last time needs no special handling.
- **Expected salary day.** On salary day the app suggests the next one from the usual pay day: the first one after the later of today and the ending cycle's expected salary day, so an early salary never suggests the pay day it just covered (SAB-87); the user confirms it and can change it later. The daily allowance counts days up to it.
- **Salary early:** entering it ends the current cycle early.
- **Salary late:** when the expected salary day comes with no salary entered, Today says the salary is late ("expected Mon 30 Nov, 2 days ago") and asks for a new expected day, after today. What is left is spread over the extra days. Until a new day is given, all free money is today's (no days left).
- **Set-asides larger than the salary:** if commitments + pots + savings set-aside are more than the salary plus the free money last cycle brings in (steps 2 and 3 of section 6; compared at the **counting rate** when currencies differ), the app shows the gap before the cycle starts; the user lowers something or takes money from savings. It is a warning: Start new cycle stays allowed.
- **Ended cycles are locked.** Nothing in an ended cycle can be added, changed or deleted. A forgotten spend from last cycle is entered in the current cycle; the leftover correction on salary day (section 6) is the only fix to an ended cycle.
- **Spends can be dated back** only within the current cycle.
- **Undo salary day:** allowed until anything new is entered or changed after salary day: a spend, payment, commitment, pot, savings movement, prepayment, income, underspend answer or Every cycle change. Changing the salary amount or the expected salary day doesn't count. It removes the new cycle and everything salary day made (its cycle-end choices, generated commitments, Paid it payments, new pots and pot amounts, Every cycle changes) and reopens the old cycle as it was. It is asked once more before it is done, and has no Undo of its own (salary day can be done again). When a goal counts on what salary day put in savings (the leftover, a set-aside marked paid), it asks about that goal too (SAB-138, section 5). The salary amount itself stays editable during the current cycle (Plan).

### First use

The first cycle usually starts mid-cycle. The user enters:

1. salary currency, spending currency, home time zone (suggested from the phone) and usual pay day;
2. the money they hold now, per currency;
3. the expected salary day;
4. only the bills still unpaid before that day, and any pots.

This makes a short first cycle. The money held is stored as opening income. Screen: the salary-day steps (section 6) with step 1 asking "money you have now" per currency and steps 2–3 skipped.

Step 4 is salary day's commitments and pots screens. Bills can be due from today on (one already late is put on today); one due after the expected salary day is allowed and is coming up only. "Every cycle" on a bill makes its template. Pots are all new; the starter names are offered, and the amount given is also the pot's usual amount. The summary shows the bills set aside, the pots, free money and the gap (bills + pots more than the money held); like salary day, the gap is a warning and Start stays allowed.

### Editing

Spends, payments and commitments can be edited or deleted at any time within the current cycle; every number recalculates. Deletes are real deletes; the only undo is the on-screen Undo right after a change.

## 3. Commitments

A **commitment** is an essential expense with an amount, a currency and a due date. Kinds: bill, savings set-aside, card bill, instalment-plan payment, payback to a person, payback to savings.

- **Recurring commitments** ("Every cycle") are filled in on salary day with the last amount and day; the user changes or removes any, then confirms. A recurring commitment can be paused. The "Every cycle" switch on a commitment keeps its template in step: changing the commitment changes the last amount and day (the day of the month of its due date; a day past a month's end falls on its last day), switching it off or deleting the commitment stops it repeating. On salary day, the amount and day confirmed become the last ones; removing a row skips it for this cycle only, switching its Every cycle off stops it repeating, also when the row is then removed (SAB-126); each says which under Remove. A filled row with the same name, amount, currency and day as one above it is flagged as a likely double. The new due date is the first such day on or after the day the salary was received.
- A commitment can be **added or edited at any time**; free money and today's allowance change at once.
- **Paying.** The user marks it paid with the real amount and date (in the current cycle, up to today). Paid more than planned lowers free money by the gap at once; paid less raises it once the commitment is finished.
- **Part payments** are allowed. Each payment is recorded, the rest shows as "still to pay", and the commitment is done when marked finished. Pay has a "This finishes it" switch, on when the amount covers what is still to pay. A finished commitment can be reopened; it takes no payments until then. Deleting a payment of a finished commitment opens it again, so what is still to pay is set aside again; its Undo puts the payment back and finishes it again. A payment on one due after the expected salary day comes out of free money at once.
- **Not enough to move all of it** (SAB-128): when the set-asides are more than the money there is, the Move page of a savings set-aside says what can be moved now with the rest still covered (still to move, less what the set-asides are short; for a coming-up one, what is kept for it and what is free; a dollar one also leaves the dollars the rupees short need, at the reserve rate, section 8) and what stays to move, and fills in the first. It does not stop the user from moving another amount.
- **What can go toward a share now** (SAB-129). That same number shows on the goal's page ("You can put $200 toward this now; everything else stays covered") and, when only part of the share can move, on Today under the main card's free money. Both open the move. "How it was worked out" lists the steps: the money held in that currency, less savings, card spends, pots, other bills and set-asides, and less the dollars the rupee set-asides need past the rupees held (at the reserve rate; for a rupee share, dollars to spare cover what the rupees are short), with the day the oldest place balance was set. The money held is what the app counts, or what the places hold when that is less and every place of that currency has a balance; dollars missing from their places may be the rupees the bills need, as in section 6. When the places hold more than counted and the share can't all move, **Count Rs X** counts only what the share lacks (money not entered, below), with Undo; the move is then a separate step.
- **Paid in the other currency:** see section 8.
- **Due after the expected salary day:** it belongs to the next cycle. This cycle shows it on the timeline as coming up only (after "Salary expected", outside the total, not set aside). One due **on** the expected salary day still belongs to this cycle. On salary day it moves to the new cycle: step 4 lists it (with what is still to pay) as a new commitment that points back, and the old one is marked carried; one made from a recurring commitment stands in for that one (no second row). A fully paid one stays behind.
- **Late:** an open commitment whose due day has passed stays set aside and shows at the top of Next up as "N days late".
- **Unpaid at cycle end:** salary day asks, for each one (open, due by the old expected salary day, late ones too): Paid it · Carry to the new cycle (its set-aside money goes with it; shown as late) · Drop (its money joins the leftover). Each must be answered. Paid it records a payment of what was still to pay, dated on its due day (kept inside the old cycle), and finishes it. A carried commitment is a new commitment in the new cycle, with what was still to pay and the same due day, that points back to the old one; it can be changed later, and keeps its old due day until moved.
- Card bills, instalment-plan payments and paybacks are made by their card, plan, person or prepayment (section 9), not from the Every cycle list.

## 4. Pots

A **pot** is an essential expense with no single due date, spent bit by bit (groceries, fuel).

- The user makes their own pots. Starter pots: Groceries, Fuel, Transport, Medicine, offered on Plan while there are no pots (one tap opens a new pot with that name); each can be renamed or deleted.
- Each pot has a currency and a usual amount, set aside again each cycle. A pot made mid-cycle has an amount this cycle (the usual amount starts the same); it is set aside at once, and changing it changes today's allowance at once.
- A pot can be archived ("Stop using this pot"): what is left in it goes back to free money at once, its spends stay in it, and it is no longer offered on the spend sheet or set aside on salary day. It can be used again. A pot can be deleted only while it has no spends and no past cycles; otherwise it is stopped.
- **Spend entry defaults to free money**; one tap switches a spend to a pot. That choice is what makes a spend essential.
- **Pot used up:** further spends in it come from free money and lower the allowance; the pot shows "Used up" and how far over. A pot spend today shows against today's allowance only for the part past the empty pot.
- **Pot not used up at cycle end:** the rest joins the leftover.
- Pots have **no daily amount**. Each shows the amount left and its own verdict (section 7).

## 5. Savings, extra income and prepayments

**Savings set-aside.** Taken out on salary day like a commitment, filled in like a recurring one, done when marked as moved. It is a commitment of kind **Savings** (the commitment page has Bill · Savings): set aside like a bill, and instead of Pay it has **Move** (amount, date, "This finishes it"; parts allowed). What is moved joins savings; a bill can be switched to Savings and back.

**Savings totals.** One running total per currency (salary and spending currency), plus a combined total in the spending currency at the counting rate. Savings grow from set-asides, saved leftover, saved extra income and rate gains. Money can be:

- **taken out** into free money (the new allowance is shown before saving), never more than the savings total in that currency; past what is in no goal it asks which goal the rest comes from (SAB-134, below);
- **put in** directly: money from outside the app, so free money stays the same.

Take out and Put in are dated today, in the current cycle, with a toast and **Undo**. Savings shows every movement, newest first: Put in, Taken out, From extra income, Saved leftover, Set aside (with the commitment's name), From free money, No longer in savings.

**Savings that are not in the places** (SAB-136). When the places hold too little for the savings the app shows, Savings and Where my money is say so: "Rs 5,000 of your Rs 100,000 savings is not in your places", with how old the balances are.

- **How much**: what is missing from a currency's places comes off its free money first (those are spends not entered, section 6); only what is past free money is missing from savings, at most the savings total. Money the app knows is overspent is not missing. The other currency's spare money counts at the counting rate, so dollars covering rupee set-asides raise no warning.
- **When**: only while every place in use, in both currencies, has a balance, and the currency has a place. With spare money in the other currency and no counting rate, nothing is said.
- **Lower savings by Rs 5,000**: for money that is gone. It leaves the savings total and does **not** go into free money, so today's number stays the same; no place moves. Past what is in no goal it asks which goal, as Take out does (SAB-134), and that goal is lowered by its part ("no longer in savings" on its page). When no single goal has the rest, it lowers by the most one goal can take and asks again. Dated today, with Undo.
- **Check my places**: opens Where my money is; there, the place whose balance was set longest ago. Nothing changes by itself.

**Use free money** (SAB-128). On any day of the cycle, money left after the set-asides can be sent to something the user picks. Opened from Today (under Free money), Savings, or a savings goal (that goal picked). It can go to:

- **savings**, for no goal, or a **savings goal** that is not stopped, at most what is still to save less what its open shares still set aside. It is saved at once ("From free money"). For the goal's status it counts with this cycle's share: a goal on plan stays on plan, one that is Behind (its share was set below the fair share) is Behind by that much less, and the next shares get smaller;
- a **pot**: this cycle's amount grows by it (a used-up pot has that much left again);
- a **bill or a savings set-aside of no goal** still open. Due by the expected salary day: its amount grows, this cycle only. Coming up: that much more is kept for it, at most what is still to pay. Not a card bill (its money is held already), a plan payment or a payback (fixed debts), nor a goal share (send it to the goal).

A thing takes money of its own currency only. Never more than is free in that currency; dollars reserved for rupee set-asides are not free. The usual amounts ("Every cycle", a pot's usual amount) stay as they are. The new free money and "You can spend today" show before sending. It has a toast with **Undo**, moves no place, and works in the current cycle only.

**Money the places hold past what the app counts** (SAB-129) can be sent too. When every place in use, in both currencies, has a balance and none of them comes to less than the app counts, a currency's places holding more ("Rs 10,000 more than the app counts", section 6) is real money the app was not told about. Use free money shows it on its own line with how old the balances are, and sends up to free money plus that extra, less what the set-asides are short (they get theirs first). A send that needs it counts **only what free money lacks**, in the same save, as extra income dated today with the note **"Money not entered"** and no place (the places hold it already). Undo takes both away. Each currency on its own.

Counted money is never counted twice: while this cycle has a "Money not entered" income, adding extra income or loan money in that currency asks "Is this the Rs X counted already?". **Yes, the same money**: that much of the counted income goes (part of it stays when the new income is smaller), the new one takes its place, and no place changes. **No, new money**: added as usual. Undo puts both back. Tell it asks the same on its income card. Borrowed and paid back to the user only say it is there.

**Extra income** (bonus, refund) is entered in its own currency and split by the user: how much to savings (from zero up to the amount), how much to free money. It is dated today, with a toast and **Undo**. Today's allowance rises with the free part at once. The Add income screen also records loan money received as cash, money borrowed from a person and money paid back to the user (section 9), each split the same way. Extra income and loan money take an optional note: who or what it came from ("Harsha, drinks night", at most 80 characters).

**Income list** (SAB-90). Money › Income lists this cycle's income, newest first (the leftover saved at salary day is not listed; Savings shows it). Each row: the note (or "Borrowed from X", "X paid back", or the kind), then kind, day, the place it landed in and, when part went to savings, the split ("Rs 1,000 to savings · Rs 2,949 to free money"), and the amount. Extra income, loan money and paid back can be deleted in the current cycle, with a toast and **Undo** (it comes back with the same day and place); borrowed opens the person's entry, where it is deleted; salary and started with are not deleted here. Extra income and loan money can also be **edited** in place (SAB-112): Edit opens the Add income form filled in (kind between extra and loan only, note, currency, amount, to savings, received in); it keeps its id and day, free money, savings and the place move by the difference, and Undo puts the old values back. The part sent to savings can't drop by more than is still saved in that currency. Paid back and borrowed are not edited here: they carry person and payback links. A past cycle's page lists its income, read only.

**Prepayment from savings.** Example: a year of gym, 60,000, paid from savings for the discount. The savings total drops by 60,000; each cycle a "gym, 5,000" payback commitment is set aside and goes back into savings, so free money feels the same as paying monthly. Started from Take out of savings ("For a prepayment? Yes, pay back"): what for, the amount (never more than is saved; past what is in no goal, which goal the rest comes from, SAB-134) and the payback each cycle (at most the amount); it shows how many cycles that takes. Optionally the normal monthly price; then "How many months it covers", filled in with the number of paybacks and changeable, and the **prepayment saving** shows: "Saved 12,000 vs paying monthly" (monthly price × months − amount; below zero "Cost … more than paying monthly"). The money does not come to free money (it paid for the prepayment). The first payback is set aside at once, due today; salary day fills the next one in step 4 (due on the new cycle's first day, the usual amount, the last one only what is left). A payback is moved like a savings set-aside, into savings and not into the goal it may have come from; it is never Every cycle and can't be deleted, only changed or marked finished. One skipped (finished short, dropped or carried) is paid back in later cycles, so the whole amount always goes back. Dated today with a toast and **Undo** while nothing is paid back and the cycle hasn't ended. Savings shows each prepayment's payback progress (paid back of the amount, cycles left, bar, and the saving when a monthly price was given) and lists the prepayment (money out) and each payback (money in).

**Prepayment by instalments:** section 9.

**Savings goal** (SAB-67). Something to save up for by a day: a name, a currency (one of the two, fixed once made), a **target** and a **by** date ("Trip to Japan, Rs 600,000 by 1 Jun 2027"), and optionally "Already saved for it" (a part of today's savings in that currency, at most the target and what is **in no goal**; when changed, at most what is in no goal plus what this goal has already, SAB-134; it takes no money). Each cycle the goal makes one **goal share**: a savings set-aside linked to it, moved into savings like any other (Move, parts allowed), so free money, the allowance, the gap, the leftover and Next up treat it as they treat savings set-asides. **Saved toward it** = already saved + what its shares' moves cover − take-outs from it (all cycles). **Shares left** = this cycle + the cycle's expected next salary day and each usual pay day after it, before the by date (an early salary's covered pay day is no further share, SAB-87) (one landing on the by date is too late), at least 1. **Fair share** = (target − saved toward it − still to pay on its shares already in the new cycle) ÷ shares left, rounded up to a whole unit (Rs 1, $1); the last one only what is left. It is counted again each salary day, so a late salary, a short, dropped or carried share and a changed target or date spread over the cycles left by themselves. A goal made mid-cycle sets aside its first share at once, due today, with the fair share shown and changeable before saving (0: it starts on the next salary day); the new allowance is shown. Once the by date has passed and it is not reached, salary day fills all that is left as one share. Once saved toward it reaches the target there are no more shares. **Stop this goal**: no more shares (this cycle's share stays a savings set-aside); it can be started again. **Delete** only while nothing has been moved toward it or taken out of it (this cycle's share goes with it). A share is never Every cycle and stays Savings. Goals belong to no cycle: changing one never takes Undo salary day away, and Undo never changes one. **Take out from a goal** (SAB-69): once a goal in that currency has something saved toward it, Take out of savings asks **From a goal?** (Not from a goal · each such goal); a take-out from a goal is at most what is left in it (below) and lowers what is saved toward it, so the next salary day's fair share grows to make it up (this cycle's status stays as it was: no Behind for it). A reached goal is no longer reached after one. Its Undo puts it back. Already saved can't be changed below what take-outs from it took and goal spends from it spent, less its moves. **Spend from this goal** (SAB-75): money spent on the goal itself ("Flights"), straight out of savings to the thing bought, **not through free money** (like a prepayment): the allowance, free money and pots don't move; only the savings total in the goal's currency and what is left in the goal drop. Amount, a **note** (required) and optionally the place it was paid from; dated today in the current cycle, toast with **Undo** (current cycle only, like a take-out); later in the cycle it is removed on the goal's page, and so is a take-out from the goal (SAB-138). A **goal spend** still counts as saved toward the goal: progress, Reached and the fair share leave it out, so spending on the goal never asks to save it again. **Left** = saved toward it − what its goal spends spent; a goal spend is at most what is left and at most the savings total in that currency (past that: "Only Rs X left in this goal", spend the rest as a normal spend). A goal can be spent from while live, reached or stopped, once something is left in it; spending never un-reaches it. A goal with a goal spend can't be deleted. Investments bought for a goal are logged as a goal spend with a note; what one is worth is not tracked. **Goals never show more than savings hold** (SAB-133): per currency, what is left in all goals together (stopped ones too) is at most the savings total; the rest of the savings is **in no goal**. When the goals show more (saved before SAB-134 and SAB-135), the goal, Savings and Today say by how much, and one tap lowers a goal by that much, at most what is left in it. It is never lowered by itself, and no money moves: savings, free money and the allowance stay. What is saved toward the goal drops, so its next share grows (shown before the tap); a reached goal can stop being reached; this cycle's status stays as it was, as with a take-out. The toast has **Undo**. Moves waiting to be sent from this phone never make a goal look wrong. **Taking savings asks which goal** (SAB-134): a take-out, a prepayment and Pay extra on a plan from savings take what is in no goal first, with nothing to ask. Past it, the rest is a goal's money: pick one goal with at least that much left in it (only one: picked already). It goes down by the rest, in the same save, so its next share grows; one **Undo** gives both back. When no single goal has the rest, it can't be saved: take it out in two goes, with the most one go can take shown. **An undo, an edit or a delete that takes money out of savings asks too** (SAB-135), when the goals would then hold more than savings: Undo of a Put in, of extra income or free money sent to savings, of borrowed money or money paid back that went there; a smaller "To savings" of an income or of money paid back, or its delete; a savings set-aside (of no goal) whose move is undone, made smaller or in another currency, that is deleted, or that becomes a bill; a dollar change with a rate gain that is removed or undone; Undo salary day, for what that day put in savings (SAB-138). "Undo this Put in?" says how much of it is counted in goals, and what the goal goes to. **Yes**: the change is saved and the goal goes down by just that, in the same save, so its next share grows. **Keep it**: nothing changes, and a form stays open as it was. One goal has all of it: it is named. Several do: pick which one goes down. None has all of it alone: several go down, the fullest first. No goal counts on it: one tap, no question. A goal's own money (its share's move, or free money sent to it) goes from that goal with no question. **Spent since** (SAB-138): when that money was spent from the goal or taken out of it already, the move can't be undone, made smaller or deleted, and nothing changes: "Rs 15,000 of this was already spent from Laptop. Undo that spend first." Spends and take-outs of this cycle are undone on the goal's page. Goals that showed too much before are not asked about: only what this change adds. Savings below zero hold nothing: money moved into a goal fills that hole first, so the goal shows too much by the hole, and the warning says so. The Undo of a change that lowered a goal puts the goal back too.

## 6. Cycle end and salary day

**Leftover** = unspent free money + unused pot money + money of dropped commitments. Money held for a card balance is not leftover; it carries over until paid. Step 3 says how much is held for cards, to leave out of "actually have in hand".

**Overspend** = spending beyond free money at cycle end, in the spending currency.

On salary day the app shows the leftover per currency. The user can correct the amount (for spends never entered), then splits it: savings or the new cycle. Unpaid commitments (step 2) are answered before the leftover (step 3), so dropped ones' money is in the leftover shown, corrected and split. Everything the old cycle brings in (to the new cycle, to savings, and carried commitments' money) is stored as one income of kind leftover in the new cycle, one per currency. Unconverted dollars go to dollar savings or carry over as unconverted dollars; rupees go to rupee savings or the new free money. Each currency's leftover has its own "actually have in hand" and savings split. Rupees short (below zero) are first covered from the leftover dollars at the reserve rate, as far as they go; only what is still short is an overspend. Dollars below zero (dollar set-asides past the dollars) carry over whole. If there is an overspend instead (leftover below zero), the user chooses: take it from the new cycle's free money, or ignore it; there is nothing to correct or save.

### Salary-day steps

Started from **Salary arrived** (Today header or Plan tab). Seven steps, one per screen, always in this order:

1. **Salary**: amount (salary currency) and date received (from the ending cycle's first day up to today). The new cycle starts on that day.
2. **Last cycle's unpaid commitments**: Paid it · Carry to new cycle · Drop.
3. **Last cycle's leftover**: free money left + unused pot money + dropped commitments; "actually have in hand" correction (started from the places, see Where my money is; with "1 spend has no amount: correct in hand for it." while the ending cycle has spends to finish with no amount, which count as zero, SAB-83); split into savings, things the user picks and the new cycle, or the overspend choice. **Send some to a goal, bill or pot** (SAB-128): each part goes, in its own currency, to a savings goal, a pot, or a bill or savings set-aside step 4 will fill that is due by the next salary day; savings and the parts together are at most what is in hand. A goal's part is saved, and its fair share in step 4 is worked out after it. A bill's or pot's part is on top of its amount, this cycle only: steps 4 and 5 show "+ Rs 5,000 from the leftover, this cycle only." and the usual amount keeps what was typed. A bill removed in step 4, or moved past the next salary day, takes no part: its money stays free. Undo salary day takes all of it back.
4. **This cycle's commitments**, filled from the recurring ones and from cards, plans, people, prepayments and savings goals (each live goal's fair share, due on the cycle's first day, section 5); each editable; + Add.
5. **Pots** and their amounts; + New pot.
6. **Expected next salary day** (suggested from the usual pay day) and the **counting rate** (last conversion's by default).
7. **Summary**: free money, daily allowance, verdict, and the gap warning if set-asides exceed the salary; **Start new cycle**.

After starting, an **Undo salary day** button shows on Plan (and in the toast right after starting) for as long as undo is allowed (section 2).

### Next cycle preview

Before salary day, Plan shows what the next cycle will need, worked out as if the salary came on the expected day and this cycle's open commitments were paid as planned: the rows step 4 would fill (coming-up commitments with what is still to pay, active Every cycle ones, prepayment paybacks, plan payments, savings goals' fair shares) and the pots in use at their usual amounts. Grouped as **Bills**, **Pots**, **Savings** (savings set-asides, goal shares and paybacks), **People** and **Plans**, each with its items; card bills are left out (their money is already held, as in the gap). Against **this cycle's salary** it shows the free money left (salary less the total) and a chip: **Within budget**, or **Over by** the amount. With two currencies everything is counted in the spending currency, the salary currency's at the counting rate. Before the first salary there is no salary to compare: only the total shows. What is left of this cycle is not counted (it is not known until salary day). It is a preview only: salary day's steps decide the real amounts.

### Where my money is

Free money says how much can be spent, not where it is. A **place** is somewhere money sits: a bank account or cash in hand ("Pan Asia Bank", "People's Bank", "In hand", "Dollar account"). The user makes their own places; with none, nothing about places shows anywhere.

- A place has a **name**, a **currency** (one of the user's two, fixed once made), a kind and a spot in the list. The kind is **For spending** (day-to-day money) or **Kept aside** (money left alone). At most 20 places.
- **Balance**: what the user last typed with **Set balance** (a bank app's or wallet's number), moved by every entry saved since it was typed that names the place. It is shown with the day it was set; the place's page also shows what it held when set and what went out or came in since. Each Set balance is kept, so its Undo puts the balance before it back (with the entries since that one). A place with no balance yet counts as nothing, whatever is entered. Set balance stays the fix when real life differs: a balance typed later already has every older entry in it.
- **Entries that move a balance**: every entry that takes money out of the user's hands or brings it in can name its place, in the entry's currency; the place then holds that much less or more. Changing the amount or the place, deleting the entry, or Undo moves the balance with it. "No place" moves none.
  - **Money out**: a **spend**, a **commitment payment** (in the currency paid in), **money lent** to a person, a **plan extra payment** (Pay extra, Pay it all off; from free money or savings alike), a **prepayment** from savings.
  - **Money in**: **income** (extra income, loan money, money borrowed, money paid back to me; the whole amount, the part sent to savings too), the **salary** on salary day, savings **Put in**.
  - **Change dollars** names two: the place the dollars came out of and the place the rupees went into.
  - **Stays where it is** (no place): money moved within the app. A savings **Take out** into free money, a savings set-aside or payback moved to savings, last cycle's leftover, a rate gain, free money sent to savings (SAB-128). A **card spend** names no place: nothing leaves a place until the card bill is paid, and the card bill's payment names it. A stopped place takes no new entries; an entry keeps the stopped place it has.
- **The place a sheet starts on**: the place used last for that currency, so naming it costs no extra tap: money out and money in each remember their own (cash is spent from one place and lands in another). With nothing remembered, the first For spending place. Kept on the phone only.
- **Move money**: an amount from one place to another of the same currency, like cash from an ATM ("Pan Asia → In hand"). Both places are in use; free money and everything else stay the same; it has Undo. Offered once two places in use hold one currency.
- **Below zero**: entries can take more than the typed balance held. The balance then shows below zero, nothing can be spent from that place, and the totals count it as it is. Set balance itself takes zero or more.
- **Dollars in rupees**: a salary-currency place also shows its balance in the spending currency at the counting rate, rounded down ("$420 · Rs 126,000"); without a counting rate only its own amount shows.
- **Totals**: one per currency, and with two currencies all of it in the spending currency (the other currency's total at the counting rate, rounded down).
- **Can spend**, per place: the part of its balance that is free money. Each currency's free money is shared out to that currency's places: For spending places first, in list order, each up to its balance, then Kept aside places the same way. With two currencies each currency's own free money is shared (section 8): the dollars reserved for rupee set-asides are not free, and no rupees are free while rupee set-asides are past the rupees held. At zero free money or below, nothing can be spent anywhere. A dollar place shows Can spend in dollars and in rupees. When the balances match what the app counts, the parts add up to free money.
- **Difference**: per currency, the places' total against **what the app counts** as held in that currency: free money + money still set aside for commitments + what is left in the pots in use + savings + money held for card balances. "Matches what the app counts", "Rs 3,200 less than the app counts: spends not entered?" or "Rs 500 more than the app counts: income not entered?". It is shown once every place of that currency in use has a balance; it changes nothing. When it is more, and the extra can be sent, "Send it to a goal, bill, pot or savings" opens Use free money in that currency (SAB-129, section 5). With rupees short, the dollars reserved for them (section 8) may still be dollars or already changed into rupees and not entered: dollars missing from the dollar places, up to the reserved dollars, count as changed into rupees at the reserve rate (what the app counts moves from dollars to rupees) before comparing, so a real match says "Matches what the app counts" in both. Salary day's "actually have in hand" (step 3) stays where the app's numbers are corrected, and starts from it.
- **Set aside vs your places** (SAB-113): per currency, what the places in use hold next to everything set aside in that currency (still to pay on this cycle's open commitments, left in the pots in use, held for card balances, savings; bills and pots always shown, cards and savings once there is some), each as its own amount, then **All set aside** (their sum), and **Money left**: the places less all of it, or **Short** by how much. One line says which: "Your places cover everything set aside and your savings", "Covers what is set aside, but is Rs X short once savings count" (it can hold an overspend too, so only SAB-136's card says how much is missing from savings), or "Rs X short of what is set aside, before savings". Shown once every place of that currency in use has a balance; it changes nothing. Each currency apart: with rupees short (section 8) the rupees show short and the dollars reserved for them still show in the dollars.
- **Savings that are not in the places** (SAB-136, section 5): said here too, with Lower savings, once the places hold less than what is set aside by more than spends not entered explain.
- **Salary day** (below): the salary names the place it landed in (step 1); each Paid it names the place it was paid from (step 2; none for a savings set-aside, which is moved to savings); "actually have in hand" (step 3) starts on the leftover moved by the difference, per currency, never below zero ("From your places: they hold Rs 1,000 less than the app counts. Clear it to keep the leftover."). It starts on nothing when the places match the app, when a place has no balance yet, on an overspend, or when rupees short are covered from the dollars. The salary amount changed later moves its place with it.
- **Stop using this place** leaves it out of the totals, Can spend and the difference; its balance stays and it can be used again. **Delete** removes a place; one with a balance asks once more first, and its balances and its Move money entries go with it. Entries that named it stay, unchanged, with no place.
- Places belong to no cycle: ended cycles leave them alone, and a balance counts the entries of every cycle saved since it was typed. **Undo salary day** removes the salary and the Paid it payments, so their places hold what they held before. Move money, Set balance, and adding, changing or deleting a place never take Undo salary day away.
- **Offline** (section 11): a spend or payment made offline comes out of its place at once on that phone, and once only when it is sent.
- **Alert below** (SAB-102): a place can have a level, set on its page ("Alert below Rs 1,000") and cleared with **No alert**; none at first. Above zero, whole amounts in the place's currency. While a place in use has a balance below its level, the **Low balance** reminder (section 12) says so. A stopped place, or one with no balance yet, gives none.

## 7. Daily allowance, spending speed and verdict

### Daily allowance

- **Days left** counts today and runs to the day before the expected salary day. A late salary re-counts them.
- **Today's allowance** = free money at the start of the day ÷ days left, **rounded down** to a whole unit of the spending currency.
- **Fixed for the day.** Spends during the day do not change it; they show against it ("Spent Rs 1,850 · Rs 3,500 left today", or "Over by Rs 1,000"). The following days are recalculated from what is left, so an overspend lowers them.
- **Changes that are not spends** recalculate today's allowance at once: extra income, a commitment added, edited or paid more or less than planned, money taken out of savings, a new counting rate, a rate gain or loss.
- **Income and money taken out of savings count from the day they came**: the days before it are not recalculated with it, so it is never "not spent" money of an earlier day (section 7, Underspend).
- **Free money at zero or below:** today shows 0 and "Over by X" takes the place of the verdict.

### Underspend

The first time the app is opened on a new day, if yesterday's allowance was not all spent, a card asks: **Spread over the days left** · **Add to today**. Days the app was not opened are added together into one question. It does not ask on the last day of the cycle. The answer is stored (the numbers depend on it).

- **Unspent** = a day's allowance less its spends out of free money, never below zero (an overspent day already lowered the days after it). It is added up over every day since the last answer (or the cycle's first day), so a question left unanswered rolls into the next one. Not asked on a cycle's first day, nor while a day it covers has a spend to finish with no amount (counted as zero it would look unspent, SAB-83); those days roll into the next question.
- **Spread over the days left** keeps today's allowance as it is: the unspent money is already in free money, spread by the usual sum.
- **Add to today**: today's allowance = the unspent money + (free money at the start of today − the unspent money) ÷ days left, rounded down. Fixed for the day like any allowance.
- The answer is given once, for today only, and has no Undo. It changes neither free money nor tomorrow's amount.
- The verdict's 90% compares the speed with the **spread** allowance, so adding to today never makes the verdict look better.

### Spending speed

- Average per day since salary day: spends that came out of free money (cash, card, and pot spends past an empty pot) ÷ finished days. Today's spends count from the next morning.
- Left out: **one-off** spends, commitment payments (including card bills and plan payments), and spends covered by a pot.
- **One-off** is a toggle on a spend: it still uses free money but is left out of the speed. It can be set or undone at any time. A one-off spend in a pot is taken off that pot's part past its amount first.
- **First 3 days of a cycle:** last cycle's speed is used (one-offs left out), worked out over that whole cycle, from its first day to the day before the next one started. On the very first cycle: "Too early to tell", and Today shows no speed.

### Run-out verdict

- **On track**: speed is at most 90% of today's allowance.
- **Tight**: speed is above 90% of today's allowance and free money still lasts to the expected salary day.
- **Runs out on <date>**: free money does not last; date = today + free money left ÷ speed, in whole days.
- The verdict uses the free money at the start of the day, like the allowance, so it is fixed for the day; today's spends move it from the next morning, with the speed.

### Pots

Each pot gets the same verdict from its own speed (spends in that pot ÷ finished days, one-offs left out), against what was left in it at the start of the day ÷ days left (not rounded). In the first 3 days, last cycle's speed of that pot. A used-up pot shows "Used up".

## 8. Two currencies

- Each user sets a **salary currency** and a **spending currency** once (for example USD and LKR). They can be the same. At most two currencies per user. If they are the same, everything about conversions below is hidden.
- The salary is entered in the salary currency and starts the cycle.
- **Conversion** ("Change dollars"): recorded as dollars given, rupees received, and date (in the current cycle, up to today). The rate is the one actually got (rupees ÷ dollars, rounded down to 6 decimals). The app keeps no live rates and fetches none. A conversion counts at once, like a new counting rate, whatever its date; Undo on its toast removes it. A conversion of the current cycle can also be removed later from This cycle's conversions (tap it, Remove), with a toast and **Undo** (it comes back with the same day and places); the counting rate falls back to the one before (SAB-94).
- **Counting rate:** dollars not yet converted count toward free money at this rate. It is the last conversion's rate, and the user can type another (for example their bank's rate today) at any time (Settings, Change dollars); whichever came last counts. Written as rupees for one dollar. First use asks for one when the currencies differ; without a rate, free dollars count as nothing.
- **Money is held per currency.** Each currency's free money is worked out on its own (its income, set-asides, pots, spends and take-outs); free money is the rupees plus the free dollars at the counting rate.
- **Free money and the daily allowance** are shown in the spending currency only, including the free dollars not yet converted at the counting rate.
- **Commitments, pots and savings set-asides** each have their own currency, chosen when made (either of the two) and fixed after; a filled-in one keeps its template's, prepayment's or pot's. Dollar ones are set aside from the dollars and never touch rupee free money.
- **Spends** are in the spending currency; a spend in a dollar pot is in dollars (from the pot, then from the free dollars past it). Take out, Put in, extra income and prepayments are in either currency, each against that currency's savings total. Rupee ones are reserved from the dollars at the counting rate on salary day (the cycle keeps that rate as its **reserve rate**; the first cycle keeps the first counting rate). Whenever the rupees held fall below zero (rupee set-asides, pots or spends past the rupees), that much is reserved from the free dollars at the reserve rate, rounded up to the cent; only the dollars past it count at the counting rate. Without dollars enough, the rest is spent past free money.
- **Bills first.** The rupees from a conversion first cover the rupee set-asides not yet covered (the rupees below zero); the rest is free money.
- **Rate gain or loss** is worked out on the part that covered rupee set-asides only, against the reserve rate: the dollars of the conversion that were reserved for them, at the rate got less at the reserve rate. A gain goes to rupee savings, a loss comes out of free money (the bill still short stays reserved from the dollars). Both are shown as a short line on the Change dollars screen and recalculate today's allowance.
- **Paid in the other currency** (a $20 bill charged Rs 6,100): the user enters what was actually paid, in either currency. The payment counts toward the commitment at the counting rate when it is saved, rounded down (Rs 6,100 at Rs 300 covers $20.33), and keeps that; changing its amount or currency counts it again at that day's counting rate. What it covers is no longer reserved: that money goes back (to unconverted dollars, or to rupee free money), and the payment comes out of free money in its own currency. "This finishes it" is on when what it covers reaches what is still to pay. Savings set-asides and paybacks to savings are moved in their own currency only.
- **Leftover, extra income and overspend:** as in sections 5 and 6, each part in its own currency.

### Rounding

Amounts are whole minor units. Rounding happens only where a rate is applied (counting dollars at the counting or reserve rate): **round down** to the minor unit, so free money is never overstated. The daily allowance is then rounded down to a whole unit (section 7).

## 9. Cards, instalment plans and people

### Card spends and card balance

- A **card spend** is a spend with the Card toggle on. It lowers free money (or a pot) the day it is made, like cash; its money is then held for the card bill. Card spends beyond free money count as overspend. The Card toggle offers the cards in use in the spend's currency (a dollar card only for a spend in a dollar pot).
- Each card has a name, a currency (fixed once made) and a running **card balance**: card spends add to it, payments on its card bills take it down, across cycles. Below zero (a refund after its bill was paid) the card shows "In credit Rs 500": it holds nothing, the money is back in free money, and later card spends use the credit up first. No statement dates, card limit or minimum-payment tracking. A card can be renamed; **Stop using this card** takes it off the spend sheet (its balance stays); it can be deleted only while it has no spends and no bills.
- **Card bill**: a commitment with the due date the user enters, amount filled from the card balance (changeable), made from the card's page. Paid in full or in part, in the card's currency only; the rest stays owed and its money stays held. Paying it does not lower free money again. Its money is held, not set aside: it is left out of Next up's total and the salary-day gap, and dropping or carrying it on salary day gives nothing to the leftover. It can be Every cycle: salary day fills the next one from the card balance (after step 2's Paid it), less what that card's carried or coming-up bills still owe, and leaves it out when nothing is owed; it is due on the bill's day of the month like any Every cycle one (section 3). Its Every cycle switch says so, not "with this amount" (SAB-107). An open bill keeps its amount while more card spends come in; what the card owes beyond all its open bills shows as "Rs X not in a bill yet" next to the bill in Next up and Plan, and the bill's page offers **Add it to this bill**, which raises the amount by that much before Save (SAB-108).
- Interest and late fees are entered as a spend from free money.

### Instalment plans

Bank loans and card instalment plans are one kind.

- Entered once: name, currency, total price, number of payments, payment amount, first payment date; optionally the card it is on and the normal monthly price. All payments together are at least the price. The first payment is in the current cycle or later (a loan already running is entered with what is left of it). The card is shown only: the payment is set aside like a bill, not added to the card balance.
- Each cycle gets a commitment for the next payment, so free money only feels the payment: due on the first payment's day of the month, the usual payment, the last one only what is left. The first one is set aside when the plan is made if it falls by the expected salary day; salary day fills the next ones in step 4. Like a payback, a plan payment is never Every cycle and can't be deleted, only changed or marked finished; one skipped (finished short, dropped or carried) leaves more to pay, so later payments make it up. A plan is deleted only while nothing is paid on it.
- **Progress page**: payments made of total (with a bar), amount paid and still to pay, interest so far and total, last payment date. Payments made = plan payments finished with money paid; payments left = still to pay ÷ the payment, rounded up. Last payment date = the next payment plus a month for each one left after it.
- **Interest** = all payments − price. No interest rate is entered. Interest so far is its share of what is paid (rounded down).
- **Pay extra / pay it all off**: the money comes from free money or savings (user picks; savings never past what is saved in that currency, and past what is in no goal the rest comes from a goal the user picks, SAB-134); the payments left drop, the payment stays the same. Pay extra is at most what is left past this cycle's open payment. Pay it all off is filled with everything still to pay and can be changed (the bank may take some interest off); it ends the plan and finishes this cycle's open payment, and interest becomes what was paid − price. From free money it comes out of free money at once; from savings it is listed in Savings. Dated today with a toast and **Undo** while the cycle hasn't ended.
- A loan that pays for something directly needs nothing else entered. Loan money received as cash is added on Add income.
- **Prepayment saving:** if the normal monthly price is typed, the plan shows what paying up front saved, after interest (for example "saved 8,400 vs paying monthly, after 1,200 interest"): the monthly price × the number of payments − all payments.

### People (lent and borrowed)

- A list of who owes what, each in its own currency (either of the user's): open entries first, then Settled ones.
- **Lend**: lowers free money now (not a spend: it counts at once), in the cycle it is made. **Got it back**: at most what is still owed, dated today; the money is split between savings and free money, like extra income. It can come back in parts, in any later cycle.
- **Borrow**: added like extra income (on Add income, kind Borrowed, or People › I borrowed). Paying back is a commitment with a date the user sets: given when borrowing (the whole amount) or added later on the entry's page (filled with what is owed past the open paybacks, never more). A payback is never Every cycle; it can be changed or deleted like a bill; one due after the expected salary day moves on with salary day like any coming-up one. Paid back = what payments on its paybacks cover.
- An entry with nothing owed closes by itself. **Settled** closes an entry at any time, whatever is still owed (forgiven, or paid outside the app), and finishes this cycle's open paybacks; its toast has **Undo**.
- An entry is deleted (or its toast's Undo) only in the cycle it was made and while nothing is back; deleting a borrowed one deletes its income and paybacks.
- **Edit** (SAB-122): an entry made in this cycle, not part of a split, is fixed in place on its page: name, amount, day (this cycle, not after today), place and, lent, back-by; direction and currency stay. Free money and the place move by the difference only (a borrowed one's income follows; its part sent to savings stays, and the amount can't go below it). The amount can't go below what is back (borrowed: plus what open paybacks still set aside); paybacks named after the old name take the new one. Its toast has **Undo** (the old values back). A Got it back of this cycle is tapped on the entry's page to edit it in place (amount, part to savings, place; its day and any part kept for a payback stay; never more than is owed without it) or delete it, each with Undo; a payback is changed on its own page.
- **Back by** (SAB-91): money lent can have a date it should be back by (optional, on I lent money and on Split a bill). It shows on the entry; from that day, while something is still owed and the entry is not settled, a reminder says so (12).
- **Split a bill** (SAB-91): one page, opened from Split with others on the spend sheet or Split a bill on People, makes every entry of a shared bill in one save. It asks what, the total, the day (within the current cycle), who paid, the shares and a back-by date (a week after the bill at first; per person when paid by me).
  - **Shares**: equal at first (what does not divide goes to my share); turned to typed, each share is typed and they must add up to the total, with a "left to place" line until they do. + add person adds one more.
  - **Paid by me** (from a place): the total leaves that place. My share is a spend (one-off at first; none when my share is nothing) and each other person's share is money lent, with its back-by date (clearable). Free money drops by the whole bill now and comes back as people pay.
  - **Someone else paid** (their name): only my share counts. It is a spend from no place, and money borrowed from the payer that came in as that spend (no place, nothing to savings), with a payback of my share on the back-by date (needed here: the payback is what takes my share out of free money). Free money drops by my share only, once, when the payback is set aside (after the expected salary day: coming up only, like any payback).
  - **Several paid** (SAB-100; each payer's name and what they paid, two to ten payers, adding up to the total; one "I pay them back by" date, a week after the bill at first): I collect. My share is a spend from no place; each payer is money borrowed (no place, nothing to savings) with a payback of what they paid on that date; each other person's share is money lent to me, with its back-by date. Free money drops by my share only; the rest is owed to the payers and owed to me.
  - Its toast's **Undo** deletes the split's entries as one, in the current cycle while nothing of it is back or paid and no money is kept for its paybacks; after that they are ordinary entries, changed or deleted one by one. Online only (not kept while offline).
  - **Part of** (SAB-100): its spend, its person entries and their paybacks say "Part of <what>". People lists **Split bills** with someone still owing or owed; one opens its page: the total, the day and my share, who paid (or "You paid"), who owes me and what I owe, each linking to the person's entry. Entries typed in by hand before this stay unlinked.
- **Kept for a payback** (SAB-100): Got it back offers "Keep for <payback>" when a payback in its currency is due after the expected salary day (one due by it is set aside whole already) and has room. On at first for a payback of the same split bill, off otherwise; with several, the split's own come first, then by due day. Each payback is shown with its due day (two paybacks to one person share a name), and switched off it says "Due <day>, after salary day. Off: this money is free to spend now." (SAB-104). The kept part (at most what is left after savings, and the payback's room: still to pay less what is kept already) stays set aside like a coming-up payback that is due now, so free money does not rise by it. At salary day it moves on with the payback (at most its new amount) and is brought into the new cycle with the leftover. Undo of that Got it back takes the kept part off the payback again.

## 10. Screens

Phone first. Visual style is build work; the layouts below are fixed. Throwaway drafts of every screen were made during planning.

### Getting around

**Bottom tabs**, always visible on tab screens: **Today · Plan · Money · Past · Settings**. A page opened from a tab covers the tab bar and has a ← back button. The **+** spend button is on Today only. Rows on Today are not links, except today's spends, which open the spend sheet to change or delete them.

### Today

Top to bottom:

- **Header**: app name, cycle dates ("Cycle 31 Oct → salary Mon 30 Nov"), **Salary arrived** button.
- **Offline line** when offline or with unsent items (section 11).
- **Reminders list and turn-on banner** when phone alerts are off (section 12).
- **Salary late card** from the expected salary day with no salary entered (section 2): a new expected day and Set; It arrived opens salary day.
- **Bank messages to add** (SAB-119) when a bank SMS forwarded from the phone isn't in Setaside yet ("2 bank messages to add"): each with the shop, day and time, amount, and **Add** (saves it as read), **Change** (opens the spend sheet filled in) and **Skip** (marks it Not needed in the Day check). Hidden when none. See "Bank messages" in section 12.
- **Underspend card** when there is a question to answer (section 7): "Rs 6,000 not spent yesterday" (or "in the last N days") and the two answers, each with what it makes today's allowance ("Rs 10,666 a day", "Rs 16,000 today").
- **Spends to finish card** when the current cycle has any ("2 spends to finish"): each row with its date, amount ("No amount" for one saved without, SAB-83) and note ("no note"), opening the spend sheet; hidden when none.
- **Main card**: "You can spend today" and the daily allowance, large; the verdict chip; "May be lower: 1 spend has no amount" while the current cycle has spends to finish with no amount (SAB-83); a bar of today's spends against the allowance; today's spends, each opening the spend sheet; free money, with a line of what can be spent from each place once there is one ("In hand Rs 12,000 · Pan Asia Rs 48,000", opens Where my money is), a line for each goal share that can only partly move now ("You can put $200 toward Trip now", SAB-129), a line when goals show more than savings hold ("Laptop shows Rs 20,000 that is not in savings", opens the goal, or Savings when it is several; SAB-133), and days to salary; a small line with spending speed per day and tomorrow's amount ("Speed Rs 2,300 a day · Tomorrow Rs 4,800"; "(last cycle)" after the speed in a cycle's first 3 days).
- **Set aside vs your places** glance (SAB-114) once there is a place in use: per currency, "Your places cover it" and "Rs X left", or "Your places fall short" and "Rs X short" (the **Money left** / **Short** of section 6), over one bar of the places split into bills, pots, cards, savings and what is left, each with its amount under it; when short, the part past where the places end is struck through in red. With a place still missing its balance, one line asking to set it. Tapping it opens Where my money is.
- **Next up · already set aside**: open commitments from today to the expected salary day, each with date, weekday, "in N days", a note (card balance, "7 of 12", a goal share's "Rs 120,000 of Rs 600,000"), and amount; total at the top; ends with "Salary expected" on its day. Tapping a commitment opens its page, where Pay is (SAB-96). This is the timeline; there is no chart.
- **Pots**: amount left, a bar, each pot's verdict.
- Floating **+** button.

### Spend sheet (the + button)

A bottom sheet: date chip (Today, changeable within the current cycle); a **time chip** (SAB-109: the time of day in the home time zone, following the clock while the sheet is open and saved as the time Save is pressed unless changed; changeable, and may be emptied; a spend saved before this kept no time and shows none; it only tells spends apart, to match a card alert or a statement line: no money rule uses it); a place chip once there are places in the spend's currency (it starts on the place used last, or the first For spending place; "No place" is a choice; hidden on a card spend); amount on a number pad; live line "Rs X left today after this" (or "Over today by X", or "from <pot> pot"); optional note; one choice of Free money or a pot; Card toggle (with card choice when there are several); One-off toggle; **Split with others** (a new spend while online: opens Split a bill, 9); **Finish later** switch beside Save (off at first); Save. Saved with Finish later on, it is a **spend to finish**: the amount, date and currency as typed (a guess is fine), the rest as left. It counts in every money rule at once, like any spend. **No amount** (SAB-83): with Finish later on, Save works with the amount left empty; that spend counts as zero in every money rule until finished, the live line is hidden while the amount is empty, and Today says free money may be lower. With Finish later off the amount must be above zero, so finishing it needs the real amount. Its cycle ending, it stays at zero as history (salary day step 3 says to correct what is in hand for it). After saving, a toast with **Undo**. Opened from a spend, the same sheet changes it and has **Delete**; changes and deletes also get the toast with **Undo**. Opened from a spend to finish, Finish later starts off, so Save finishes it; turned back on, it stays to finish.

### Tell it (SAB-120/121)

**Tell it** on the spend sheet opens a box to say what happened in plain words, one thing a line ("lunch 900 cash", "paid rent 45,000 from Main bank", "Kasun paid me back 2,000"). It reads spends, bill payments, extra income, money lent, money borrowed and money got back, with the user's own pot, place, card, person and bill names, an amount (commas, decimals, `5k`, `2 lakh`, `$`, `Rs`, `රු`, a currency code) and a day ("yesterday", "on Monday", "3 days ago"). Each line becomes a **card** to confirm: what it is, the amount, the day and the rest; **Save** saves that one through the same route as its own form, **Change** opens that form filled in (the spend sheet, or the page for a bill, income, lent, borrowed or got back), and **Save both** / **Save all N** saves every card. A spend with no amount saves as a spend to finish. A day outside the current cycle, a guessed kind or a guessed place is marked with `?` on the card. Money lent, borrowed or got back is saved as today (those entries keep no other day).

- **Rules only, on the phone**, offline too and at no cost (`src/money/plain-words.ts`, ADR 0007). A line they can't read (more than one amount, or nothing they know) says "I couldn't read that" with the spend form one tap away, the amount filled in when there was one; nothing is guessed.
- **A pasted bank message** (SAB-123): text with an account or card and a bank's word (debited, ATM, withdrawal, purchase) is read as a bank message, not as plain words. A spend becomes a spend card (shop as the note, the message's day and time). An ATM or cash withdrawal becomes a **Move money** card from the bank place it names into the one place of that currency called cash, purse or wallet; rupee ATMs pay out in hundreds, so rupees over the last hundred are a separate one-off "ATM fee" spend from the bank, marked `?`. A missing bank or cash place leaves the card unsaveable, with a link to Where my money is.
- **Pots, moves and savings** (SAB-127). A pot named with a set-aside word ("set aside 8,000 for fuel", "fuel 8,000 this month", "change fuel pot to 8,000") sets that pot's amount **this cycle**; "add 2,000 to fuel", "top up", "more" add to it. The usual amount stays. A name that is no pot yet, with "set aside", "budget", "pot" and the like, is a **new pot** with that amount as this cycle's and its usual amount; with no name it is not read. A spend verb ("spent", "bought", "paid") keeps it a spend. "Moved 5,000 from Main bank to Wallet" is **Move money** between two of the user's places of one currency. "Put 5,000 in savings" / "took 3,000 out of savings" is **Put in** / **Take out**, from or into a place when one is named.
- **Not from a sentence**: salary, changing dollars and changing or deleting an entry. Tell it says so and links the page that does it.
- **What it could not do is sent to be fixed** (SAB-127): a line it can't read, a thing it can't do from a sentence, and a card whose **Change** is tapped are sent as feedback by themselves (the sentence with every digit sent as 9, "from: tell-it"), once per sentence, and the box says "Sent to be fixed: see Your feedback". The feedback job files and builds the missing reading like any feedback.

### Plan

This cycle's commitments (+ Add) and pots (+ New pot), each opening its edit page; **This cycle**: the salary (Change), the expected salary day (Change) and **Undo salary day** while it is allowed (section 2); an **Every cycle** link; **Salary arrived**; the **Next cycle** card (section 6, Next cycle preview).

- **Commitment** (new or edit): name, currency and amount, due date, "Every cycle" switch; card bills and plan payments show what they are linked to. Payments list, still to pay, **Pay** (amount, currency, date, **Paid from** with the place used last once there are places in that currency; a note when paid more, less or in the other currency), **Mark finished**, Delete.
- **Pot** (new or edit): name, currency and amount this cycle, usual amount, the new allowance shown; amount left with its bar and the spends from the pot; Stop using this pot (or Use this pot again); Delete while it has no spends. Pots not in use are listed under Plan's pots.
- **Every cycle**: usual commitments with amount and day (a card bill shows "From the card balance" instead of an amount; a day past the 28th says it falls on a shorter month's last day), each with an on/off (paused) switch; usual pots.

### Money

Rows for Spends, Savings, Where my money is, Change dollars, Income ("4 this cycle"), Add income, each card, each instalment plan, People.

- **Spends**: this cycle's spends by day, newest first, with each day's total; each opens the spend sheet to change or delete it; newest first within a day by time, the time small under the amount (SAB-109; none on a spend without one). A spend to finish has a small "To finish" mark, here and in today's spends on Today; one with no amount shows "No amount" in place of the amount (SAB-83).

- **Savings**: dollar and rupee totals, combined in the header; Take out, Put in; **Goals** (+ New goal), each with "Rs 120,000 of Rs 600,000", a bar, the by date and one status line ("Rs 40,000 a cycle · 5 cycles left", "Behind: Rs 10,000 less than the fair share this cycle" when this cycle's share was lowered or removed, "Starts next salary day · Rs X a cycle", "By date passed · Rs X left", "Reached", "Stopped"); when the goals show more than savings hold, by how much, and for each goal its next share before and after and **Set Laptop to Rs 50,000** (SAB-133); savings that are not in the places: how much, the balances' age, Which goal? when it is a goal's, **Lower savings by Rs X** and **Check my places** (SAB-136); prepayments with payback progress; movements list.
- **Savings goal** (new or open): what for, currency (new only), target, by date, already saved for it (past the most: "Only Rs 30,000 of your savings is in no goal. (Laptop holds Rs 70,000)", SAB-134); new: this cycle's share (the fair share, changeable) and the new allowance; open: saved of the target with a bar, the status line, what can go toward this cycle's share now (SAB-129), the same warning and button as on Savings when it shows too much (SAB-133), what was taken out of it, **Spend from this goal** (while something is left), **Saved** (already saved + its shares' moves) · **Taken out** (only when there is one; with its part of a take-out, prepayment or Pay extra, SAB-134) · **No longer in savings** (only when it was lowered) · **Spent** · **Left**, then its spends, take-outs and the times it was lowered, newest first (date, note, "Taken out", "Prepayment · Gym", "Paid off a plan · Phone" or "Rs 20,000 no longer in savings", amount; this cycle's spend or take-out opens on a tap, with **Remove**, toast with Undo, SAB-138), its shares by cycle, change, Stop this goal (or Start this goal again), Delete while nothing was moved toward it, taken out of it or spent from it.
- **Spend from this goal**: what is left in the goal, amount, what for (the note), Paid from (place); "Only Rs X left in this goal" past that. The movements list says "Spent from Trip to Japan · Flights"; the goal's row on Savings adds "Rs X left" once anything is spent.
- **Use free money** (SAB-128): one line on what free money is, the currency, what is free now, what the places hold past the count with the balances' age and "You can send up to" (SAB-129), the list of things it can go to with what each does, the amount ("All it can take" fills the most), free money and "You can spend today" after it, Send. It says when the send also counts money not entered. With nothing to send it says so.
- **Take out of savings**: amount; For a prepayment?; **From a goal?** (Not from a goal · each goal in that currency with something left in it; picked: what is saved toward it, or "More than is saved toward it"; once something is spent from it, "left in it"); the new allowance. The movements list names the goal ("From Trip to Japan"). Past what is in no goal, **Which goal?** stands in its place (SAB-134), also for a prepayment and on Pay extra from savings: "Savings Rs 120,000 · Rs 30,000 in no goal", "Rs 20,000 of this is a goal's money.", the goals with that much left, and what the picked one goes to ("Laptop Rs 70,000 → Rs 50,000. The next salary day's share grows to make it up."); it saves once one is picked. None has that much: "Take it out in two goes: at most Rs 100,000 in one." The movements list adds "Rs 20,000 from Laptop". Tell it sends such a take-out to this page.
- **Undo this Put in?** (SAB-135): over the page it was tapped on, when goals count on money an undo, an edit or a delete takes out of savings. The title says what was tapped ("Delete Rainy day?", "Save this change?"). "Rs 10,000 of it is counted in Laptop.", then **Undo, and Laptop goes to Rs 50,000** and **Keep it**. Several goals could cover it: "Which one goes down?" with the goals; the button waits for a pick. None alone: each goal that goes down with its amount before and after. Tapping outside it is Keep it. When the money was spent from its goal already (SAB-138) it only says so, with what to undo first, **Open Laptop** (the goal's page) and **Close**.
- **Where my money is** (section 6): each place with its kind, the day its balance was set, its balance (a dollar place in rupees too) and Can spend; savings that are not in the places, as on Savings, with a link to the place set longest ago (SAB-136); totals; **Move money** (from, to, amount); the difference line per currency; **Set aside vs your places** per currency (section 6); places not in use; + Add a place. Money's row shows the total.
- **Place** (new or open): name, currency and kind, "It holds now"; open: the balance and Can spend, **Set balance**, name and kind, Move up / Move down, Stop using this place (or Use this place again), Delete.
- **Take out of savings**: currency, amount, new allowance shown; "For a prepayment? No · Yes, pay back"; Yes asks what for and the payback each cycle, and shows the cycles it takes.
- **Change dollars**: dollars given, rupees received, date, the place the dollars came from and the one the rupees went into; live rate; how much covers rupee bills and how much goes to free money; rate gain (→ savings) or loss (← free money). Counting rate field with Set. This cycle's conversions.
- **Income** (section 5): this cycle's income, newest first; tap a row to Delete it (toast with Undo).
- **Add income**: kind (extra income, loan money, borrowed, paid back to me), "From whom or what (optional)" for extra income and loan money, currency and amount, split to savings and free money, Keep for <payback> on paid back to me (SAB-100, with how much stays set aside), **Received in** (the place it landed in), "Is this the Rs X counted already?" while there is money counted as not entered (SAB-129, section 5), new allowance shown.
- **Card**: balance (and what came from earlier cycles), the open bill with Pay the bill (opens the bill commitment), or a due date, amount filled from the balance and Every cycle with Add the bill; this cycle's card spends (each with its day and time small under the amount, SAB-109) and payments; name, Stop using this card (or Use this card again), Delete while nothing uses it. Money lists each card with its balance and + Add a card.
- **Instalment plan**: N of M with bar and last payment date, paid and still to pay, interest so far and total, Pay extra, Pay it all off (from free money or savings); + New loan or instalments.
- **People**: list with lent or borrowed, date, payback date or back-by date; Got it back / Settled; I lent money (with an optional Back by), I borrowed, Split a bill.
- **Split a bill**: what, total, day, My share is one-off, Paid by me (Paid from), Someone else paid (Who paid) or Several paid (each payer's name and amount, the left-to-pay line, + add payer, I pay them back by), Back by; Shares with Equal (Shared by, you included, when someone else paid), each person's name, share and back-by date, + add person, the left-to-place line; Split.
- **Split bill** (SAB-100): the bill's name, total, day and my share; Who paid; Who owes me; What I owe; each row opens the person.

### Past

- **Day check** (SAB-115, [ADR 0006](adr/0006-day-check-events-from-agents.md)), a row at the top of Past: pick a day (‹ ›, a date field; today at most) and see every money event of it by time, each ✓ recorded or ✗ not recorded with where it got recorded; the summary ("2 not recorded", "All recorded", "Nothing on this day") with the count of events; the last 7 days with their not-recorded counts, each opening its day; **All · Not recorded (N)**. Events are this day's spends and money lent, and the payments an agent saw and sent with its key (a bank message, a purse spend), each with its amount. A payment is recorded once a spend or money lent of that amount and currency is in Setaside that day (each entry answers one payment, the closest in time). A row not recorded has **Recorded** and **Not needed** (left out of both counts); a marked row has **Undo**.
- **Past cycles**: list, newest first, each with dates, salary, spent, how it ended. Dates run from its first day to the day before the next cycle started. The very first cycle has no salary: it shows what it started with.
- **One ended cycle**: locked badge, salary, spent, how it ended, average a day, commitments (planned vs paid, carried), pots, spends list. Read only.
  - **Spent**: its spends (cash, card, pots), per currency. **Average a day**: its spending speed over its whole length (section 7: one-offs left out, pots only past their amount).
  - **How it ended**, per currency (section 6): the leftover worked out, what was actually in hand when corrected, and how much went to savings and to the next cycle; or the overspend, taken from the next cycle or ignored (dollars below zero carry over: taken).
  - **Commitments**: paid, finished with less paid, carried (what went to the next cycle), dropped; each with paid of planned.

### Settings

Salary and spending currency, counting rate, usual pay day, home time zone; **Reminders** (section 12: seven switches, Low balance the seventh); passkeys + Add, Google backup, Sign out, Sign out everywhere; **Agent keys** (section 13); **Send feedback** (section 14); **Download my data**; **Delete account**.

### Salary day and first use

Section 6 and section 2.

### Home time zone

Asked at first use, suggested from the phone. If the phone's time zone later differs, Today asks once whether to switch (Keep <home> / Switch to <phone zone>, with what today would become there); the answer becomes the new home time zone. "Once" means once per phone zone: the zone asked about is saved whatever the answer, and so is the phone's zone when a home is picked by hand at first use or in Settings. A new zone, or coming back home after a switch, is asked about again. After a switch "today" follows the new zone at once; dates already saved stay as they are, so after switching west a spend dated the next day counts in today's spent and can be changed once the new zone reaches that day. Due dates are plain calendar days with no time.

## 11. Offline use

- **Installable**: a web app manifest (`display: standalone`) and a service worker that keeps the app's files, so the app opens with no connection. Also needed for iPhone reminders.
- The phone keeps a copy of the current cycle's records to show offline: the last load of the app's data, shown when the server can't be reached (also when the sign-in can't be checked), with "Offline · last updated <time> ago" at the top. It belongs to one user and one release (another user's, or an older release's, is not shown) and is removed on sign out, and as soon as the server says the session has ended (signed out elsewhere, or it ran out). The service worker never keeps `/api` answers; the page itself comes from the network first, the kept copy only with no connection (or after 3 seconds' wait).
- **An open app follows a new release** (SAB-92): an app left open (on the home screen, or a tab) never loads the page again, so every API answer names the build that made it. When it is newer than the app's own, the app reloads by itself as it comes back to the front (checked at most once a minute), but only with nothing in hand: no sheet open, no page with a form, no field on screen. Otherwise "New version" shows at the top with **Update**. One try per release, so a slow connection never loops. Unsent items are kept on the phone, so an update loses none.
- **An open app shows the latest numbers** (SAB-95): each time it comes back to the front it loads the data again, so what was entered on another device (or another tab) meanwhile shows at once; typed input stays.
- **Works offline: adding spends and paying commitments** (in full or in part). A spend's Finish later rides in the unsent queue with its other fields, a spend to finish with no amount too (the phone's check and the server's are the same, SAB-83). Pots, salary day, settings and every other change wait for a connection.
- **Only unsent items can be changed or removed offline.** Anything already saved on the server waits for a connection. So offline work never clashes with another device, and no delete markers are needed.
- **Unsent queue** is kept on the phone and survives closing the app. When the connection is back it is sent by itself, oldest first; the server checks each item with the shared money rules; the phone retries until each is confirmed. Ids are made on the phone, so a resent item is saved once. If the session has ended, the queue waits until the user signs in again.
- **When an unsent item no longer fits** (its cycle ended because salary day was entered on another device, or its commitment was removed or finished): a spend moves into the current cycle, on its first day, with a note to the user; a commitment payment goes to a **needs a look** list on Today, where the user sends it to another open commitment (the one carried on from it is offered first) or removes it. A spend the rules still refuse after moving (its pot or card was stopped) goes there too, fixed on the spend sheet or removed.
- A resend the server already has is answered as saved (also a pay-and-finish whose commitment it finished), so nothing is saved twice. The queue belongs to one user and is kept after sign out (sent when that user signs in again); another user signed in on the phone never sees or sends it.
- **On screen**: "Offline · N not sent", unsent items marked in lists, and "last updated <time> ago" by the allowance while offline. The allowance offline is worked out on the phone from the saved copy plus unsent items.

## 12. Reminders

- **Channel: phone notifications only** (standard Web Push from the Worker; no paid service). On iPhone the app must be added to the Home Screen (iOS 16.4 or later), then the user taps **Turn on reminders**. Alerts are turned on per device; a reminder goes to every device that has them on. Every push shows a visible notification.
- **Seven reminders**, each with its own switch in Settings, all on at first:
  1. **Bill due soon**: an open commitment (card bills and plan payments included) is due in N days; N = 3, changeable. Sent once.
  2. **Bill due today / overdue**: repeats every morning until paid, carried or dropped. The same switch covers **money lent not back by its date** (SAB-91): from the back-by day, "Janith owes Rs 2,697.52 · back by 10 Nov, 2 days late", every morning until it is all back or settled.
  3. **Running out**: the free-money verdict or a pot's verdict is Tight or Runs out, or free money is at zero or below ("over by"). Tight is sent only on the day it changes to Tight (yesterday's verdict was not Tight, or yesterday was last cycle); Runs out and over by repeat every morning while they hold.
  4. **Salary late**: from the morning after the expected salary day with no salary entered; repeats every morning.
  5. **Questions waiting**: an unanswered underspend choice; and from the expected salary day, what salary day will ask: unpaid commitments of the cycle and an overspend (free money below zero).
  6. **Spend nudge**: an evening reminder to log spends and finish spends to finish; sent on a day with no spend ("Any spends today? Add them with +", with " · 2 spends to finish" when there are some), or on a day with spends while the current cycle has spends to finish ("2 spends to finish"). Skipped on a day with a spend and none to finish. Only the current cycle's spends to finish count, those with no amount too (SAB-83); one left when the cycle ends is not asked about again.
  7. **Low balance** (SAB-102): a place in use with a balance below its **Alert below** level (section 6): "In hand is low: Rs 800 · alert below Rs 1,000". In the morning summary, and in the evening at the spend nudge time: with the nudge in one notification ("In hand is low: Rs 800 · alert below Rs 1,000 · Any spends today? Add them with +"), or alone when the nudge is skipped or switched off. Repeats while it holds; a top-up, Set balance or a lower level ends it. The balance counts entries not sent yet on the phone; the server counts what it has.
- **Times** in the home time zone: **morning summary** at 08:00 and spend nudge at 21:00, each changeable in 15-minute steps.
- **Morning summary**: reminders 1–5 and 7 together in one notification (for example "Rent due today · Phone bill in 3 days · Groceries: runs out on 24 Nov"). Nothing due means no notification. Tapping it opens Today.
- **No alerts** (not on the Home Screen, blocked, or never turned on): the same reminders show as a list at the top of Today, with a dismissable banner explaining how to turn alerts on (including the Home Screen step on iPhone). The list is worked out on the phone with the money rules whenever Today shows: reminders 1–5 and 7 all day, the spend nudge from its time; switched-off reminders are left out; nothing to list hides it. Tapping a reminder about a commitment, a person entry, a pot or a place opens it (SAB-96, SAB-102). The banner, once dismissed, stays hidden for the user.
- Reminders start with the first cycle (the one first use makes from the money held), with the same rules as every cycle: its expected salary day counts for salary late and the salary-day questions.
- **Settings → Reminders**: this device's alerts (on or off, with a Turn on reminders or Turn off button, or why they can't be on: not on the Home Screen, blocked, or a browser without them), seven switches, the two times and the days-ahead number. A device with alerts on doesn't show the list on Today.
- **How it runs**: one Cron Trigger every 15 minutes (UTC), within the free plan's limits (10 ms CPU and about 50 outgoing calls per run). Each run sends what is due for users whose local time matches. Push subscriptions are stored one per device and deleted when the push service answers 404 or 410; signing out turns that device's alerts off, and Sign out everywhere every device's. Only the browsers' push services are taken as addresses (Google, Mozilla, Apple, Microsoft), and at most 5 devices per user. What was sent is recorded, so the morning summary and the spend nudge go once a day and a bill's "due soon" once; a notification no device took is not recorded and is tried again the next day. "Tight only on change" is the same rule as the list (yesterday's verdict, worked out again). A push costs about 0.8 ms CPU, so a run sends at most 8. Pushes go at high urgency: Android holds normal ones while the phone is idle, and reminders are at most two a day. The VAPID key pair is two optional Worker secrets; without them there are no phone alerts and the list on Today stays. Measure CPU per push early.

### Bank messages (SAB-119, ADR 0008)

- Each bank SMS is forwarded from the phone by a free SMS forwarder app to `POST /api/agent/sms` with an agent key. Setaside reads it with rules (`src/money/bank-message.ts`): amount, currency, shop, day and time in the home time zone, and the place or card (a name in the message, else the last answer for that sender).
- Not a spend (OTP, decline, statement, due date, refund, credit, ATM withdrawal, no money-out word): answered "not a spend", nothing kept. The message text is never stored.
- A spend becomes a Day check event (same ref as the laptop sender). Already recorded that day: kept quietly. Otherwise a notification "Rs 450 · Tea Hut?" to every device with alerts on, and the Today card. Android shows **Add** and **Skip** buttons on it; a tap opens the spend sheet filled in (Change). iPhone shows no buttons: a tap opens the sheet, and the Today card has all three.
- Add twice (notification and card) saves once. Skip marks the event Not needed. A currency the user doesn't hold, or no amount: no Add. At most 20 open asks are listed.
- **Share › Setaside** (SAB-118, the backup without a forwarder): on Android, a bank SMS shared from the messages app into the installed Setaside (manifest `share_target`, `POST /api/share`) is taken by the service worker, kept a moment in its own cache, and the app opens on Today: it deletes it from the phone and shows it in a "You shared a message" card. Only on **Read it** is it sent to `POST /api/bank-share` (signed in) and the spend sheet opens filled in; **Ignore** drops it unread (any web page can open the share target too, so nothing is read without his tap). It is read like a forwarded SMS at the time it was shared (sender "Shared", no push), with the same ref, so one message is one event however it came. Already in Setaside, already shared, or not a payment: a line says so. Shared before the app's helper is installed: "share it again".
- **Phone setup** (Android): install "SMS to URL Forwarder" from F-Droid; in Setaside, Settings → Agent keys → make a key; in the forwarder add a rule: sender filter for the bank's names, URL `https://<your Setaside>/api/agent/sms`, headers `{"Authorization":"Bearer <the key>"}`, the default JSON template. Send a test SMS or wait for the next payment.

## 13. Login and per-user data

See [ADR 0004](adr/0004-passkey-and-google-login-no-email.md).

- **Passkey** (fingerprint or face) for everyday sign-in. **Google sign-in** as backup and for the first sign-in, after which the user adds a passkey. No email login, no passwords, no Cloudflare Access.
- Library: **Better Auth** in the Worker, with its Hono integration and Drizzle adapter on D1 (needs `nodejs_compat`). Measure CPU per sign-in early against the 10 ms limit.
- **Allowed-email list**: only Google accounts on it can create an account. It is a Worker secret, not in code; opening sign-up later means changing that setting.
- **Sessions**: 30 days, renewed on use. **Sign out everywhere** in Settings.
- **Per-user data**: one database for all users; every stored record carries its owning user. The API reads and writes only through one shared check that scopes every query to the signed-in user; no route touches data without it.
- **Local development**: a **Sign in as demo user** button that exists only in local development, never on the live site. Passkeys also work on `localhost`. No Google setup is needed to build the app.
- Account recovery depends on Google: losing both the passkey and the Google account means losing access.
- **Agent keys** ([ADR 0005](adr/0005-agent-keys-save-spends-only.md)): Settings → **Agent keys** makes a key (named by the user, at most 5) that lets an agent the user trusts save spends for them. The key shows once, with Copy; the list shows each key's name, start, when made and last used, with **Remove**, which stops it at once. A key, sent as `Authorization: Bearer`, opens only the agent part of the API: `GET /api/agent/choices` (today, the spending currency, and the places, pots and cards in use) `POST /api/agent/spends` (the same body and checks as adding a spend in the app, saved once) `POST /api/agent/people` (I lent money, the same body and checks as in People; money borrowed is refused) and `POST /api/agent/events` (up to 100 payments seen, for the Day check, [ADR 0006](adr/0006-day-check-events-from-agents.md)). It never signs in and opens no other route. Only its SHA-256 is stored.

## 14. Data download and delete account

- **Download my data**: one JSON file with every record of the account. A CSV of spends as a second choice.
  - Settings → **Your data**: "Download my data" and "Download spends". The phone fetches the file first, so offline or signed out says "Not downloaded" instead of opening a broken page.
  - **JSON** (`setaside-data-<today>.json`, today in the home time zone): `app`, `format` (1), `exportedAt`, the account (id, name, email, made), sign-in methods (provider, added) and passkeys (name, device type, backed up, added), then `records`: every table with the user's id, by table name ([data-model.md](data-model.md)), each row as stored (field names as in code, times as ISO text), oldest first. The table list comes from the schema, so a new table is in it without a change here. Left out: the owner id, session and sign-in tokens, passkey keys, a phone's push address and keys, and agent key hashes (secrets).
  - **CSV** (`setaside-spends-<today>.csv`): Date, Time (HH:MM in the home time zone; empty for a spend with none, SAB-109), Amount (plain decimal, like 1850.50; empty for a spend to finish with no amount, SAB-83), Currency, Note, Pot, Card, One-off ("yes"), Cycle started; oldest first (by date, then time; one with no time first in its day). RFC 4180 lines with a byte-order mark, so spreadsheet apps read Sinhala and Tamil notes; a note starting with `=`, `+`, `-` or `@` gets a leading `'` so it never runs as a formula.
- **Delete account**: a warning, a "download first" button, and typing DELETE to confirm. It deletes the account and all its data (every row with the user's id) and signs out every device.
  - Settings → **Delete account** → "Delete my account…" opens the warning, "Download my data first" (the JSON file above), a box to type DELETE (exactly, capitals) and "Delete my account", which stays off until then; "Keep my account" closes it. The server checks the word too.
  - The user row is deleted and every table's owner column goes with it (cascade), sessions included, so every device is signed out at once. Offline it says "Not deleted" and nothing changes.
  - The phone also drops its saved copy, its unsent items and this device's alert subscription, asks the browser to forget the account's passkeys where it can (others stay in the phone's password manager until removed by hand), and shows the sign-in page with "Your account and all its data were deleted." Signing in again with the same Google address starts a new, empty account.

### Feedback

**Feedback** is how the user tells whoever keeps the app running (a person or an AI agent) that something is wrong, or asks for something, with enough of what happened for it to be fixed without asking back.

- **Send feedback** opens a sheet from Settings → **Feedback**, from **Report this** on a toast saying something failed, and from **Report this** on Needs a look (section 11). The sheet: Something's wrong / Idea, a text box ("What went wrong or what you want", needed), **Include screenshot** (on) with a preview of the screen behind the sheet, **Pick another screen**, **Add a picture** from the gallery (for something outside the app), and "Also sends: last steps in the app, app version, this device." Send → "Thanks, saved".
- **Screenshot**: taken as the sheet opens, of the visible screen without the sheet (SnapDOM, loaded only then), as WebP (JPEG where the browser makes none), made smaller until it is at most 300 KB.
- **Pick another screen** (the sheet opens over Settings, which is rarely the screen with the problem): the sheet closes and a small bar stays at the top, "Go to the screen with the problem" with **Cancel** and **Capture this screen**. The user moves around the app as usual; **Capture this screen** takes the screenshot there (without the bar) and opens the sheet again with what was already chosen and typed. Cancel drops it all. An added picture is made small the same way. Each is kept in the feedback row; nothing goes to another service.
- **Also sent**: the **trail**, app version and build, browser and screen size, the phone's time zone, online, unsent count, the current screen, where the sheet was opened from, and Today's data as the phone showed it.
- **Trail**: the last 100 steps of this visit, in memory only: screens opened, buttons and links pressed (by their label), API calls (method, path, answer, time taken), app errors (message and stack), the connection going and coming back. Nothing typed into a field.
- **Offline**: Send stays off with "Needs a connection, try again." Feedback never joins the unsent list.
- **Reading it**: `npm run feedback` (`--local` for the dev database, `--all` for handled ones too) writes each new one to `feedback-inbox/<id>/` (never committed): `note.md`, `context.json`, `trail.json`, `today.json` and the pictures. A real problem then becomes an issue (without the user's money data: the repo is public).
- **Answering it**: `npm run feedback -- --set <id> --status <status> [--reply <text>] [--ticket SAB-NN]` says where it is (`--done <id>` is short for status done). Statuses: new, seen, planned, building, ready (a fix is waiting to ship), done (shipped), not doing. The reply is one line of at most 280 characters, for the person who sent it; the ticket is the map ticket it became. Every value is checked before anything is written.
- **Handled by itself** (the feedback job, `npm run feedback:auto`, off unless `SETASIDE_MAP` is set): every 5 minutes a timer looks for new feedback (no AI when there is none). Each new one (at most 3 a pass) becomes Seen, then a read-only Claude run sorts it: already on an open ticket (Planned, linked), a small fix inside this spec (Being built: built on a pushed `fb/<id>` branch with tests first and all checks green, then Fix ready), bigger or touching a money rule, the data model or this spec (Planned: a ticket for a person to decide), or Not doing with the reason. The script, not the AI, writes the status and reply. A fix's commit ends with `Feedback: <id>`; once a release tag has it, the job sets Done ("Fixed in v…"). A Planned feedback also follows the map tickets that carry it (`Feedback: <id>` in their header): Being built once one is claimed and has a PR open, Done ("Fixed in v…") once none is open and a PR of theirs is in a release. When its ticket is ruled out or closed with nothing to ship, a person sets Not doing with the reason. It never opens a PR, merges, deploys or releases.
- **Your feedback**: under **Send feedback** in Settings → Feedback, the user's own feedback, newest first (the last 50): the first line of what they wrote, the reply under it, Idea or Something's wrong with the day, and where it is in plain words: Sent, Seen, Planned, Being built, Fix ready, Done, Not doing. A feedback just sent shows at once as Sent. While a Sent one waits because the feedback job skipped its pass (Claude busy, or its login run out), it says why and when the job last checked, e.g. "Waiting: paused while Claude is busy. Checked every 5 minutes. Last checked 23:55."; that goes once a pass goes ahead. Shown only when there is some; nothing else of the row (pictures, trail, Today) comes back to the phone.
- Feedback is the user's own data: in **Download my data** (the text, trail and details; the pictures only as `screenshotKept` / `pictureKept`) and removed with **Delete account**.

## 15. Stack and architecture

See [ADR 0001](adr/0001-browser-app-thin-api-one-worker.md), [ADR 0002](adr/0002-money-as-whole-minor-units.md), [ADR 0003](adr/0003-money-rules-run-on-the-phone.md) and [data-model.md](data-model.md).

- **Single-page app**: React + TypeScript, served as static assets (free and unlimited) by **one Worker**, which also runs a **thin JSON API** in **Hono** that only reads and saves data. Hono RPC shares types with the screens. No server-rendered pages.
- **One project**: screens and server in one folder, one install, one dev command, one deploy.
- **D1** is the only store, through **Drizzle**. The schema lives in code; drizzle-kit generates plain SQL migrations applied with `wrangler d1 migrations`.
- Build: Vite with the Cloudflare Vite plugin; npm; current Node LTS.
- **Money rules** are one pure TypeScript module with no browser or Worker APIs. The phone runs it to show every number; the server runs it to check writes. Totals are always worked out from stored entries, never stored.
- **Money**: integers in minor units plus a currency code. **Rates**: kept exactly as typed (decimal text), never floats.
- **Ids**: UUIDv7, made on the phone.
- **Days**: "today" follows the home time zone, not server UTC; `*_on` dates are plain `YYYY-MM-DD`.
- **Local development**: `wrangler dev` with a local D1 and demo seed data. No Cloudflare account, card or online service needed.
- Everything used is free and open source; nothing adds cost.

### Free-plan limits that shape the build

- Workers: 100,000 requests a day per account, **10 ms CPU per request**, 5 Cron Triggers per account. At a limit requests fail until 00:00 UTC; the free plan never bills.
- D1: 5 million rows read and 100,000 rows written a day; 500 MB per database.

## 16. Testing

- Runner: **Vitest**.
- **Money rules**: written test-first. Worked examples from this spec become test cases (each names the rule it checks), including home-time-zone cases around midnight, bills first, locked cycles, undo salary day, offline resend saved once, a spend moved to the current cycle, and a payment to a removed commitment going to needs a look. **Random checks** (property-based, for example fast-check, with a fixed printed seed) run thousands of random spend orders and check that totals always add up.
- **Server**: Cloudflare's Workers Vitest pool with a local D1 and the real migrations applied; fresh data for each test. **One shared test calls every route as a second user and must be refused**, so a new route cannot be missed.
- **Browser journeys** (3–5): demo sign-in, add a spend, salary-day steps, pay a commitment. **Playwright**, Chromium and WebKit, phone viewports, seeded demo data.
- Server and browser tests sign in as the local demo user. Google sign-in and passkeys are not tested end to end.
- **Every pull request runs everything**; nothing merges until all pass. No coverage percentage target.

## 17. Repo, workflow and releases

- **Name** Setaside; repo `BimsaraGamage/setaside`; **MIT** licence from the first commit; no CLA or DCO.
- **Private until v0.1**, then public. History must hold no secrets before going public.
- **Every change reaches `main` through a pull request**: branch → PR → checks pass → squash merge, branch deleted. PR titles follow Conventional Commits and are checked in CI.
- **PR checks**, in one workflow:
  - part 1: style, types, PR-title check, money tests, server tests, build;
  - part 2: Playwright journeys, Chromium and WebKit side by side;
  - an **`all good`** gate job that needs both parts.
  - Under 10 minutes per PR; each job has a 15-minute timeout. A new push cancels that PR's older run; release runs are never cancelled. Package-manager cache only; Playwright browsers are installed fresh each run. Actions pinned by full SHA; least-privilege permissions. PR checks use no secrets, so fork and Dependabot PRs run normally.
- **Versions**: SemVer from 0.1.0. **release-please** keeps a Release PR with the version and `CHANGELOG.md` written from PR titles. **Breaking** means a self-hoster must do something by hand (a manual step, or a changed or new setting).
- **Release login**: a small GitHub App owned by the personal account, installed on `setaside` only, with contents, pull requests and issues write. App ID is a repo variable, private key a repo secret. Each run mints a 1-hour token, so CI runs on the Release PR.
- **Release run** (on merging the Release PR, same workflow run): tag and GitHub Release; part 1 again; record the D1 Time Travel bookmark in the log; apply D1 migrations to the live database; deploy. No browser journeys. Goes live on each release, not on every merge.
- **Planning in the open**: build work in GitHub Issues, one Project board (To do / Doing / Done), one milestone per version. GitHub's default labels.
- **Docs in the repo**: `GLOSSARY.md`, `docs/adr/`, `docs/data-model.md`, this spec and the backlog, changed through PRs.

### Going public (at v0.1)

- README, CONTRIBUTING, CODE_OF_CONDUCT (Contributor Covenant 3.0), SECURITY (reports through GitHub private vulnerability reporting), issue forms (bug, feature), PR template.
- Ruleset on `main`: requires a PR and the **`all good`** check only, not strict (a PR need not be up to date with `main`), blocks force push, no review required.
- Dependabot (alerts and grouped version updates), CodeQL default setup, secret scanning with push protection, private vulnerability reporting. No OpenSSF Scorecard.
- Move the Cloudflare API token into a `production` environment limited to `main`, used only by the release run.

## 18. Deploy and self-hosting

- **Address**: `setaside.<account-name>.workers.dev`, free. `<account-name>` is the Cloudflare account's workers.dev name, picked once. Passkeys and Google sign-in are bound to it, so it is fixed before real use.
- **One Worker** named `setaside`, one D1 database, one Cron Trigger (reminders).
- **No online test copy.** Changes are tried locally and tested in CI; a release goes straight to the live app. Cloudflare **preview URLs are turned off** (they would use live data).
- **Cloudflare API token**: Workers Scripts edit and D1 edit, this account only. A repo secret while private; a `production` environment secret once public. Account ID is a repo variable.
- **Migrations are additive only** (new tables or columns). Removing something takes two releases, so old code keeps working on the new schema during a release.
- **Failed migration**: the release run stops before the new code goes live; the old app keeps running; fix forward in a new release. Restore with D1 Time Travel only if data looks wrong.
- **App settings** (Google client ID and secret, Better Auth secret, allowed-email list, Web Push keys) are **Worker secrets set once by hand** with wrangler (`secret bulk` the first time, `secret put` after). Never in files or GitHub; releases leave them untouched.
- **Google sign-in**: one OAuth client for the live address only, basic scopes (`openid email profile`). The consent screen stays in "Testing" with each allowed address as a test user: publishing needs a privacy policy link, which comes with public sign-up. The allowed-email list is the gate.
- **First-time setup** (once, at repo creation): pick the workers.dev name, create the D1 database, make the Google OAuth client, make the Web Push keys, set the Worker secrets (before the first release: the deploy needs them), make the release GitHub App, add the token, account ID and App details to GitHub.
- **Self-hosting**: a written guide in the repo with those same first-time steps, then "pull, run one command" for updates. No Deploy to Cloudflare button for now.
- **Confirmed at going public** (2026-11-17, Cloudflare and GitHub docs): D1 Time Travel keeps 7 days on the Workers Free plan (30 on Paid); preview (version) URLs use the Worker's own bindings, so they would reach live data; GitHub Free has environments on public repos only (in a private repo their secrets are ignored).

## 19. Not in v0.1

- **Public sign-up.** Before it: a privacy note (including what feedback sends: section 14, Feedback), and a Turnstile bot check on sign-up.
- Automatic spend capture (bank SMS, email, bank API) and statement file import.
- Native mobile apps.
- Cash-flow or bank-balance projection (what a place will hold on a later day); bank import; a place per bill, pot or saving. Places show today's typed balances only (section 6).
- More than two currencies per user; live exchange rates.
- Other languages.
- Telegram or other reminder channels.
- Card limits, minimum payments, statement dates.
- Change history of edits.
