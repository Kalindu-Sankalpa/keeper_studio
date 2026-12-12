# Project Plan: Custom Beekeeper Studio Clone for Ubuntu (`.deb`)

## Goal Description
Build a clean-room, native Linux desktop SQL client and database manager—tentatively named **Keeper Studio** (`keeper-studio`)—reproducing the clean UI layout, keyboard-first ergonomics, and core workflows of **Beekeeper Studio**, compiled and packaged as a native Ubuntu `amd64` `.deb` installer.

The project will be created in `/home/kalindu-sankalpa/.gemini/antigravity/scratch/keeper-studio` using **Electron**, **TypeScript**, **Vue 3**, **Vite**, **CodeMirror 6**, and **Tabulator**, targeting **Ubuntu 26.04 LTS (`amd64`)** (verified host environment: Node.js `v22.22.1`, npm `9.2.0`, `dpkg-deb 1.23.7`, `g++`, `make`, `python3`, `fakeroot`).

---

## User Review Required

> [!IMPORTANT]
> **Project Identity & Naming**: The plan uses **`Keeper Studio`** (`keeper-studio`, binary `/opt/Keeper Studio/keeper-studio`, appId `com.custom.keeperstudio`) as a clean-room name so it does not collide with an upstream Beekeeper Studio installation if both are installed. Let me know if you prefer a different application name, icon style, or package name before execution begins.

> [!WARNING]
> **Ubuntu 24.04 / 26.04 Electron AppArmor Sandbox**: Newer Ubuntu releases restrict unprivileged user namespaces via AppArmor (`kernel.apparmor_restrict_unprivileged_userns = 1`), which can cause Electron `.deb` apps installed outside snap/flatpak to fail on launch unless `chrome-sandbox` has `4755` root permissions or a post-install AppArmor profile is registered. The `.deb` packaging configuration will include a `postinst` script setting up the AppArmor profile / sandbox permissions cleanly so the installed app launches from both the Ubuntu App Launcher and terminal with zero flags.

---

## Architecture Overview

```mermaid
flowchart TB
    subgraph Renderer["Renderer Process (Sandbox + Context Isolation)"]
        UI["Vue 3 + Pinia Workspace UI"]
        CM["CodeMirror 6 SQL Editor"]
        TAB["Tabulator Virtualized Data Grid"]
        IPC_R["Typed preload bridge (window.studioApi)"]
        UI --> CM
        UI --> TAB
        UI --> IPC_R
    end

    subgraph Main["Electron Main Process (Node.js 22)"]
        IPC_M["IPC Router & Cancellation Registry"]
        STORE["Local Metadata Store (better-sqlite3 + safeStorage)"]
        SSH["SSH Tunnel Manager (ssh2 local port forwarding)"]
        IO["Streaming Import / Export (CSV, JSON, SQL, MD)"]
        subgraph Drivers["Database Adapter Layer"]
            IFACE["DatabaseAdapter Interface"]
            PG["PostgresAdapter (pg + pg-query-stream)"]
            MY["MySqlAdapter (mysql2/promise)"]
            SQ["SqliteAdapter (better-sqlite3)"]
            IFACE --> PG
            IFACE --> MY
            IFACE --> SQ
        end
        IPC_M --> STORE
        IPC_M --> SSH
        IPC_M --> IO
        IPC_M --> IFACE
    end

    IPC_R <-->|Structured Clone IPC| IPC_M
    SSH -->|127.0.0.1:ephemeralPort| Drivers
```

### Technology Stack
| Layer | Choice | Rationale |
| :--- | :--- | :--- |
| **Desktop Shell** | Electron 35+ & TypeScript | Native Linux `.deb` support, direct Node.js driver access, OS keyring integration (`safeStorage`). |
| **Frontend UI** | Vue 3 (Composition API) + Pinia + Vite | Matches Beekeeper Studio's snappy reactivity, clean single-file components, and fast HMR. |
| **SQL Editor** | CodeMirror 6 (`@codemirror/lang-sql`, `@codemirror/autocomplete`) | Dialect-aware highlighting (`PostgreSQL`, `MySQL`, `SQLite`), schema-aware table/column completion, multi-cursor editing. |
| **Data Grid** | Tabulator (`tabulator-tables`) | Virtualized scrolling for 100k+ cells, frozen columns, column resizing, inline cell editors, keyboard cell navigation. |
| **Drivers (v1.0)** | `pg`, `mysql2`, `better-sqlite3` | Battle-tested drivers with streaming, prepared statements, SSL/TLS, and cancellation support. |
| **SSH Tunnels** | `ssh2` | Pure JS/optional native crypto tunneling supporting password, private key (`ed25519`/`rsa`), passphrase, and `SSH_AUTH_SOCK` agent. |
| **Local Storage** | `better-sqlite3` + Electron `safeStorage` | Stores saved connections, folders, history, and saved queries locally; passwords/keys encrypted via GNOME Keyring / KWallet (`libsecret`). |
| **Packaging** | `electron-builder` (`deb` target for `x64`) | Produces installable `.deb` with `.desktop` entry, icons, and `.sqlite`/`.db` MIME associations. |

---

## UI Layout & Feature Parity Matrix

The UI reproduces Beekeeper Studio's signature 5-zone workspace, warm amber/gold accent (`#ffd166`) over dark charcoal (`#1e1e1e` / `#252526`), plus a matching Light Theme:

1. **Title / Connection Header Bar**
   - Color-coded active connection pill (e.g., Red for Production, Green for Local, Blue for Staging)
   - Read-Only mode indicator & toggle
   - Command Palette trigger (`Ctrl+P` / `Ctrl+Shift+P`) & Theme switcher
2. **Left Collapsible Sidebar**
   - **Disconnected State (Connection Manager)**:
     - Saved connections grouped by folders/tags, Recent connections list
     - One-click **Import from URL** (`postgres://`, `mysql://`, `sqlite://`)
     - Tabbed connection form: General, SSL/TLS (CA/Cert/Key + Reject Unauthorized), SSH Tunnel (Host/Port/User/Key/Passphrase/Agent), Connection Color Label
     - **Test Connection** & **Save** / **Connect** actions
   - **Connected State (Schema Explorer)**:
     - Database switcher dropdown (PostgreSQL / MySQL)
     - Global quick filter (`Ctrl+K`) filtering tables, views, routines, and columns
     - Expandable tree: **Tables**, **Views**, **Routines** → expandable **Columns** with data-type badges and `PK` / `FK` icons
     - Bottom rail switcher: **Database** | **Saved Queries** | **Query History**
3. **Multi-Tab Workspace**
   - Reorderable tabs for **SQL Query Tabs** (dirty dot indicator, close, duplicate, close others) and **Table Tabs** (Data View & Structure View)
   - Quick `+` new query tab (`Ctrl+T`) and welcome/shortcuts screen when no tabs are open
4. **Main Workspace Views**
   - **SQL Query Editor + Results Pane** (resizable vertical split):
     - CodeMirror 6 editor with schema-aware autocomplete, SQL formatting (`sql-formatter`), multi-statement support, **Run All** (`Ctrl+Enter`) vs **Run Current Statement** (`Ctrl+Shift+Enter`), **Cancel Running Query**, and **Save Query** (`Ctrl+S`)
     - Parameterized query prompt modal (`:param`, `$1`) before execution
     - Multi-result-set sub-tabs, execution time (`ms`), row count, Tabulator grid with cell copy/copy row as JSON/SQL, and **Export Results**
   - **Table Data Browser & Inline Editor**:
     - Filter bar supporting **Visual Filter** (`column`, `=`, `!=`, `LIKE`, `IN`, `IS NULL`) and **Raw SQL `WHERE`** mode
     - Server-side pagination (`LIMIT` / `OFFSET` + page size selector + optional `COUNT(*)`) & server-side `ORDER BY`
     - Inline cell editing (click/double-click, `NULL` toggle, type-aware input), **Add Row**, **Delete Selected Rows**
     - **Pending Changes Staging Bar**: Highlights modified/inserted/deleted cells, shows count (`3 updates, 1 insert`), offers **Preview SQL** modal and transactional **Apply** / **Discard**
   - **Table Structure View**:
     - Inspects Columns (name, type, nullable, default, PK), Indexes, Foreign Keys, and Triggers
5. **Import / Export & Utilities**
   - Streaming **Export** (Table or Query Result) → **CSV**, **JSON** (array or NDJSON), **SQL `INSERT`**, **Markdown**
   - **Import** (CSV / JSON → Target Table) with column mapping preview and batched transactional inserts
   - **Status Bar**: Connection info, active DB, selection count, query runtime, shortcut cheat-sheet modal (`?`)

---

## Proposed Project Structure

All new files will live under `/home/kalindu-sankalpa/.gemini/antigravity/scratch/keeper-studio/`:

```text
keeper-studio/
├── package.json
├── electron-builder.yml
├── tsconfig.json
├── tsconfig.node.json
├── vite.config.ts
├── build/
│   ├── icon.svg
│   ├── icons/                      # 16x16 .. 512x512 PNG icons for .deb hicolor theme
│   ├── linux/
│   │   ├── postinst.sh             # Ubuntu AppArmor/chrome-sandbox & MIME database update
│   │   └── postrm.sh               # Clean uninstall hook
│   └── mime-types.xml              # .sqlite / .db desktop MIME association
├── electron/
│   ├── main/
│   │   ├── index.ts                # App lifecycle, single-instance lock, CLI file-open argv
│   │   ├── window.ts               # BrowserWindow creation, state persistence
│   │   ├── ipc/
│   │   │   ├── registerHandlers.ts # Typed IPC channels for connections, queries, files
│   │   │   └── channels.ts         # Shared IPC channel constants
│   │   ├── security/
│   │   │   └── secretVault.ts      # Electron safeStorage encryption wrapper
│   │   ├── storage/
│   │   │   ├── localDb.ts          # better-sqlite3 schema for connections, history, queries
│   │   │   └── migrations.ts       # Versioned local SQLite migrations
│   │   ├── tunnel/
│   │   │   └── sshTunnelManager.ts # ssh2 local TCP forwarder & lifecycle manager
│   │   ├── db/
│   │   │   ├── types.ts            # DatabaseAdapter, ConnectionConfig, QueryResult, Mutation
│   │   │   ├── connectionPool.ts   # Active session & query cancellation registry
│   │   │   ├── dialectSql.ts       # Safe identifier quoting & parameterized CRUD builder
│   │   │   ├── postgresAdapter.ts  # PostgreSQL driver + streaming + introspection
│   │   │   ├── mysqlAdapter.ts     # MySQL / MariaDB driver + streaming + introspection
│   │   │   └── sqliteAdapter.ts    # SQLite driver + pragma introspection
│   │   └── io/
│   │       ├── exporter.ts         # Streaming CSV / JSON / SQL / Markdown exporter
│   │       └── importer.ts         # Streaming CSV / JSON table importer
│   └── preload/
│       └── index.ts                # contextBridge exposing typed window.studioApi
├── src/                            # Vue 3 + TypeScript Renderer
│   ├── main.ts
│   ├── App.vue
│   ├── styles/
│   │   ├── tokens.css              # Beekeeper-inspired dark/light CSS variables
│   │   ├── base.css
│   │   └── tabulator-theme.css     # Custom Tabulator dark/light overrides
│   ├── stores/
│   │   ├── connections.ts          # Saved connections, folders, active session state
│   │   ├── schema.ts               # Tables, columns, views, routines cache
│   │   ├── tabs.ts                 # Multi-tab manager (query tabs + table tabs)
│   │   ├── queries.ts              # Saved queries & execution history
│   │   └── settings.ts             # Theme, font size, page size, keybindings
│   ├── components/
│   │   ├── layout/
│   │   │   ├── AppShell.vue
│   │   │   ├── TitleBar.vue
│   │   │   ├── StatusBar.vue
│   │   │   └── CommandPalette.vue
│   │   ├── connection/
│   │   │   ├── ConnectionManager.vue
│   │   │   ├── ConnectionForm.vue
│   │   │   └── UrlImportModal.vue
│   │   ├── sidebar/
│   │   │   ├── EntitySidebar.vue
│   │   │   ├── SavedQueriesList.vue
│   │   │   └── QueryHistoryList.vue
│   │   ├── workspace/
│   │   │   ├── TabBar.vue
│   │   │   ├── QueryTab.vue
│   │   │   ├── SqlEditor.vue       # CodeMirror 6 wrapper with schema completion
│   │   │   ├── ResultsGrid.vue     # Tabulator read-only results grid
│   │   │   ├── TableDataTab.vue    # Filter bar, pagination, inline edit staging
│   │   │   ├── TableStructureTab.vue
│   │   │   └── MutationPreviewModal.vue
│   │   └── io/
│   │       ├── ExportModal.vue
│   │       └── ImportModal.vue
│   └── utils/
│       ├── connectionUrl.ts        # Parse postgres://, mysql://, sqlite:// URIs
│       ├── sqlSplit.ts             # Dialect-aware multi-statement splitter
│       └── formatters.ts
└── tests/
    ├── unit/
    │   ├── connectionUrl.test.ts
    │   ├── dialectSql.test.ts
    │   ├── sqlSplit.test.ts
    │   └── sqliteAdapter.test.ts
    └── e2e/
        └── appLaunch.spec.ts       # Playwright + Electron smoke test
```

---

## Detailed Component Design

### 1. Unified `DatabaseAdapter` & Safe Dialect SQL (`electron/main/db/`)
All three v1.0 engines implement one strict interface so the UI and IPC layer remain engine-agnostic:

#### [NEW] `electron/main/db/types.ts`
```ts
export type EngineType = 'postgres' | 'mysql' | 'sqlite';

export interface SshConfig {
  enabled: boolean;
  host: string;
  port: number;
  username: string;
  authMethod: 'password' | 'privateKey' | 'agent';
  password?: string;
  privateKeyPath?: string;
  passphrase?: string;
}

export interface SslConfig {
  enabled: boolean;
  rejectUnauthorized: boolean;
  caPath?: string;
  certPath?: string;
  keyPath?: string;
}

export interface ConnectionConfig {
  id: string;
  name: string;
  engine: EngineType;
  host?: string;
  port?: number;
  database: string;
  username?: string;
  password?: string;
  filePath?: string;        // For SQLite
  readOnly?: boolean;
  colorTag?: string;
  ssl?: SslConfig;
  ssh?: SshConfig;
}

export interface TableMutation {
  type: 'insert' | 'update' | 'delete';
  schema?: string;
  table: string;
  primaryKeys: Record<string, unknown>;
  changes?: Record<string, unknown>;
}

export interface DatabaseAdapter {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  testConnection(): Promise<{ version: string; latencyMs: number }>;
  listDatabases(): Promise<string[]>;
  listEntities(database?: string): Promise<DatabaseEntity[]>;
  getTableColumns(table: string, schema?: string): Promise<ColumnInfo[]>;
  getTableStructure(table: string, schema?: string): Promise<TableStructure>;
  executeQuery(queryId: string, sql: string, params?: unknown[]): Promise<QueryResultSet[]>;
  cancelQuery(queryId: string): Promise<boolean>;
  getTableData(req: TableDataRequest): Promise<TableDataResponse>;
  applyMutations(mutations: TableMutation[], previewOnly?: boolean): Promise<{ sql: string[]; affectedRows: number }>;
}
```

#### [NEW] `electron/main/db/dialectSql.ts`
- Handles safe identifier escaping (`"col"` for Postgres/SQLite, `` `col` `` for MySQL) so inline table edits and visual filters can **never** inject raw identifiers.
- Generates dialect-specific parameterized `INSERT`, `UPDATE`, and `DELETE` SQL for both **Preview SQL** (formatted display) and **Transactional Execution** (`BEGIN` → execute statements → `COMMIT` / `ROLLBACK` on error).

---

### 2. SSH Tunneling & Encrypted Secret Vault (`electron/main/tunnel/` & `security/`)
- **`SshTunnelManager`**: Uses `ssh2` to open a `net.createServer()` bound strictly to `127.0.0.1:0` (OS-assigned ephemeral port). Incoming TCP sockets are piped to `sshClient.forwardOut('127.0.0.1', localPort, dbHost, dbPort)`. Tunnel listeners are bound to the session ID and torn down on disconnect or `app.on('will-quit')`.
- **`SecretVault`**: Wraps Electron's `safeStorage.encryptString()` / `decryptString()`. On Ubuntu (`libsecret-1-0`), secrets are encrypted via the user's GNOME Keyring / KWallet and stored as base64 blobs in the local `better-sqlite3` database (`~/.config/Keeper Studio/studio.db`). If `safeStorage.isEncryptionAvailable()` returns `false` (e.g., headless CI), it falls back cleanly with an explicit user warning rather than crashing.

---

### 3. Renderer UI & Beekeeper-Grade UX (`src/`)
- **Theme System (`src/styles/tokens.css`)**:
  - Uses CSS custom properties (`--bg-app`, `--bg-sidebar`, `--bg-editor`, `--accent-primary: #ffd166`, `--border-subtle`) and `color-scheme: dark light` so dark/light themes switch instantaneously with native scrollbar styling.
  - Accessible dialogs via native HTML `<dialog>` (`showModal()`), keyboard-trapped Command Palette, and explicit ARIA landmarks.
- **SQL Editor (`src/components/workspace/SqlEditor.vue`)**:
  - CodeMirror 6 configured with `@codemirror/lang-sql` (`PostgreSQL`, `MySQL`, `StandardSQL` dialects).
  - Dynamically injects the active connection's `schema` object (`{ tableName: ['col1', 'col2'] }`) into the CodeMirror `sql()` schema config whenever the user switches databases or refreshes the sidebar.
  - Includes a cursor-aware statement detector (`src/utils/sqlSplit.ts`) so `Ctrl+Shift+Enter` runs only the SQL statement under the cursor while `Ctrl+Enter` runs the full tab or current selection.
- **Table Data Grid (`src/components/workspace/TableDataTab.vue`)**:
  - Built on **Tabulator** with virtual DOM rendering (`renderVertical: "virtual"`, `renderHorizontal: "virtual"`).
  - Double-clicking a cell or pressing `Enter` enters inline edit mode; `Ctrl+Shift+N` sets a cell to explicit SQL `NULL` (rendered as an italic muted `NULL` pill).
  - Pending changes are tracked in a Pinia per-tab map (`Map<rowKey, PendingRowChange>`), enabling cell-level visual dirty indicators, **Preview SQL** diff inspection, and single-transaction commit.

---

### 4. Ubuntu `.deb` Packaging (`electron-builder.yml` & `build/`)
```yaml
# electron-builder.yml
appId: com.custom.keeperstudio
productName: Keeper Studio
executableName: keeper-studio
artifactName: keeper-studio_${version}_${arch}.${ext}
asar: true
asarUnpack:
  - "**/*.node"
directories:
  buildResources: build
  output: dist
files:
  - dist-electron/**/*
  - dist-renderer/**/*
  - package.json
linux:
  target:
    - target: deb
      arch:
        - x64
  category: Development
  icon: build/icons
  mimeTypes:
    - application/x-sqlite3
    - application/vnd.sqlite3
  desktop:
    Name: Keeper Studio
    Comment: Modern SQL Editor & Database Manager
    Categories: Development;Database;
    StartupWMClass: keeper-studio
deb:
  packageCategory: devel
  priority: optional
  afterInstall: build/linux/postinst.sh
  afterRemove: build/linux/postrm.sh
  depends:
    - libgtk-3-0
    - libnotify4
    - libnss3
    - libxss1
    - libxtst6
    - xdg-utils
    - libatspi2.0-0
    - libuuid1
    - libsecret-1-0
```

- `build/linux/postinst.sh` will:
  1. Ensure `chrome-sandbox` permissions (`chown root:root` + `chmod 4755`) and install an AppArmor profile at `/etc/apparmor.d/keeper-studio` (reloading AppArmor if active) so Ubuntu 24.04/26.04 launches Electron smoothly without `--no-sandbox`.
  2. Run `update-desktop-database` and `update-mime-database` so `.sqlite` / `.db` files associate with Keeper Studio immediately after `apt install`.

---

## Phased Execution Roadmap

1. **Phase 1 — Workspace Scaffolding & Build Pipeline**
   - Initialize `/home/kalindu-sankalpa/.gemini/antigravity/scratch/keeper-studio`, install dependencies (`electron`, `vue`, `pinia`, `vite`, `electron-builder`, `better-sqlite3`, `pg`, `mysql2`, `ssh2`, `codemirror`, `tabulator-tables`, `vitest`).
   - Verify Electron + Vite dev mode and a baseline `.deb` smoke build right away to catch any native-module (`better-sqlite3`) ABI rebuild issues early via `@electron/rebuild`.
2. **Phase 2 — Core Database Adapters, SSH Tunnels & Vault**
   - Implement `DatabaseAdapter` for SQLite, PostgreSQL, and MySQL/MariaDB.
   - Implement `SshTunnelManager`, SSL/TLS loading, `SecretVault`, and local SQLite persistence (`connections`, `saved_queries`, `query_history`).
3. **Phase 3 — Beekeeper UI Shell & Connection Manager**
   - Implement dark/light theme tokens, `AppShell`, `ConnectionManager`, `ConnectionForm` (General/SSL/SSH/Color), URL parser, and connected `EntitySidebar` with quick search.
4. **Phase 4 — Multi-Tab Workspace & CodeMirror 6 SQL Editor**
   - Implement `TabBar`, `SqlEditor` with schema-aware autocomplete, `sql-formatter`, multi-statement execution, cancellation, `ResultsGrid`, Saved Queries, and Query History.
5. **Phase 5 — Table Data Browser, Inline Editing & Structure View**
   - Implement `TableDataTab` (visual/SQL filtering, pagination, sorting, inline cell/row mutations, SQL diff preview modal, transactional apply), Row JSON Inspector drawer, and `TableStructureTab`.
6. **Phase 6 — Streaming Import / Export & UX Polish**
   - Implement `ExportModal` (CSV, JSON, SQL `INSERT`, Markdown) and `ImportModal` (CSV/JSON mapping), Command Palette (`Ctrl+P`), and keyboard shortcuts.
7. **Phase 7 — `.deb` Packaging & Full End-to-End Verification**
   - Generate icons, `.desktop` file, `postinst.sh`, build `dist/keeper-studio_1.0.0_amd64.deb`, inspect package metadata, and verify installation & launch on Ubuntu 26.04.

---

## Verification Plan

### Automated Tests
1. **Unit & Adapter Tests (`Vitest`)**:
   - `npm run test` — Tests URL connection string parsing, dialect SQL identifier quoting & mutation SQL generation, multi-statement splitting, and full CRUD / introspection / transaction rollback against an ephemeral SQLite database via `SqliteAdapter`.
   - Integration tests for `PostgresAdapter`, `MySqlAdapter`, and `SshTunnelManager` (run against local/Docker test containers if available, or mocked socket/driver harnesses otherwise).
2. **Type Check & Build Verification**:
   - `npm run typecheck` (`vue-tsc --noEmit` + `tsc -p tsconfig.node.json --noEmit`)
   - `npm run build` (Vite renderer + Main/Preload bundle)
3. **E2E Smoke Test (`Playwright` Electron)**:
   - `npm run test:e2e` — Launches compiled Electron app, opens a sample `.sqlite` database, runs a SQL query, edits a cell inline, previews & applies the `UPDATE`, and exports results to CSV.

### `.deb` Package & Manual Verification on Ubuntu 26.04
1. Build the package: `npm run dist:deb` → produces `dist/keeper-studio_1.0.0_amd64.deb`.
2. Inspect `.deb` integrity & dependencies:
   ```bash
   dpkg-deb --info dist/keeper-studio_1.0.0_amd64.deb
   dpkg-deb --contents dist/keeper-studio_1.0.0_amd64.deb
   ```
3. Install & verify desktop integration:
   ```bash
   sudo apt install ./dist/keeper-studio_1.0.0_amd64.deb
   ```
4. Manual checks after installation:
   - Launch **Keeper Studio** from the Ubuntu Applications launcher (and test opening a `.sqlite` file from the file manager / terminal `keeper-studio /path/to/sample.sqlite`).
   - Verify saved connection passwords persist across app restarts via GNOME Keyring (`safeStorage`).
   - Connect to SQLite, PostgreSQL, and MySQL (including an SSH-tunneled connection if available), edit table rows inline, preview SQL, commit, and verify CSV/JSON/SQL export.
