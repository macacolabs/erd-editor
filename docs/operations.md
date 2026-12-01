# Operations: data, history, backup and restore

## Where data lives

| Data | Table | Notes |
|---|---|---|
| Accounts, sessions | `users`, `sessions` | passwords are scrypt hashes, sessions are stored as sha256 of the cookie token |
| Diagrams | `diagrams` | `data` = latest snapshot (JSON file format), `version` = document version of that snapshot, `deleted_at` = in the trash |
| Op log | `diagram_ops` | every accepted collaboration op, written before it is acknowledged; ops newer than the snapshot are replayed on load |
| Version history | `diagram_versions` | automatic checkpoints, manual versions, the state before every restore |
| Share links | `diagram_shares` | `revoked_at`, optional `expires_at` |
| Schema version | `schema_migrations` | numbered migrations from `server/db.ts`, applied at start |

Without `DATABASE_URL` everything is in the embedded PGlite directory `data/pglite/` (or `PGLITE_DIR`).

## History and trash policy (environment)

| Variable | Default | Meaning |
|---|---|---|
| `HISTORY_INTERVAL_MIN` | 10 | automatic checkpoint at most this often while a diagram is edited |
| `HISTORY_KEEP` | 200 | versions kept per diagram (newest first, all kinds) |
| `HISTORY_DAYS` | 90 | automatic checkpoints older than this are removed (`0` = keep) |
| `TRASH_DAYS` | 30 | diagrams in the trash are deleted for good after this (`0` = never); checked at start and daily |

Restoring a version first stores the current state as `before_restore`, then replaces the document through the op
log (open editors receive it as an op), then stores the restored state as `restore`. A restore can therefore be
undone by restoring the `before_restore` entry.

## Backup

PostgreSQL (`DATABASE_URL` set):

```sh
pg_dump --format=custom --no-owner --file=erd-$(date +%F).dump "$DATABASE_URL"
```

Run it from cron (e.g. nightly) and keep several generations off the machine. A dump taken while people are editing
is consistent (single transaction); edits after the dump are in the next one.

PGlite (no `DATABASE_URL`): stop the server (`Ctrl+C` / `SIGTERM` writes pending snapshots), then copy the directory:

```sh
tar czf erd-pglite-$(date +%F).tgz -C data pglite
```

Copying the directory while the server runs can produce an unusable copy.

Per diagram, owners can also download the JSON file (File → Download as JSON) at any time.

## Restore

PostgreSQL, into an empty database:

```sh
createdb erd_restore
pg_restore --no-owner --dbname=erd_restore erd-2026-01-01.dump
DATABASE_URL=postgres://…/erd_restore npm start
```

Check the app, then point `DATABASE_URL` at the restored database. Migrations newer than the dump run
automatically at start.

PGlite: stop the server, move `data/pglite` aside, unpack the archive into `data/`, start the server.

A single diagram can be brought back without a full restore: open it, then History → pick a version → Restore,
or Trash → Restore for a deleted diagram.

## Changing an existing database

The editor reads DDL and writes ALTER scripts; it never connects to your database.

- **File → Import SQL DDL** opens `CREATE TABLE` statements (MySQL or PostgreSQL, including
  `mysqldump --no-data` and `pg_dump --schema-only` output) as a new diagram. Foreign keys that reference a
  primary key become relationships; views, functions, triggers, expression indexes and `UNSIGNED` are listed as
  skipped.
- **File → Compare with database** takes the same kind of dump of the live database and shows what differs from
  the diagram, with the ALTER script that brings the database up to date. Tables and columns are matched by name
  here, so a rename shows as drop + add: edit the script, or rename in the database first.
- **History → Compare** shows the changes from a saved version to the current diagram. Versions keep their ids,
  so renames are recognized and become `RENAME` statements.

Each change is marked safe, caution (can fail on existing rows: NOT NULL, UNIQUE, CHECK, FK) or danger (data is
lost or may be cut: dropped tables and columns, narrowing or different types). The script assumes the database was
created from the older model by this editor (constraint names come from that model). MySQL runs DDL
statement by statement without rollback; PostgreSQL scripts are wrapped in one transaction. Review the script and
back up before running it.

Known gaps: CHECK expressions are compared loosely (quotes, outer parentheses and constant casts such as
`(0)::numeric` are ignored), but a database that rewrites an expression further shows it as changed; changing the
type of a column referenced by a MySQL FK needs the FK dropped first; enum / custom types are kept as written.

## Upgrading

`npm run build && npm start`. Schema migrations run at start inside a transaction each; a failing migration stops
the server before it accepts connections, leaving the database as it was. Take a backup before upgrading.

## Tests

`npm test` runs every `tests/*.test.mts` (server tests use a throwaway PGlite directory). Generated PostgreSQL DDL is
executed on PGlite. To also execute the MySQL DDL on a real MySQL 8 server:

```sh
docker run -d --name erd-mysql-test -e MYSQL_ROOT_PASSWORD=erdtest mysql:8.4
MYSQL_TEST_CONTAINER=erd-mysql-test npm test        # MYSQL_TEST_PASSWORD if not "erdtest"
```

Without `MYSQL_TEST_CONTAINER` the MySQL test is skipped.

The same for PostgreSQL (reads real `pg_dump` output back and runs ALTER scripts on rows):

```sh
docker run -d --name erd-pg-test -e POSTGRES_PASSWORD=erdtest postgres:17-alpine
PG_TEST_CONTAINER=erd-pg-test npm test postgres
```
