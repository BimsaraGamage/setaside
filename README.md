# Setaside

After every salary, Setaside sets aside the **commitments** of the pay cycle and shows the **free money** left, a **daily allowance** for everyday spending, and whether the money will last to the next salary. Mobile-first web app, runs on Cloudflare's free plan, costs nothing to run.

Status: v0.1: all 29 backlog items built. Rules: [docs/spec.md](docs/spec.md). Build order: [docs/backlog.md](docs/backlog.md). Words: [GLOSSARY.md](GLOSSARY.md). Decisions: [docs/adr/](docs/adr/).

## Run it locally

Needs Node 24 (`nvm use`). No Cloudflare account needed.

```sh
npm ci
npx playwright install chromium webkit   # once, for browser journeys
npm run db:migrate:local                  # local D1 database
npm run dev                               # http://localhost:5173
```

Sign in with **Sign in as demo user**: it exists only in local development (and tests), never in the live build; CI checks the build for it. Passkeys also work on `localhost`. No Google setup or `.dev.vars` is needed; the "Missing required secrets" warning is expected locally. To try Google sign-in locally, see `.dev.vars.example`.

| Command                           | What it does                                                           |
| --------------------------------- | ---------------------------------------------------------------------- |
| `npm run lint` / `npm run format` | Biome check / fix                                                      |
| `npm run typecheck`               | TypeScript, all projects                                               |
| `npm run test:money`              | money-rule tests (plain Node)                                          |
| `npm run test:server`             | API tests on a local D1 in the Workers runtime                         |
| `npm run e2e`                     | Playwright journeys, Chromium + WebKit at phone size                   |
| `npm run db:generate`             | new SQL migration from `src/worker/db/schema.ts` (additive only)       |
| `npm run types`                   | regenerate `worker-configuration.d.ts` after changing `wrangler.jsonc` |

## Layout

- `src/client/`: React screens (single-page app, static assets)
- `src/worker/`: one Worker, thin Hono JSON API under `/api`; Hono RPC types shared with the screens
  - `auth/`: Better Auth (passkey + Google, allowed-email list), demo sign-in for local use
  - `user-check.ts`: the one shared user check every private route runs behind; `test/server/second-user.test.ts` fails if a route has no probe
- `src/money/`: money rules, pure TypeScript, run on the phone and checked on the server
- `migrations/`: D1 SQL migrations (drizzle-kit)
- `test/money`, `test/server`, `e2e/`: tests

## Feedback

`npm run feedback` reads what people sent from the app (see [docs/spec.md](docs/spec.md), "Feedback"). The **feedback job**
(`npm run feedback:auto`, `scripts/feedback-auto.mjs`) can also handle new feedback by itself: it sorts each one with a
read-only Claude run, answers the sender in the app, charts a ticket on the maintainer's planning map, and for a small fix
builds it on a pushed `fb/<id>` branch (tests first, all checks green). It never opens a PR, merges, deploys or releases.

- **Off by default**: it does nothing unless `SETASIDE_MAP` names the planning map folder.
- **Waits for a Cloudflare token**: with no `CLOUDFLARE_API_TOKEN` and no wrangler login it can use without a prompt,
  each pass skips quietly (exit 0, one line a day: `Off: no Cloudflare token for wrangler`) until one is set.
- **Kept apart**: feedback text is untrusted. The AI works on copies outside the home folder and can't read
  home, so it never sees a login or key. Code it wrote runs only in a [bubblewrap](https://github.com/containers/bubblewrap)
  sandbox (`scripts/feedback-check.mjs`: no network, no home). A fix may change only `src/`, `test/` and `e2e/`.
- **Timer** (the maintainer's laptop): `~/.config/systemd/user/setaside-feedback.timer`, every 5 minutes.
  Turn it on: `systemctl --user enable --now setaside-feedback.timer`.
  Turn it off: `systemctl --user disable --now setaside-feedback.timer`.
  What it did: `journalctl --user -u setaside-feedback`; each Claude run's cost:
  `~/.local/state/setaside-feedback/runs.jsonl`.

## Laptop helper

When Tell it can't read a sentence, a service on the owner's own computer can read it with Claude, on the Claude plan
signed in there ([ADR 0009](docs/adr/0009-laptop-helper-asks.md)). Only an account with a helper key has it; the app
still never saves without a tap.

1. Make the key: `npm run helper-key -- --email <address> --out ~/.config/setaside/helper-key`.
2. Run it: `npm run helper`. It uses the app at `APP_URL` in `wrangler.jsonc`; for another one set `SETASIDE_URL`.

- **Always on** (the maintainer's laptop): `~/.config/systemd/user/setaside-helper.service`, from boot, back after a crash.
  Turn it off: `systemctl --user disable --now setaside-helper`. What it did, never what was said:
  `journalctl --user -u setaside-helper`.
- **Try the reading** on 42 made-up messages, on the real Claude: `npm run helper:try`, or some of them:
  `npm run helper:try -- "two in one"`.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md). Security problems: [SECURITY.md](SECURITY.md), reported privately.

## Self-hosting

See [docs/self-hosting.md](docs/self-hosting.md).

## Licence

[MIT](LICENSE)
