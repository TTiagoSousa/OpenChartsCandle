# CandleDesk

English · [Português](README.pt-PT.md)

**[Download for Windows](https://ttiagosousa.github.io/OpenChartsCandle/candledesk/)**

A charting terminal for Windows, built on the [OpenChartsCandle](../README.md) charts, with its own server to keep everything and a web admin.

- **Desktop app** (Electron):
  - profiles, tabs and up to 8 charts per tab, with 16 layouts, a maximized chart, and the same symbol or timeframe on every chart;
  - a sidebar with watchlists (several, with sections and 5 colours), symbol details, price alerts with Windows notifications, per-symbol notes and a technical screener;
  - global search (Ctrl+K), dark or light theme, Portuguese or English.
- **Server** (NestJS + PostgreSQL): users, devices, each user's workspace and drawings, market sources, encrypted API keys, API status with history, and market data over REST and Server-Sent Events.
- **Admin** (React): see whether the APIs are online, turn sources on and off, manage keys, users and devices.

The app works on its own (local mode: sources run on the computer and keys are encrypted by Windows) or connected to a server. When connected, it uses everything from the server: sources, keys, profiles, indicators and drawings, the same on every computer, and keeps a copy so it opens without a network.

Upcoming features are listed in [docs/ROADMAP.md](docs/ROADMAP.md) (Portuguese).

## Layout

| Folder | What it is |
| --- | --- |
| `packages/shared` | Types, market sources (simulator, Binance…), workspace model. Used by the server and the app. |
| `packages/charts` | Working copy of the library's candlestick terminal (see `UPSTREAM.md`). |
| `apps/server` | API (NestJS 11, Prisma 7, PostgreSQL). |
| `apps/admin` | Web admin (React 19, Vite). |
| `apps/desktop` | Windows app (Electron, React). |
| `deploy/proxmox` | Install and update in a Proxmox LXC container ([README](deploy/proxmox/README.md), Portuguese). |

## Development

Needs Node 22 and PostgreSQL.

```bash
cd candledesk
npm install
npx install-electron                    # the Electron binary (once)

cp apps/server/.env.example apps/server/.env   # then fill in DATABASE_URL, JWT_SECRET, TOKEN_ENCRYPTION_KEY
npm run db:create                       # creates the database if missing
cd apps/server && npx prisma migrate deploy && cd ../..
node deploy/proxmox/create-admin.cjs    # the first administrator (run from apps/server)

npm run dev                             # server on :3400 and admin on :5400
npm run dev:desktop                     # the app
```

Other commands: `npm run typecheck`, `npm test`, `npm run build`, `npm run dist:desktop` (Windows installer in `apps/desktop/release`).

## Installer and automatic updates

- `npm run version:set -- X.Y.Z` bumps every version (server, admin, app).
- After committing and merging to `main`, the tag `candledesk-vX.Y.Z`:
  - updates the server on Proxmox (`deploy/proxmox/update.sh`);
  - makes the `.github/workflows/candledesk-desktop.yml` workflow build the Windows installer and publish it on the `candledesk-vX.Y.Z` release.
- The installed app checks for new versions on start and every 6 hours, on the fixed `candledesk-latest` release (never marked Latest, which belongs to the library). It downloads in the background and installs on restart. **Settings → About** has a manual check.
- **Signing:** the installer is not code-signed. Windows with Smart App Control on blocks it; elsewhere SmartScreen shows a warning.

## Server install

On a Proxmox node, as root:

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/TTiagoSousa/OpenChartsCandle/main/candledesk/deploy/proxmox/ct-create.sh)"
```

## License

`packages/charts` is GPL-3.0-only, like the library. The desktop app bundles that code, so the distributed app is GPL-3.0 as well.
