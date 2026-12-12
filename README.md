# Keeper Studio

Keeper Studio is a Linux desktop database workspace for SQLite, PostgreSQL, MySQL/MariaDB, MongoDB, and Redis.

## Ubuntu installation

Download or build `dist/keeper-studio_1.7.0_amd64.deb`, then run:

```sh
sudo apt install ./dist/keeper-studio_1.7.0_amd64.deb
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

Run the remote integration suite after building with `KEEPER_TEST_POSTGRES`, `KEEPER_TEST_MYSQL`, `KEEPER_TEST_MONGO`, or `KEEPER_TEST_REDIS` set to URLs for disposable test databases. The PostgreSQL URL is also used by the loopback SSH test. Set `KEEPER_TEST_MYSQL_ADMIN` for disposable MySQL account and backup/restore tests. The MySQL administrator, MongoDB, and Redis URLs also enable their desktop tests.

```sh
npm run test:integration
```

## Connections and data

The connection manager accepts URLs and saved profiles. Remote connections can use TLS. PostgreSQL, MySQL/MariaDB, and Redis also support SSH forwarding. Use the SHA256 fingerprint from a trusted copy of the SSH server's host key. Keeper Studio stores credentials with Electron safeStorage when the system keyring is available. On systems without a keyring, the profile is saved and credentials can be entered again at connection time.

Connect to a server and pick a working database in the **Databases** sidebar. SQL workspaces restore their tabs and layout per database. If a PostgreSQL account can only connect to a specific database, import a connection URL containing its name so Keeper Studio can use it to reach the server. For SQLite, select the database file when connecting.

Open **Manage databases** to create, drop, export, or import a PostgreSQL, MySQL/MariaDB, or MongoDB database. Dropping a database requires typing its name. MongoDB creates the database with its first collection. A Redis server provides numbered logical databases that you can switch between from the sidebar.

Database export and import use locally installed client tools. MySQL uses `mysqldump` and `mysql` for SQL dumps. MariaDB uses `mariadb-dump` and `mariadb`. PostgreSQL uses `pg_dump` and `pg_restore` for custom archives. MongoDB uses `mongodump` and `mongorestore` for uncompressed archives. Create an empty target before restoring a SQL database. For MongoDB, enter the database name stored in the archive and the name to restore it under.

Query results show up to 10,000 rows per statement. Table exports stream the full table. The table editor stages changes and applies them in a transaction. Updating or deleting existing rows requires a primary key. JSON import accepts an array of row objects.

## 1.7 Resizable SQL and table panes

Put queries, tables, and views in the same layout. Drag a tab onto a pane to place it there. If both tabs are already visible, they swap panes. Drag to the edge of a single pane to create a split, or use **Show in split** from a tab's context menu. The selector at the top of each pane also switches its tab.

Drag the divider to resize a split. You can also focus a divider and use the arrow keys, or double-click it to restore equal sizes. Keeper Studio remembers the layout, pane assignments, and sizes with each connection. Tiled tables have compact toolbars with separate controls for filters and refresh.

The SQL editor highlights the selected characters in both themes. Scrollbars remain visible while selecting text or scrolling through data.

## 1.6 SQL workspace layouts

Use **Layout** beside the workspace tabs to switch between a single editor, two editors side by side, two stacked editors, or a four-pane grid. Right-click a query tab and choose **Show in split** to open it alongside another query. Each pane can display an existing query or start a new one, and Run and Save shortcuts follow the focused pane. Opening a table uses the full workspace. Select a query tab to return to the tiled view. The layout and visible queries are saved with the connection workspace.

SQL selections use the active editor theme in light and dark mode. Tab labels stay in place when focus or unsaved changes switch between editors.

## 1.5 MySQL Workbench workflows

- **Backup and restore** exports one MySQL schema to a self-contained SQL file with structure, data, or both. Include stored routines and scheduled events when needed. Restore accepts trusted SQL dumps, including the self-contained export format used by Workbench. It runs the script on the connected server with the chosen schema as the default, so script statements can switch schemas. Use a fresh target schema for a structure-and-data restore. The workflow uses the locally installed `mysql` and `mysqldump` tools and MySQL Server. With TLS hostname verification enabled, use a direct connection for transfers. [Workbench SQL Data Export and Import Wizard](https://dev.mysql.com/doc/workbench/en/wb-admin-export-import-management.html)
- **Server diagnostics** shows server counters, client connections visible to your account, searchable server variables, and the statement digests with the highest total execution time. Statement timings require access to an enabled Performance Schema. [Workbench administration](https://dev.mysql.com/doc/workbench/en/wb-admin.html)

For everyday development, Keeper Studio covers SQL scripts, data editing and import/export, user and grant management, reverse-engineered diagrams, and schema comparison. Workflows still specific to Workbench include opening `.mwb` projects, visual EER model authoring and synchronization, multi-database migrations, project-folder dumps, and managing the server's service, logs, or option files. [MySQL Workbench manual](https://dev.mysql.com/doc/workbench/en/)

## 1.4 Developer workflows

- **MongoDB** browses databases and collections, filters documents using Extended JSON, accepts sort and projection options, and provides aggregation, estimated plans, and index inspection. Writable connections can insert, edit, and delete documents. Editing checks that the document still matches the version you opened. Connect over a single seed host or a DNS SRV hostname, with optional TLS and authentication. [MongoDB Compass](https://www.mongodb.com/docs/compass/) · [MongoDB Extended JSON](https://www.mongodb.com/docs/drivers/node/v6.x/data-formats/extended-json/)
- **Redis** incrementally scans keys using patterns, shows TTL and typed values for strings, hashes, lists, sets, sorted sets, and streams, and preserves binary keys in the browser. The console accepts a JSON array of command arguments, for example `["GET", "session:1"]`. Writable connections can change expiration and run the supported data commands. Connect to a standalone endpoint, optionally using TLS or SSH. [Redis keyspace and expiration](https://redis.io/docs/latest/develop/using-commands/keyspace/)
- **SQL files** open with **Ctrl+O** from a SQL connection. **Ctrl+S** saves a file-backed tab or opens the saved-query dialog for a regular tab. **Ctrl+Shift+S** opens **Save SQL as**. The editor restores file-backed tabs and detects external file edits before saving. **SQL file** in the editor includes **Reload from disk**.
- **Explain** shows the selected SQL statement’s estimated plan. **Compare SQL schemas** in Commands compares the available metadata from saved models and captured live schemas of the same engine, with a copyable difference report. **History** searches recent SQL by statement text or connection name. [MySQL Workbench SQL editor](https://dev.mysql.com/doc/workbench/en/wb-sql-editor-query-panel.html) · [DataGrip schema comparison](https://www.jetbrains.com/help/datagrip/schema-comparison-and-migration.html)

## 1.3 Workbench workflows

- **Users and privileges** is available in the MySQL database sidebar. List accounts, inspect grants, create users, change passwords, lock or unlock accounts, and grant or revoke global, database, and table privileges. MySQL 8 and later also support creating, assigning, revoking, and dropping roles. The server authorizes each operation using the active connection. [MySQL Workbench account administration](https://dev.mysql.com/doc/workbench/en/wb-mysql-connections-navigator-management-users-and-privileges.html)
- **Reverse engineer** selects live tables and views and builds an ER diagram with inspectable columns, indexes, constraints, and triggers. Arrange cards, export PNG, or save a Keeper schema model and reopen it without connecting. **Import MySQL CREATE script** reads supported DDL without executing the file. MySQL and SQLite native definitions can be exported as SQL. PostgreSQL models support metadata inspection and view definitions. [MySQL Workbench reverse engineering](https://dev.mysql.com/doc/workbench/en/wb-reverse-engineering.html)
- The editor suggests database, table, and column names, including qualified MySQL tables and common table aliases. Press **Ctrl+Space** to summon suggestions manually. Choose **System**, **Light**, or **Dark** in Appearance.

MariaDB account workflows require separate live verification. Keeper Studio’s model format uses `.keeper-model.json`. Workbench `.mwb` files, full graphical schema authoring and synchronization, server performance dashboards, replication administration, and migration wizards remain outside this release.

## 1.2 interface refresh

The workspace and connection manager use Material 3–inspired tonal surfaces, rounded controls and icons, and light and dark palettes. Scroll edges fade when more content is available, and the interface respects the system's reduced-motion setting. DM Sans and the Material Symbols subset are bundled locally for offline use.

## 1.1 compatibility audit

Keeper Studio was compared with the documented desktop workflows and edition matrix for Beekeeper Studio. The upstream edition matrix and feature pages describe the full comparison baseline. [Feature comparison](https://docs.beekeeperstudio.io/includes/feature_comparison/) · [Feature list](https://www.beekeeperstudio.io/features)

| Area | Keeper Studio 1.1 | Remaining differences |
| --- | --- | --- |
| Connections | SQLite, PostgreSQL, MySQL/MariaDB driver, TLS, SSH, read-only sessions, URL import and connection folders. SQLite attached databases are listed and inspected independently. | Other upstream engines and provider-specific credential flows such as AWS IAM, Azure SSO, Kerberos and CockroachDB JWT. MariaDB needs a separate live-server verification run. |
| Query editor | Schema autocomplete, syntax highlighting, find and replace, formatting, parameter prompts, multiple result sets, query cancellation, transaction ownership by tab, sortable results, clipboard formats and streaming a query directly to a file. | Upstream Query Magics, alternate keymaps, Zen mode, direct editing of arbitrary query results and SQL-file integration. |
| Workspaces | Query and table tabs restore when the same connection is reopened. Saved queries support folders, search and pinning. | Multiple windows, cloud workspaces, collaboration, and folder reordering. |
| Data | Compound filters, raw WHERE, pagination, staged transactional changes, conflict detection, row JSON, CSV/JSON import, and CSV/JSON/NDJSON/SQL/Markdown export. | Multi-table export as one job, clickable foreign-key navigation from cells, spreadsheet paste, and richer column editors. |
| Schema | Table and view creation, table renaming, column add/rename/drop, index create/drop, foreign-key create/drop for PostgreSQL/MySQL, trigger SQL templates and removal, and a filterable relationship diagram with PNG export. | A full ALTER designer, SQLite table rebuilds for changing foreign keys, advanced index options, routine editing and PostgreSQL partition management. |
| Utilities | Native SQLite backup and restore to a new file. | Native PostgreSQL and MySQL backup tools, the upstream plugin system, and AI integration. |

The audit found and fixed cases where duplicate result labels discarded values, staged updates could overwrite newer data, secondary tabs could execute inside an open transaction, a full final page offered an empty next page, or an export could overwrite an attached SQLite database. JSON import handles nested SQLite values, and MySQL script execution recognizes client delimiters.

The installer can be inspected and tested after extraction. A real `apt install`, the live AppArmor installation hook, and launch from Ubuntu’s Applications menu require administrator access and are separate verification steps.
