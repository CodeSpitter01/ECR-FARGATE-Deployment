# Wager — Stake-Style Originals Simulator (Go + HTML5 Canvas Physics)

A full-stack **virtual play-money** Stake-inspired casino simulator built with a **zero-dependency Go backend** (`net/http`, `embed.FS`, PBKDF2-SHA256 auth, HMAC-SHA256 provably fair RNG, real-time SSE feeds) and an interactive HTML5 Canvas frontend with physics, Web Audio SFX, and Stake's signature dark palette.

## Features
- **5 Wager Originals Games** (all 99% RTP / 1% house edge):
  - **Mines** — 5×5 grid, 1–24 mines, random pick, mid-round persistence across refresh, Stake `0.99 / (C(25-m, k) / C(25, k))` multipliers.
  - **Dice** — Roll Over / Roll Under slider (2.00–98.00) with coupled Multiplier, Win Chance & Target inputs.
  - **Limbo** — Kinetic starfield Canvas + odometer roll animation, target `1.01×` to `1,000,000×`.
  - **Plinko** — HiDPI 2D Canvas peg physics (gravity, parabolic ricochet bounces, peg glow ripples, multi-ball simultaneous drops, damped spring bucket compression, sparks, Auto-Drop & Spacebar hotkey) using Stake's verified payout tables across **8–16 rows** and **Low / Medium / High** risk.
  - **Crash** — Live server-driven multiplayer round loop (`BETTING` → `RUNNING` → `CRASHED`) streamed over SSE, smooth 60fps curve interpolation, tangent-rotated rocket, floating bot cashout tags, explosion VFX, and manual/auto cashout.
- **Front 5-Card Selector**: Hover lift/glow/shine sweep + springy click "tweak & get big" selection pop before launching into the game.
- **Accounts & Persistence**: Create an ID / Sign In (PBKDF2-SHA256 hashed passwords + persistent sessions). Saves wallet balance, games played, wins, losses, pushes, per-game stats, and last 500 bets in `data/store.json`. New IDs start with **$100.00**.
- **Timed Free Wallet Recharges**: Independent **$10**, **$50**, and **$100** buttons — each with its own **server-authoritative 10:00 countdown timer**.
- **3 Predefined Quick-Bet Chips + Custom Input** in every game (plus `½`, `2×`, `Max` helpers):
  - Mines: `$1 / $5 / $25`
  - Dice: `$1 / $10 / $50`
  - Limbo: `$0.50 / $5 / $25`
  - Plinko: `$1 / $5 / $10`
  - Crash: `$2 / $10 / $50`
- **Live Hypothetical Bet Feed**: Server-Sent Events stream random usernames and wagers (`All Bets`, `High Rollers`, `My Bets`) alongside your own real completed bets.
- **Provably Fair Modal**: Inspect your active SHA-256 `server_seed_hash`, editable `client_seed`, `nonce`, and rotate seeds anytime to reveal the previous server seed.

## Run Locally
Requires **Go 1.21+** (zero external dependencies, no `go get` needed):

```bash
cd stake-clone
go run .
```

Open **http://localhost:8080** in your browser.

Session cookies use the `Secure` attribute for HTTPS requests and when a TLS-terminating proxy sets `X-Forwarded-Proto: https`. The documented localhost HTTP flow remains compatible.

To run on a custom port or store file:
```bash
PORT=9000 DATA_PATH=./my-data/store.json go run .
```

To compile a standalone single binary (frontend embedded via `embed.FS`):
```bash
go build -o wager-server .
./wager-server
```

## Notes
- Virtual play money only — no real funds or payment rails.
- Change starter balance in `store.go` (`initialBalanceCents = 10000` → `$100.00`).
