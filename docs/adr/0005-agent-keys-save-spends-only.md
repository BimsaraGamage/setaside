# Agent keys: a key that can only save spends

Decided 2026-12-19. The user wants to tell an AI agent (Claude) about a spend in a chat and have it saved in Setaside, without opening the app. Sign-in is passkey or Google only (ADR 0004), and both need a person at a browser, so an agent had no way in.

A user can make an **agent key** in Settings → Agent keys. The agent sends it as `Authorization: Bearer sa_agent_…` to a small agent part of the API (`/api/agent/*`): read the places, pots and cards in use (to pick where a spend came from), add a spend, and record money lent to a person (I lent money, for a spend that someone will pay back), each through the very same route and checks as the app. Nothing else; money borrowed is refused, since it brings in income and a payback. Since 2026-12-20 a key can also send payments it saw (bank messages, purse spends) for the Day check ([ADR 0006](0006-day-check-events-from-agents.md)).

- **Kept apart from sign-in.** The agent part runs behind its own check, which takes a key and never a session; the user check takes a session and never a key. So a key cannot reach any other route, cannot make or remove keys, and is not a sign-in to Better Auth.
- **Only a hash is stored.** The key is 32 random bytes (base64url) after `sa_agent_`, shown once when made. The server keeps its SHA-256 (no slow hashing: the key is random, and the 10 ms CPU limit applies), the user's name for it and its first characters to tell keys apart. Download my data leaves the hash out; Delete account removes the keys with everything else.
- **Scoped to its user** like any signed-in request: the route gets the key's user and `mine()`, and every read and write is scoped to them.
- **Removed at once.** Remove deletes the row; the next request with that key is refused. At most 5 keys per account. Each use sets "last used".

Rejected: Better Auth's API-key or bearer plugins (a bearer session token would open every route), long-lived sessions handed to the agent (same problem), and letting agents change or delete spends or people entries (not needed yet; the user fixes those in the app).

## Consequences

- Whoever holds a key can add spends to the account, so it is kept like a password: in the agent's own secret store, never in a chat or a repo.
- A new agent route goes into `agentRoutes` and gets a probe in the second-user test, like any private route.
