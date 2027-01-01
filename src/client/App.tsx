import { useEffect, useLayoutEffect, useReducer, useState } from "react";
import { todayIn } from "../money";
import { enteredSince, entryIds } from "../money/entered";
import { api } from "./api";
import { authClient } from "./auth";
import {
  askPrefill,
  type BankAsk,
  BankAsksCard,
  readShared,
  SharedMessageCard,
  sendShared,
  useBankAsks,
} from "./BankAsks";
import { BrokenApp, BrokenScreen, BrokenSheet, Drawn, Guard } from "./Broken";
import { CardPage, cardActions } from "./Cards";
import { ChangeDollarsPage, conversionActions } from "./ChangeDollars";
import { commitmentActions } from "./commitment-actions";
import { DayCheckPage } from "./DayCheck";
import { type Ready, type Spend, type Stale, useCurrent } from "./data";
import { EveryCyclePage, everyCycleActions, RecurringPage } from "./EveryCycle";
import { FeedbackHost, openFeedback } from "./Feedback";
import { FirstUse } from "./FirstUse";
import { freeMoneyActions, UseFreeMoneyPage } from "./FreeMoney";
import { GoalPage, GoalSpendPage, goalActions } from "./Goals";
import { GoalsKept, keepAsIs } from "./GoalsKept";
import { isWaiting, useHelperAsks } from "./helper-asks";
import { IncomesPage } from "./Incomes";
import { BackLink, showSpot } from "./nav";
import { Opening } from "./Opening";
import { agoLabel, clearCopy, readCopy } from "./offline-copy";
import { PastCyclePage, PastList } from "./Past";
import { PayPage } from "./Pay";
import { LendPage, PeoplePage, PersonPage, peopleActions, SplitBillPage } from "./People";
import { PlacePage, PlacesPage, placeActions } from "./Places";
import { CommitmentPage, Plan } from "./Plan";
import { PlanPage, planActions } from "./Plans";
import { PotPage } from "./Pots";
import { potActions } from "./pot-actions";
import { reminderActions } from "./Reminders";
import { SalaryDayPage, salaryDayActions } from "./SalaryDay";
import { AddIncomePage, SavingsMovePage, SavingsPage, savingsActions } from "./Savings";
import { Settings } from "./Settings";
import { SignIn } from "./SignIn";
import { SpendSheet } from "./SpendSheet";
import { Money, SpendsPage } from "./Spends";
import { SplitPage, splitActions } from "./Split";
import { spendActions } from "./spend-actions";
import { AskRow, TellIt, type TellKept } from "./TellIt";
import { cycleActions } from "./ThisCycle";
import { ToastView } from "./ToastView";
import { Today } from "./Today";
import type { SpendPrefill } from "./ToldCards";
import { useToast } from "./toast";
import { dayChoiceActions } from "./Underspend";
import { UnsentCards } from "./Unsent";
import { useUnsent, waiting, withUnsent } from "./unsent";
import { update, useNewVersion } from "./update";
import { zoneActions } from "./ZoneSwitch";

const tabs = ["Today", "Plan", "Money", "Past", "Settings"] as const;
/** Each tab's drawing: a house, a calendar, a wallet, a clock, sliders. */
const tabIcons: Record<(typeof tabs)[number], string> = {
  Today: "M4 10l8-6 8 6v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM12 20v-5",
  Plan: "M6 5h12a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM4 10h16M9 3v4M15 3v4",
  Money: "M5 6h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2zM15 12.5h6",
  Past: "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 7.5V12l3 2",
  Settings:
    "M4 8h9M17 8h3M4 16h3M11 16h9M15 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM9 14a2 2 0 1 0 0 4 2 2 0 0 0 0-4z",
};
/** Pages opened from a tab: they cover the tab bar and have a ← back (spec 10). */
const pages = {
  Spends: "Money",
  Savings: "Money",
  UseFreeMoney: "Today",
  SavingsMove: "Money",
  Goal: "Money",
  GoalSpend: "Money",
  AddIncome: "Money",
  Incomes: "Money",
  ChangeDollars: "Money",
  Card: "Money",
  Places: "Money",
  Place: "Money",
  Instalments: "Money",
  People: "Money",
  Lend: "Money",
  Split: "Money",
  Person: "Money",
  SplitBill: "Money",
  Commitment: "Plan",
  Pay: "Plan",
  Payment: "Plan",
  Pot: "Plan",
  EveryCycle: "Plan",
  SalaryDay: "Plan",
  PastCycle: "Past",
  DayCheck: "Past",
} as const;
type Tab = (typeof tabs)[number] | keyof typeof pages;

/** "#Commitment/<id>" → the Commitment page for that id; "#Pot/new/<name>" → a new pot named so; unknown → Today. */
function routeFromHash(): { tab: Tab; id?: string; extra?: string } {
  const [h = "", id, extra] = window.location.hash.slice(1).split("/").map(decodeURIComponent);
  if ((tabs as readonly string[]).includes(h) || h in pages) return { tab: h as Tab, id, extra };
  return { tab: "Today" };
}

/** The screen shown now, as one text to compare. */
function screenKey() {
  const { tab, id, extra } = routeFromHash();
  return [tab, id, extra].filter((x) => x !== undefined).join("/");
}

export function App() {
  const session = authClient.useSession();

  const signedOut = () => {
    clearCopy();
    session.refetch();
  };

  const signedIn = (userId: string) => (
    <Guard fallback={(retry) => <BrokenApp userId={userId} retry={retry} />}>
      <SignedIn key={userId} userId={userId} onSignedOut={signedOut} />
    </Guard>
  );

  const noSession = !session.isPending && !session.data && !session.error;
  useEffect(() => {
    // The server says nobody is signed in (session ended or revoked): the saved copy goes too.
    if (noSession) clearCopy();
  }, [noSession]);

  if (session.isPending) return <Opening />;
  if (!session.data) {
    // The sign-in couldn't be checked (no connection): the phone's saved copy, if any (item 23, spec 11).
    const copy = session.error ? readCopy() : null;
    if (copy) return signedIn(copy.userId);
    return <SignIn onSignedIn={() => session.refetch()} />;
  }
  return signedIn(session.data.user.id);
}

/**
 * "Offline · 2 not sent · last updated 5 min ago" while the saved copy is shown (spec 11). When the server
 * answered with an error it says "Couldn't get new numbers" instead, with Try again: the phone is not offline.
 * Online with items still waiting, "2 not sent · sending" (or waiting for sign-in).
 */
function OfflineBar({
  stale,
  unsent,
  signIn,
  onRetry,
}: {
  stale: Stale | null;
  unsent: number;
  signIn: boolean;
  onRetry: () => Promise<void>;
}) {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const t = setInterval(tick, 30_000);
    return () => clearInterval(t);
  }, []);
  const words = [
    stale && (stale.offline ? "Offline" : "Couldn't get new numbers"),
    unsent > 0 && `${unsent} not sent`,
    !stale && (signIn ? "sign in to send" : "sending"),
    stale && `last updated ${agoLabel(stale.since)}`,
  ]
    .filter(Boolean)
    .join(" · ");
  if (!stale || stale.offline)
    return (
      <p className="offline-bar airmail small" data-testid="offline">
        {words}
      </p>
    );
  return (
    <div className="offline-bar airmail update-bar small" data-testid="stale">
      <span role="status">{words}</span>
      <button
        type="button"
        className="btn ghost"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          await onRetry();
          setBusy(false);
        }}
      >
        {busy ? "Trying…" : "Try again"}
      </button>
    </div>
  );
}

/** "New version · Update" once a newer release is live and the app couldn't reload by itself (SAB-92). */
function UpdateBar() {
  if (!useNewVersion()) return null;
  return (
    <p className="offline-bar airmail update-bar small" data-testid="new-version">
      New version
      <button type="button" className="btn ghost" onClick={() => update()}>
        Update
      </button>
    </p>
  );
}

function SignedIn({ userId, onSignedOut }: { userId: string; onSignedOut: () => void }) {
  const { data: served, error, stale, reload } = useCurrent(userId, onSignedOut);
  const offline = stale?.offline === true;
  const unsent = useUnsent(userId, reload);
  const data = served && withUnsent(served, unsent.state.items);
  const [route, setRoute] = useState(routeFromHash);
  const toaster = useToast(reload);
  const spends = spendActions(toaster, unsent.box);
  const commitments = commitmentActions(toaster, unsent.box);
  const pots = potActions(toaster);
  const dayChoices = dayChoiceActions(toaster);
  const savings = savingsActions(toaster);
  const conversions = conversionActions(toaster);
  const cards = cardActions(toaster);
  const plans = planActions(toaster);
  const places = placeActions(toaster);
  const goals = goalActions(toaster);
  const free = freeMoneyActions(toaster);
  const people = peopleActions(toaster);
  const split = splitActions(toaster);
  const salaryDay = salaryDayActions(toaster);
  const everyCycle = everyCycleActions(toaster);
  const thisCycle = cycleActions(toaster);
  const zone = zoneActions(toaster);
  const reminders = reminderActions(toaster);
  /** The spend sheet: open for a new spend, or for one being changed. */
  const [sheet, setSheet] = useState<{ today: string; editing?: Spend; prefill?: SpendPrefill } | null>(null);
  /** Tell it (SAB-121): a sentence in plain words, opened from the spend sheet. */
  const [tell, setTell] = useState<{ today: string; ask?: string; kept?: TellKept } | null>(null);
  /** Tell it's cards waiting while Change has one's form open (SAB-205): the spend sheet, or `page`. */
  const [away, setAway] = useState<{
    today: string;
    kept: TellKept;
    before: Ready;
    page?: string;
    from: string;
    left: boolean;
  } | null>(null);
  /** The laptop helper's open asks (SAB-189); nothing for an account without one. */
  const helper = useHelperAsks(userId, !!data?.settings && !!data.cycle);
  /** Bank messages to add (SAB-119): read again whenever Today's data changes. */
  const bank = useBankAsks(data);
  const zoneOf = () => data?.settings?.homeTimeZone ?? "UTC";
  const askActions = {
    add: async (a: BankAsk) => {
      const s = a.spend;
      await spends.add(s.id, a.currency, {
        spentOn: s.spentOn,
        spentAt: s.spentAt,
        amountMinor: s.amountMinor,
        note: s.note ?? "",
        potId: null,
        cardId: s.cardId,
        placeId: s.placeId,
        oneOff: false,
        toFinish: false,
        bankLeftMinor: s.bankLeftMinor,
        bankLeftAt: s.bankLeftAt,
      });
      await bank.reload();
    },
    change: (a: BankAsk) => setSheet({ today: todayIn(zoneOf(), Date.now()), prefill: askPrefill(a) }),
    skip: async (a: BankAsk) => {
      const res = await api.api["day-check"][":id"].mark
        .$post({ param: { id: a.eventId }, json: { mark: "not_needed" } })
        .catch(() => null);
      if (!res?.ok) toaster.say("Couldn't skip it. Check the connection.");
      await bank.reload();
    },
  };
  // A tap on a bank message's notification opens "/?ask=<id>": the spend sheet, filled in.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("ask");
    if (!id || !data?.settings) return;
    const ask = bank.asks.find((a) => a.eventId === id);
    if (!ask) return;
    window.history.replaceState(null, "", window.location.pathname + window.location.hash);
    setSheet({ today: todayIn(data.settings.homeTimeZone, Date.now()), prefill: askPrefill(ask) });
  }, [bank.asks, data]);

  // A tap on the laptop's alert opens "/?told=<ask id>": that ask in Tell it.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("told");
    if (!id || !data?.settings || !helper.on) return;
    window.history.replaceState(null, "", window.location.pathname + window.location.hash);
    if (helper.asks.some((a) => a.id === id))
      setTell({ today: todayIn(data.settings.homeTimeZone, Date.now()), ask: id });
  }, [helper.on, helper.asks, data]);
  // A laptop card finished in the spend sheet: its ask hears it is saved once the spend is there.
  const [finishing, setFinishing] = useState<{ id: string; askId: string } | null>(null);
  useEffect(() => {
    if (!finishing || !data?.spends.some((s) => s.id === finishing.id)) return;
    setFinishing(null);
    void helper.saved(finishing.askId, [finishing.id]);
  }, [finishing, data, helper]);

  // The page Change opened is left: back where he was, or to a tab. A page after it is still on the way
  // (a bill's page, then its payment).
  const awayOn = away?.page !== undefined;
  useEffect(() => {
    if (!awayOn) return;
    const on = () =>
      setAway((a) => {
        const at = screenKey();
        const isTab = (tabs as readonly string[]).includes(at);
        return a && (at === a.from || (isTab && at !== a.page)) ? { ...a, left: true } : a;
      });
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, [awayOn]);
  // The form is done with, saved or not: Tell it comes back with the cards still to save.
  useEffect(() => {
    if (!away || sheet || tell || !data?.settings || !data.cycle) return;
    const now = { ...data, settings: data.settings, cycle: data.cycle };
    const { kept } = away;
    const { item } = kept;
    const is = enteredSince(item, away.before, now);
    const isIn = typeof is === "function";
    if (!isIn && away.page !== undefined && !away.left) return;
    setAway(null);
    if (isIn) {
      // Words with saved cards would add them twice when read again.
      if (kept.askId) void helper.saved(kept.askId, [item.id]);
      else helper.keepDraft("", "");
    }
    // Data that could not be read again can't say that nothing was entered.
    const isUnsure = !isIn && (is === "unsure" || (!!stale && item.told?.kind !== "spend"));
    if (!isIn && !isUnsure && kept.askId) helper.notOpened(item.id);
    const others = (list: string[]) => list.filter((id) => id !== item.id);
    const entered = [
      ...kept.entered.filter((x) => x.id !== item.id),
      ...(isIn ? [{ id: item.id, still: is }] : []),
    ];
    const inNow = entryIds(now);
    const isDone = (id: string) =>
      inNow.has(id) ||
      kept.saved.includes(id) ||
      entered.some((x) => x.id === id && x.still(now)) ||
      (kept.askId !== null && helper.isSaved(kept.askId, id));
    if (kept.ids.every(isDone)) return;
    const unsure = [...others(kept.unsure), ...(isUnsure ? [item.id] : [])];
    setTell({ today: away.today, ask: kept.askId ?? undefined, kept: { ...kept, entered, unsure } });
  }, [away, sheet, tell, data, stale, helper]);

  // Share › Setaside (SAB-118): the service worker opens "/?shared=…"; once signed in and set up, the
  // shared message is shown, and read (its spend sheet opens filled in) only when he taps Read it.
  const [shared, setShared] = useState<string | null>(null);
  useEffect(() => {
    const how = new URLSearchParams(window.location.search).get("shared");
    if (!how || !data?.settings) return;
    window.history.replaceState(null, "", window.location.pathname + window.location.hash);
    void readShared(how).then((got) => ("say" in got ? toaster.say(got.say) : setShared(got.text)));
  }, [data, toaster]);
  const readSharedNow = async () => {
    if (shared === null || !data?.settings) return;
    const zone = data.settings.homeTimeZone;
    const out = await sendShared(shared);
    setShared(null);
    if ("say" in out) return toaster.say(out.say);
    setSheet({ today: todayIn(zone, Date.now()), prefill: askPrefill(out.ask) });
    await bank.reload();
  };

  useEffect(() => {
    const on = () => setRoute(routeFromHash());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  // The screen just opened is drawn: to its top, or back to where he left it (SAB-145).
  useLayoutEffect(showSpot, [route]);

  if (!data) return <Opening retry={error ? reload : undefined} />;
  if (!data.settings || !data.cycle) return <FirstUse onDone={reload} onSignedOut={onSignedOut} />;

  const ready = { ...data, settings: data.settings, cycle: data.cycle };
  // Answered asks with something left to do; a card entered by now needs nothing.
  const inNow = entryIds(ready);
  const toCheck = helper.asks.filter(
    (a) =>
      !isWaiting(a) &&
      !(a.cards.length > 0 && a.cards.every((c) => inNow.has(c.id) || helper.isSaved(a.id, c.id))),
  );
  /** Change opened a form with other cards still to save: they wait; `from`: it is a page, opened from there. */
  const leaveTell = (kept: TellKept, from?: string) =>
    tell &&
    setAway({
      today: tell.today,
      kept,
      before: ready,
      page: from === undefined ? undefined : screenKey(),
      from: from ?? "",
      left: false,
    });
  const edit = (editing: Spend, today: string) => setSheet({ today, editing });
  const { tab, id, extra } = route;
  // Dollars changed, on a card of the laptop's (SAB-197): Change money opens filled in with it.
  const changeAsk =
    tab === "ChangeDollars" ? helper.asks.find((a) => a.cards.some((c) => c.id === id && c.gotMinor)) : null;
  const changeCard = changeAsk?.cards.find((c) => c.id === id);
  const toldChange = changeAsk &&
    changeCard && {
      card: changeCard,
      onSaved: () => void helper.saved(changeAsk.id, [changeCard.id]),
      onUndone: () => helper.unsaved([changeCard.id]),
    };
  const isPage = tab in pages;
  /** The screen itself, drawn inside its guard (SAB-143): one that fails leaves the tabs and the rest working. */
  const screen = () => {
    const editing = tab === "Commitment" && id ? ready.commitments.find((c) => c.id === id) : undefined;
    // "#Pay/<commitment id>" pays it; "#Payment/<payment id>" changes that payment.
    const payFor =
      tab === "Pay"
        ? ready.commitments.find((c) => c.id === id)
        : tab === "Payment"
          ? ready.commitments.find((c) => c.payments.some((p) => p.id === id))
          : undefined;
    const payment = tab === "Payment" ? payFor?.payments.find((p) => p.id === id) : undefined;
    // "#Pot" and "#Pot/new/<starter name>" make a pot; "#Pot/<id>" opens one.
    const newPot = tab === "Pot" && (!id || id === "new");
    const pot = tab === "Pot" && !newPot ? ready.pots.find((p) => p.id === id) : undefined;
    const recurring = tab === "EveryCycle" ? ready.recurring.find((r) => r.id === id) : undefined;
    // "#Card" adds a card; "#Card/<id>" opens one (item 18).
    const card = tab === "Card" && id ? ready.cards.find((k) => k.id === id) : undefined;
    // "#Place" adds a place; "#Place/<id>" opens one (ticket SAB-50).
    const place = tab === "Place" && id ? ready.places.find((p) => p.id === id) : undefined;
    // "#Goal" makes a savings goal; "#Goal/<id>" opens one (SAB-68), "#Goal/<id>/<date>" with that by date filled in (SAB-153).
    const goal =
      (tab === "Goal" || tab === "GoalSpend" || tab === "UseFreeMoney") && id
        ? ready.goals.find((g) => g.id === id)
        : undefined;
    // "#Instalments" makes a plan; "#Instalments/<id>" opens one (item 19).
    const plan = tab === "Instalments" && id ? ready.plans.find((p) => p.id === id) : undefined;
    // "#Person/<id>" opens one person entry (item 20).
    const person = tab === "Person" && id ? ready.people.find((p) => p.id === id) : undefined;
    // "#SplitBill/<id>" opens one split bill (SAB-100).
    const bill = tab === "SplitBill" && id ? ready.splits?.find((b) => b.id === id) : undefined;
    return (
      <>
        {tab === "Today" && (
          <Today
            data={ready}
            onAdd={(today) => setSheet({ today })}
            onEdit={edit}
            dayChoices={dayChoices}
            cycle={thisCycle}
            zone={zone}
            reminders={reminders}
            cards={cards}
            staleSince={stale?.since ?? null}
          >
            {shared !== null && (
              <SharedMessageCard text={shared} onRead={readSharedNow} onIgnore={() => setShared(null)} />
            )}
            <BankAsksCard
              asks={bank.asks}
              actions={askActions}
              data={ready}
              today={todayIn(zoneOf(), Date.now())}
            />
            {toCheck.length > 0 && (
              <section className="asks" aria-labelledby="laptop-asks-h">
                <h3 id="laptop-asks-h">From your laptop</h3>
                {toCheck.map((a) => (
                  <AskRow
                    key={a.id}
                    ask={a}
                    onOpen={() =>
                      setTell({ today: todayIn(ready.settings.homeTimeZone, Date.now()), ask: a.id })
                    }
                  />
                ))}
              </section>
            )}
            <UnsentCards
              data={ready}
              state={unsent.state}
              today={todayIn(ready.settings.homeTimeZone, Date.now())}
              box={unsent.box}
              actions={commitments}
              onFixSpend={(s) => edit(s, todayIn(ready.settings.homeTimeZone, Date.now()))}
            />
          </Today>
        )}
        {tab === "Plan" && <Plan data={ready} actions={thisCycle} />}
        {tab === "Commitment" &&
          (id && !editing ? (
            <>
              <BackLink parent="Plan" />
              <p className="mute">This commitment is no longer here.</p>
            </>
          ) : (
            <CommitmentPage key={id ?? "new"} data={ready} editing={editing} actions={commitments} />
          ))}
        {(tab === "Pay" || tab === "Payment") &&
          (payFor ? (
            <PayPage
              key={id}
              data={ready}
              commitment={payFor}
              editing={payment}
              actions={commitments}
              savings={savings}
              offline={offline}
            />
          ) : (
            <>
              <BackLink parent="Plan" />
              <p className="mute">This payment is no longer here.</p>
            </>
          ))}
        {tab === "Pot" &&
          (newPot || pot ? (
            <PotPage
              key={id ?? "new"}
              data={ready}
              editing={pot}
              starter={newPot ? extra : undefined}
              actions={pots}
              onOpenSpend={edit}
            />
          ) : (
            <>
              <BackLink parent="Plan" />
              <p className="mute">This pot is no longer here.</p>
            </>
          ))}
        {tab === "EveryCycle" && !id && <EveryCyclePage data={ready} actions={everyCycle} />}
        {tab === "EveryCycle" &&
          id &&
          (recurring ? (
            <RecurringPage key={id} editing={recurring} actions={everyCycle} />
          ) : (
            <>
              <BackLink parent="EveryCycle" />
              <p className="mute">This one is no longer on Every cycle.</p>
            </>
          ))}
        {tab === "SalaryDay" && <SalaryDayPage key={ready.cycle.id} data={ready} actions={salaryDay} />}
        {tab === "Money" && <Money data={ready} />}
        {tab === "Spends" && <SpendsPage data={ready} onOpen={edit} byPot={id === "pots"} />}
        {tab === "Savings" && <SavingsPage data={ready} goals={goals} actions={savings} />}
        {tab === "UseFreeMoney" && (
          <UseFreeMoneyPage key={id ?? "any"} data={ready} start={goal} startCurrency={id} actions={free} />
        )}
        {tab === "SavingsMove" && (
          <SavingsMovePage
            key={id}
            data={ready}
            kind={id === "take_out" ? "take_out" : "put_in"}
            actions={savings}
          />
        )}
        {tab === "Goal" &&
          (!id || goal ? (
            <GoalPage
              key={`${id ?? "new"}/${extra ?? ""}`}
              data={ready}
              editing={goal}
              fitByOn={goal && extra}
              actions={goals}
            />
          ) : (
            <>
              <BackLink parent="Savings" />
              <p className="mute">This goal is no longer here.</p>
            </>
          ))}
        {tab === "GoalSpend" &&
          (goal ? (
            <GoalSpendPage key={goal.id} data={ready} goal={goal} actions={goals} />
          ) : (
            <>
              <BackLink parent="Savings" />
              <p className="mute">This goal is no longer here.</p>
            </>
          ))}
        {tab === "Incomes" && <IncomesPage data={ready} actions={savings} />}
        {tab === "AddIncome" && id === "edit" && !ready.incomes.some((i) => i.id === extra) ? (
          <>
            <BackLink parent="Incomes" />
            <p className="mute">This income is no longer here.</p>
          </>
        ) : (
          tab === "AddIncome" && (
            // "#AddIncome/borrowed", "#AddIncome/paid_back/<person id>" (item 20), "#AddIncome/edit/<income id>" (SAB-112).
            <AddIncomePage
              key={`${id ?? ""}/${extra ?? ""}`}
              data={ready}
              actions={savings}
              people={people}
              kind={id}
              personId={extra}
              editing={
                id === "edit"
                  ? ready.incomes.find((i) => i.id === extra && (i.kind === "extra" || i.kind === "loan"))
                  : undefined
              }
            />
          )
        )}
        {tab === "People" && <PeoplePage data={ready} actions={people} />}
        {tab === "Lend" && <LendPage data={ready} actions={people} />}
        {tab === "Split" && <SplitPage data={ready} actions={split} />}
        {tab === "SplitBill" &&
          (bill ? (
            <SplitBillPage key={bill.id} data={ready} bill={bill} />
          ) : (
            <>
              <BackLink parent="People" />
              <p className="mute">This split is no longer here.</p>
            </>
          ))}
        {tab === "Person" &&
          (person ? (
            <PersonPage
              key={person.id}
              data={ready}
              person={person}
              actions={people}
              deleteIncome={savings.deleteIncome}
            />
          ) : (
            <>
              <BackLink parent="People" />
              <p className="mute">This entry is no longer here.</p>
            </>
          ))}
        {tab === "Card" &&
          (!id || card ? (
            <CardPage
              key={id ?? "new"}
              data={ready}
              editing={card}
              actions={cards}
              bills={commitments}
              onOpenSpend={edit}
            />
          ) : (
            <>
              <BackLink parent="Money" />
              <p className="mute">This card is no longer here.</p>
            </>
          ))}
        {tab === "Places" && (
          <PlacesPage
            data={ready}
            actions={places}
            savings={savings}
            // No place: the balances typed already miss this spend, so it must not come out of one again.
            onAdd={() =>
              setSheet({
                today: todayIn(ready.settings.homeTimeZone, Date.now()),
                prefill: { placeId: null },
              })
            }
          />
        )}
        {tab === "Place" &&
          (!id || place ? (
            <PlacePage key={id ?? "new"} data={ready} editing={place} actions={places} />
          ) : (
            <>
              <BackLink parent="Places" />
              <p className="mute">This place is no longer here.</p>
            </>
          ))}
        {tab === "Instalments" &&
          (!id || plan ? (
            <PlanPage key={id ?? "new"} data={ready} editing={plan} actions={plans} />
          ) : (
            <>
              <BackLink parent="Money" />
              <p className="mute">This plan is no longer here.</p>
            </>
          ))}
        {tab === "ChangeDollars" && (
          <ChangeDollarsPage
            key={`${id ?? "new"} ${toldChange ? "told" : ""}`}
            data={ready}
            actions={conversions}
            onRate={reload}
            missed={id === "gap"}
            told={toldChange ?? undefined}
          />
        )}
        {tab === "Settings" && (
          <Settings userId={userId} settings={ready.settings} onChanged={reload} onSignedOut={onSignedOut} />
        )}
        {tab === "Past" && <PastList data={ready} />}
        {tab === "PastCycle" && id && <PastCyclePage key={id} data={ready} id={id} />}
        {tab === "DayCheck" && <DayCheckPage data={ready} day={id} />}
      </>
    );
  };
  const toast = toaster.toast;
  return (
    <>
      <main className={isPage ? "with-tabs page" : "with-tabs"}>
        <UpdateBar />
        {(stale || waiting(unsent.state).length > 0) && (
          <OfflineBar
            stale={stale}
            unsent={waiting(unsent.state).length}
            signIn={unsent.state.signIn}
            onRetry={reload}
          />
        )}
        <Guard retryOn={served} fallback={(retry) => <BrokenScreen retry={retry} />}>
          <Drawn draw={screen} />
        </Guard>
      </main>
      <nav className="tabs" aria-label="Main" hidden={isPage}>
        {tabs.map((t) => (
          <a key={t} href={`#${t}`} aria-current={t === tab ? "page" : undefined}>
            <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d={tabIcons[t]} />
            </svg>
            {t}
          </a>
        ))}
      </nav>
      {sheet && (
        <Guard fallback={() => <BrokenSheet onClose={() => setSheet(null)} />}>
          <SpendSheet
            data={ready}
            today={sheet.today}
            editing={sheet.editing}
            prefill={sheet.prefill}
            actions={spends}
            offline={offline}
            onTell={() => {
              // Cards wait already: those come back, not an empty box.
              if (away) setAway({ ...away, left: true });
              else setTell({ today: sheet.today });
              setSheet(null);
            }}
            // Waiting cards wait for the split page too.
            onSplit={() => setAway((a) => a && { ...a, page: "Split", from: screenKey() })}
            onClose={() => {
              setSheet(null);
              if (sheet.prefill?.id) void bank.reload();
            }}
          />
        </Guard>
      )}
      {tell && (
        <Guard fallback={() => <BrokenSheet onClose={() => setTell(null)} />}>
          <TellIt
            data={ready}
            today={tell.today}
            actions={{ spends, commitments, savings, people, places, pots, together: toaster.together }}
            helper={helper}
            ask={tell.ask}
            kept={tell.kept}
            onSpendForm={(prefill, kept) => {
              setSheet({ today: tell.today, prefill });
              if (kept) leaveTell(kept);
              else if (prefill.id && prefill.askId) setFinishing({ id: prefill.id, askId: prefill.askId });
              setTell(null);
            }}
            onSpend={(editing, kept) => {
              setSheet({ today: tell.today, editing });
              if (kept) leaveTell(kept);
              setTell(null);
            }}
            onPage={(page, kept) => {
              const from = screenKey();
              window.location.hash = page;
              if (kept) leaveTell(kept, from);
              setTell(null);
            }}
            onClose={() => setTell(null)}
          />
        </Guard>
      )}
      {toast && (
        <ToastView
          toast={toast}
          page={[tab, id, extra].join("/")}
          onUndo={toaster.undo}
          onReport={() => {
            openFeedback("toast");
            toaster.dismiss();
          }}
        />
      )}
      <Guard
        fallback={(retry) => (
          <BrokenSheet
            onClose={() => {
              keepAsIs();
              retry();
            }}
          />
        )}
      >
        <GoalsKept />
      </Guard>
      <Guard fallback={(retry) => <BrokenSheet onClose={retry} feedback={false} />}>
        <FeedbackHost
          today={served ?? null}
          unsent={waiting(unsent.state).length}
          onSent={() => toaster.say("Thanks, saved")}
        />
      </Guard>
    </>
  );
}
