import { useCallback, useEffect, useState } from "react";
import { api } from "./api";

interface Key {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
}

const dateFmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });

/** At most this many keys (the server checks it too). */
const MAX_KEYS = 5;

/**
 * Settings → Agent keys (ADR 0005, spec 13): a key lets an agent you trust save
 * spends for you, and read your places, pots and cards to pick from. Nothing else.
 * The key shows once when made; Remove stops it at once.
 */
export function AgentKeys() {
  const [keys, setKeys] = useState<Key[] | null>(null);
  const [name, setName] = useState("");
  const [made, setMade] = useState<{ name: string; key: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await api.api["agent-keys"].$get().catch(() => null);
    if (res?.ok) setKeys((await res.json()).keys as unknown as Key[]);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function make() {
    setNote(null);
    setBusy(true);
    const res = await api.api["agent-keys"].$post({ json: { name: name.trim() } }).catch(() => null);
    setBusy(false);
    if (res?.status === 201) {
      const body = (await res.json()) as { name: string; key: string };
      setMade({ name: body.name, key: body.key });
      setName("");
      await load();
    } else if (res?.status === 409) setNote(`You have ${MAX_KEYS} keys. Remove one first.`);
    else setNote("Not made. Check the connection and try again.");
  }

  async function remove(k: Key) {
    setNote(null);
    const res = await api.api["agent-keys"][":id"].$delete({ param: { id: k.id } }).catch(() => null);
    if (res?.ok || res?.status === 404) {
      if (made && k.prefix && made.key.startsWith(k.prefix)) setMade(null);
      await load();
    } else setNote("Not removed. Check the connection and try again.");
  }

  async function copy() {
    if (!made) return;
    const ok = await navigator.clipboard
      ?.writeText(made.key)
      .then(() => true)
      .catch(() => false);
    setNote(ok ? "Copied." : "Not copied: select the key and copy it.");
  }

  return (
    <section className="card topped sun" aria-labelledby="agent-keys-h">
      <h3 id="agent-keys-h">Agent keys</h3>
      <p className="tiny mute">
        A key lets an agent you trust, like Claude, save spends and money you lend to people for you, and send
        the payments it saw (bank messages) for the Day check. It can see your places, pots and cards to pick
        from, and nothing else.
      </p>
      {keys?.map((k) => (
        <div className="li" key={k.id}>
          <div className="grow">
            {k.name}
            <div className="tiny mute">
              {k.prefix}… · made {dateFmt.format(new Date(k.createdAt))} ·{" "}
              {k.lastUsedAt ? `last used ${dateFmt.format(new Date(k.lastUsedAt))}` : "not used yet"}
            </div>
          </div>
          <button type="button" className="btn ghost" onClick={() => remove(k)}>
            Remove
          </button>
        </div>
      ))}
      {made && (
        <div className="field" role="status">
          New key for {made.name}. It shows only now: keep it where your agent can read it.
          <input readOnly aria-label="New agent key" value={made.key} onFocus={(e) => e.target.select()} />
          <div className="row">
            <button type="button" className="btn" onClick={copy}>
              Copy
            </button>
            <button type="button" className="btn ghost" onClick={() => setMade(null)}>
              Done
            </button>
          </div>
        </div>
      )}
      {keys !== null && keys.length < MAX_KEYS && (
        <>
          <label className="field">
            Name for a new key
            <input
              autoComplete="off"
              maxLength={40}
              placeholder="Claude"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <button type="button" className="btn" disabled={busy || name.trim() === ""} onClick={make}>
            + Make a key
          </button>
        </>
      )}
      {note && (
        <p className="tiny mute" role="status">
          {note}
        </p>
      )}
    </section>
  );
}
