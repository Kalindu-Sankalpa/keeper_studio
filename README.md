<div align="center">
  <img src="build/icon.svg" alt="Keeper Studio Logo" width="72" height="72" />
  <h1>Keeper Studio</h1>
  <p><strong>A fast, Material 3–inspired Linux desktop database workspace for SQLite, PostgreSQL, MySQL/MariaDB, MongoDB, and Redis</strong></p>
  <p>
    <img src="https://img.shields.io/badge/Version-1.7.0-6750A4?style=flat-square" alt="Version 1.7.0" />
    <img src="https://img.shields.io/badge/Platform-Linux%20(Ubuntu%20amd64)-E95420?style=flat-square&logo=ubuntu&logoColor=white" alt="Ubuntu amd64" />
    <img src="https://img.shields.io/badge/Electron-45-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron" />
    <img src="https://img.shields.io/badge/Vue-3%20%2B%20TypeScript-4FC08D?style=flat-square&logo=vuedotjs&logoColor=white" alt="Vue 3 + TypeScript" />
    <img src="https://img.shields.io/badge/License-MIT-222222?style=flat-square" alt="MIT License" />
  </p>
</div>

Keeper Studio brings SQL querying, transactional table editing, schema reverse-engineering, MongoDB document browsing, Redis keyspace inspection, and server diagnostics into a single offline-capable desktop workspace with light and dark themes.

---

## Screenshots

| Connection Manager (Light Theme) | Split SQL Workspace (Dark Theme) |
| :---: | :---: |
| ![Connection Manager](docs/screenshots/connection-manager-light.png) | ![Split SQL Workspace](docs/screenshots/sql-workspace-split-dark.png) |

| Table Data Browser & Editor | Entity Relationship Diagram |
| :---: | :---: |
| ![Table Editor](docs/screenshots/table-editor-dark.png) | ![ER Diagram](docs/screenshots/er-diagram-dark.png) |

---

## Key Features

### Multi-Engine Connectivity & Security
- **5 Engines Supported**: SQLite (including attached databases), PostgreSQL, MySQL/MariaDB, MongoDB (seed host or `mongodb+srv://`), and Redis.
- **Connection Profiles & URL Import**: Save profiles into folders, import connection strings directly, or launch directly with `keeper-studio /path/to/database.sqlite`.
- **Encrypted Credential Storage**: Uses Electron `safeStorage` when the system keyring is available (with on-demand password prompt fallback when no keyring is present).
- **TLS & SSH Tunneling**: Optional TLS verification and SSH port forwarding (with trusted SHA-256 host key fingerprint verification) for PostgreSQL, MySQL/MariaDB, and Redis.
- **Read-Only Session Mode**: Lock any connection into read-only mode from the connection form or top bar.

### Resizable Multi-Pane SQL Workspace
- **Flexible Tiled Layouts**: Switch between single-pane, side-by-side, stacked, or 4-pane grid layouts, drag tabs onto pane edges to create splits, resize dividers with mouse or keyboard arrows, and persist layouts per connection.
- **Smart SQL Editor (CodeMirror 6)**: Schema-aware autocomplete (`Ctrl+Space`) for databases, tables, qualified names, aliases, and columns; syntax highlighting, formatting, find/replace, parameterized query prompts, and `EXPLAIN` plan inspection.
- **SQL File Workflows**: Open (`Ctrl+O`), save (`Ctrl+S`), save as (`Ctrl+Shift+S`), reload from disk, and detect external file changes automatically.
- **Streaming & Export**: Display up to 10,000 rows per statement, run multiple result sets, cancel running queries, or stream massive queries directly to CSV, JSON, NDJSON, SQL, or Markdown files.
- **Saved Queries & History**: Pin, search, and organize queries into folders, and search recent SQL execution history across connections.

### Data Editing, Schema Tools & Database Administration
- **Transactional Table Editor**: Compound filters, raw `WHERE` filtering, pagination, row JSON inspection, staged cell edits with SQL preview and optimistic conflict checking, plus CSV/JSON import.
- **Reverse Engineering & ER Diagrams**: Inspect live schemas or `.keeper-model.json` models, import MySQL `CREATE` scripts, compare SQL schemas with copyable diff reports, and export ER diagrams to PNG.
- **MySQL Workbench-Style Workflows**:
  - **Users & Privileges**: Manage accounts, passwords, locks, global/database/table grants, and MySQL 8+ roles.
  - **Backup & Restore**: Self-contained SQL dumps and restores using local `mysql`/`mysqldump` or `mariadb`/`mariadb-dump` (plus `pg_dump`/`pg_restore` for PostgreSQL and `mongodump`/`mongorestore` for MongoDB).
  - **Server Diagnostics**: Live server counters, active client connections, searchable server variables, and top Performance Schema statement digests.

### NoSQL & Key-Value Tooling
- **MongoDB Browser**: Browse databases and collections, query with Extended JSON filters/sort/projection, run aggregations, inspect estimated query plans and indexes, and insert/edit/delete documents with version checks.
- **Redis Inspector**: Incremental pattern key scanning (`SCAN`), logical database switching, TTL management, typed inspectors (strings, hashes, lists, sets, sorted sets, streams, binary keys), and a JSON-array command console (e.g. `["GET", "session:1"]`).

---

## Architecture Overview

```mermaid
flowchart TB
  Renderer["Vue 3 + Pinia + CodeMirror 6 + Tabulator\n(Renderer Process)"] <-->|Typed IPC Bridge| Main["Electron Main Process\n(electron/)"]
  Main --> SQLite["Node SQLite / File DBs"]
  Main --> PG["pg / pg-query-stream"]
  Main --> MySQL["mysql2"]
  Main --> Mongo["mongodb driver"]
  Main --> Redis["ioredis"]
  Main --> SSH["ssh2 Tunneling & safeStorage Keyring"]
```

---

## Installation (Ubuntu amd64)

Download or build `dist/keeper-studio_1.7.0_amd64.deb`, then install with `apt`:

```sh
sudo apt install ./dist/keeper-studio_1.7.0_amd64.deb
```

Launch **Keeper Studio** from Applications or open a SQLite file directly from the terminal:

```sh
keeper-studio /path/to/database.sqlite
```

> **Note**: The `.deb` installer registers both the desktop entry and an AppArmor profile for the Electron sandbox.

---

## Development, Build & Testing

Requires **Node.js >= 22.12** and **npm** on Ubuntu amd64.

```sh
# 1. Install dependencies
npm ci

# 2. Start Vite + Electron in development mode
npm run dev

# 3. Type-check Vue & Electron main code
npm run typecheck

# 4. Run unit tests (Vitest)
npm test

# 5. Build production bundle
npm run build

# 6. Run Playwright Electron end-to-end tests (requires active desktop display)
npm run test:e2e

# 7. Package Debian .deb installer
npm run dist:deb
```

### Live Database Integration Tests (Optional)
Point environment variables at disposable test databases to run `npm run test:integration`:

```sh
export KEEPER_TEST_POSTGRES="postgresql://..."
export KEEPER_TEST_MYSQL="mysql://..."
export KEEPER_TEST_MYSQL_ADMIN="mysql://..."
export KEEPER_TEST_MONGO="mongodb://..."
export KEEPER_TEST_REDIS="redis://..."
npm run test:integration
```

---

## Project Structure

```text
keeper_studio/
├── electron/          # Electron main process, IPC handlers, DB connectors, SSH & keyring
├── src/               # Vue 3 renderer UI, Pinia store, CodeMirror SQL completion, themes
├── shared/            # Shared TypeScript types and IPC contracts
├── scripts/           # Dev & build orchestration scripts
├── build/             # App icons and Linux packaging assets
└── tests/
    ├── unit/          # Vitest unit tests
    ├── integration/   # Live DB integration suites
    └── e2e/           # Playwright Electron UI & layout specs
```

---

## License

Licensed under the [MIT License](package.json).
