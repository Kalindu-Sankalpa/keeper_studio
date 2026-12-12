# Keeper Studio

Keeper Studio is a Linux desktop SQL client for SQLite, PostgreSQL, and MySQL/MariaDB.

## Ubuntu installation

Download or build `dist/keeper-studio_1.0.0_amd64.deb`, then run:

```sh
sudo apt install ./dist/keeper-studio_1.0.0_amd64.deb
```

Open Keeper Studio from Applications or run `keeper-studio /path/to/database.sqlite`. The installer registers a desktop entry and an AppArmor profile for the Electron sandbox.

## Build and test

Use Node.js 22.12 or later and npm on Ubuntu amd64.

```sh
npm ci
npm run dev
npm run typecheck
npm test
npm run build
npm run test:e2e
npm run dist:deb
```

The Electron smoke test requires an active desktop display. The builder downloads the Electron runtime and Debian packaging tools on the first build.

Run the remote integration suite after building with `KEEPER_TEST_POSTGRES` and `KEEPER_TEST_MYSQL` set to URLs for disposable test databases. The PostgreSQL URL is also used by the loopback SSH test.

```sh
npm run test:integration
```

## Connections and data

The connection manager accepts URLs and saved profiles. Remote connections can use TLS and SSH forwarding. Use the SHA256 fingerprint from a trusted copy of the SSH server's host key. Keeper Studio stores credentials with Electron safeStorage when the system keyring is available. On systems without a keyring, the profile is saved and credentials can be entered again at connection time.

Query results show up to 10,000 rows per statement. Table exports stream the full table. The table editor stages changes and applies them in a transaction. Updating or deleting existing rows requires a primary key. JSON import accepts an array of row objects.
