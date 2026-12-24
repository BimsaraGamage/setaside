import { useEffect, useState } from "react";
import { authClient } from "./auth";
import { turnOffPushEverywhere, turnOffPushHere } from "./push";

const dateFmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });

/** Settings → Sign-in (spec 10): passkeys + Add, Google backup, Sign out, Sign out everywhere. */
export function SignInSettings({ onSignedOut }: { onSignedOut: () => void }) {
  const passkeys = authClient.useListPasskeys();
  const [google, setGoogle] = useState<boolean | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    authClient
      .listAccounts()
      .then((r) => setGoogle(Boolean(r.data?.some((a) => a.providerId === "google"))))
      .catch(() => setGoogle(false));
  }, []);

  async function addPasskey() {
    setNote(null);
    const res = await authClient.passkey.addPasskey({ name: deviceName() });
    setNote(res?.error ? "Passkey not added." : "Passkey added.");
  }

  async function signOut() {
    // This device's phone alerts go off, so the next person to sign in here starts clean (item 26).
    await turnOffPushHere();
    await authClient.signOut();
    onSignedOut();
  }

  async function signOutEverywhere() {
    // Every device's phone alerts go off with every sign-in (item 26).
    await turnOffPushEverywhere();
    await authClient.revokeSessions();
    onSignedOut();
  }

  return (
    <section className="card topped leaf" aria-labelledby="sign-in-heading">
      <h3 id="sign-in-heading">Sign-in</h3>
      <div className="li">
        <div className="grow">
          Passkeys
          <div className="tiny mute">
            {passkeys.isPending
              ? "…"
              : passkeys.data?.length
                ? passkeys.data
                    .map((p) => `${p.name ?? "Passkey"} · added ${dateFmt.format(new Date(p.createdAt))}`)
                    .join(", ")
                : "None yet: add one for quick sign-in"}
          </div>
        </div>
        <button type="button" className="btn ghost" onClick={addPasskey}>
          + Add
        </button>
      </div>
      <div className="li">
        <div className="grow">
          Google
          <div className="tiny mute">Backup sign-in</div>
        </div>
        <span className="small">{google === null ? "…" : google ? "linked" : "not linked"}</span>
      </div>
      <button type="button" className="li tap" onClick={signOut}>
        Sign out
      </button>
      <button type="button" className="li tap" onClick={signOutEverywhere}>
        Sign out everywhere
      </button>
      {note && (
        <p className="tiny mute" role="status">
          {note}
        </p>
      )}
    </section>
  );
}

function deviceName(): string {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  if (/Android/.test(ua)) return "Android phone";
  if (/Mac/.test(ua)) return "Mac";
  if (/Windows/.test(ua)) return "Windows PC";
  return "This device";
}
