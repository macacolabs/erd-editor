# ERD server — API & collaboration protocol

## Running

| Command | What it does |
|---|---|
| `npm run dev` | `node server/index.ts` — Next.js dev + `/api` + `/ws` on one port (default 3000, `PORT=3100` to change) |
| `npm run build && npm start` | production build, then the same server with `--production` |
| `npm run dev:next` | plain `next dev` (editor UI only, no server features) |

Database:

- No `DATABASE_URL`: embedded PGlite (PostgreSQL compiled to WASM) in `data/pglite/` — nothing to install,
  one server process at a time. Good for a single PC or an office LAN test.
- `DATABASE_URL=postgres://user:pass@host:5432/erd`: real PostgreSQL (same schema, created on start).
  Example local container: `docker run -d --name erd-db -e POSTGRES_PASSWORD=erd -e POSTGRES_DB=erd -p 5432:5432 postgres:17`.

Team access: the server listens on `0.0.0.0` (`HOST` to change), so teammates on the same network open
`http://<this PC's IP>:<PORT>/app`. For outside access deploy to an always-on Node host (Railway, Render, Fly.io,
a VM). Serverless hosts such as Vercel cannot keep WebSocket connections and are not suitable.
Behind HTTPS, the proxy must forward WebSocket upgrades and set `X-Forwarded-Proto: https` (session cookie gets `Secure`).

Server code: `server/index.ts` (entry), `api.ts` (REST), `collab.ts` (rooms), `auth.ts` (scrypt passwords,
hashed session tokens), `access.ts` (roles), `db.ts` (schema + driver), `doc-format.ts`.

One Node process serves Next.js,
`/api/*` and the WebSocket `/ws/diagram/:id` on the same origin.

## Session

- Cookie `erd_sid` (httpOnly, SameSite=Lax, Path=/), 30 days. All requests use `credentials: "same-origin"`.
- Errors: non-2xx with JSON `{ "error": "<code>" }`. The client error class keeps `status` and `code`.

## REST

Every diagram belongs to a workspace: each account has a personal one, and teams have members with the role
`admin` or `member`. Members of a diagram's workspace may open, edit, trash, restore and share it; admins also
purge from the trash, manage members and take diagrams out of the team. Other users get `404` for its routes.

| Method & path | Body | 2xx response | Errors |
|---|---|---|---|
| `POST /api/auth/register` | `{username, password}` | `{id, username}` + cookie; creates the personal workspace | 400 `invalid_input` (username 3–32 of `[A-Za-z0-9_.-]`, password ≥ 8), 409 `username_taken`, 429 `too_many_attempts` (10 per hour per IP) |
| `POST /api/auth/login` | `{username, password}` | `{id, username}` + cookie | 401 `invalid_credentials`, 429 `too_many_attempts` (10 failures / 15 min per account, 30 per IP; `Retry-After`) |
| `POST /api/auth/logout` | – | `{ok: true}` (cookie cleared); open WebSockets of that session are closed | |
| `GET /api/auth/me` | – | `{id, username}` | 401 `unauthorized` |
| `GET /api/diagrams?workspace=:wid` | – | `[{id, name, created_at, updated_at, workspace_id, owner_name}]` of that workspace (default: personal), newest first | 401, 404 (not a member) |
| `GET /api/diagrams/:id` | – | `{id, name, data, version, created_at, updated_at}` live document, plus `workspace_id` (workspace members) | 401, 404 `not_found` |
| `POST /api/diagrams` | `{name, data, workspaceId?}` | `{id, name, created_at, updated_at, workspace_id}` (default: personal workspace) | 400, 401, 404 |
| `POST /api/diagrams/:id/move` | `{workspaceId}` | diagram meta; members of the old workspace who have it open are disconnected | 401, 403 `forbidden` (taking it out of a team needs that team's admin), 404 |
| `PUT /api/diagrams/:id` | `{data, name?, baseVersion?}` | `{id, name, updated_at, version}` | 400 (invalid document), 401, 404, 409 `version_conflict` |
| `PATCH /api/diagrams/:id` | `{name}` | `{id, name, updated_at}` | 401, 404 |
| `DELETE /api/diagrams/:id` | – | `{ok: true}`; moves it to the trash, closes its room | 401, 404 |
| `GET /api/diagrams/:id/shares` | – | `[{id, token, label, role, created_at, last_used_at, expires_at, created_by_name}]` active (not revoked, not expired) | 401, 404 |
| `POST /api/diagrams/:id/shares` | `{role: "viewer"\|"editor", label?, expiresInDays?: 1..365}` | the new link | 400, 401, 404 |
| `DELETE /api/diagrams/:id/shares/:shareId` | – | `{ok: true}`; connections opened with that link are closed at once | 401, 404 |
| `GET /api/shared/:token` | – | `{id, name, role, data}`; marks `last_used_at` | 401 `unauthorized` (login required), 403 `invalid_or_revoked_share` |
| `GET /api/mcp-tokens` | – | `[{id, label, created_at, last_used_at}]` | 401 |
| `POST /api/mcp-tokens` | `{label?}` | `{id, label, token, created_at, last_used_at}` — raw token shown once | 401 |
| `DELETE /api/mcp-tokens/:id` | – | `{ok: true}` | 401, 404 |
| `GET /api/diagrams/:id/versions` | – | `[{id, version, reason, label, created_at, username, entity_count}]` newest first | 401, 404 |
| `POST /api/diagrams/:id/versions` | `{label?}` | the stored version (`reason: "manual"`) | 401, 404 |
| `GET /api/diagrams/:id/versions/:vid` | – | version with `data` | 401, 404 |
| `POST /api/diagrams/:id/versions/:vid/restore` | – | `{version, beforeRestoreId, restoredId}` | 401, 404 |
| `GET /api/trash?workspace=:wid` | – | `[{id, name, created_at, updated_at, workspace_id, deleted_at, purge_at}]` (default: personal) | 401, 404 |
| `POST /api/trash/:id/restore` | – | diagram meta | 401, 404 |
| `DELETE /api/trash/:id` | – | `{ok: true}` — permanent | 401, 403 `forbidden` (workspace admins only), 404 |
| `GET /api/workspaces` | – | `[{id, kind: "personal"|"team", name, role: "admin"|"member", memberCount, diagramCount}]`, personal first | 401 |
| `POST /api/workspaces` | `{name}` | the new team; the caller is its admin | 400, 401 |
| `PATCH /api/workspaces/:wid` | `{name}` | `{id, name}` | 400 `personal_workspace`, 403, 404 |
| `DELETE /api/workspaces/:wid` | – | `{ok: true}` | 400 `personal_workspace`, 403, 404, 409 `not_empty` (diagrams left, trash included) |
| `GET /api/workspaces/:wid/members` | – | `[{userId, username, role, addedAt}]` | 401, 404 |
| `POST /api/workspaces/:wid/members` | `{username, role?}` | the new member | 400 `personal_workspace`, 403, 404 `user_not_found`, 409 `already_member` |
| `PATCH /api/workspaces/:wid/members/:uid` | `{role}` | `{ok: true}` | 400, 403, 404, 409 `last_admin` |
| `DELETE /api/workspaces/:wid/members/:uid[?revokeEditorLinks=1]` | – | `{ok: true}`; removing yourself = leaving. Share links the member created for the team's diagrams are revoked; with `revokeEditorLinks=1` (admins) every editor link of the team too; affected connections close at once | 400, 403, 404, 409 `last_admin` |

Documents sent to `POST` / `PUT` and files opened in the editor are checked by `checkDiagramFile`
(`src/components/erd/file-format.ts`): supported file version, structure and types of every record, unique ids,
relationships / subtypes / FK columns that point at existing records. Failures: 400 `unsupported_version` or
`invalid_document` with a `detail` such as `entities[2].columns[0].isPK: boolean`. Collaboration ops are checked
the same way, and an op whose result would break a valid document is refused (`nack invalid`).

`id` values are integers. `data` is the diagram file object (`DiagramFile`, `version: "1.0"`, including the optional
fields `subtypeGroups`, `sourceSubtypeId`, `targetSubtypeId`, `exclusiveArcId`). Timestamps are ISO strings.

The share link page is `/d/<token>` (`${origin}/d/${token}`).

## WebSocket `/ws/diagram/:id[?share=<token>]`

Authenticated by the `erd_sid` cookie. Role: `owner` for members of the diagram's workspace, otherwise the role of a
valid share token (`editor` / `viewer`). No access → server sends `{type:"error", code:"forbidden"}` and closes.
An upgrade whose `Origin` is not the server's own host (or listed in `ALLOWED_ORIGINS`, comma separated) is refused
with 403.

Access is enforced for the whole life of a connection: revoking the share link, signing out, trashing the diagram
close the affected sockets immediately (`error forbidden`, close 4403/4404), and every 30 s the server re-checks
each connection's session expiry and share link (revoked / expired). Frames still queued from a dropped connection
are discarded.

All frames are JSON text. The server owns the document: it validates every op, applies it, gives it the next
document `version`, writes it to the op log (`diagram_ops`) and only then acknowledges and relays it.

Client → server

- `{type:"hello", pending:[opId…]}` — first frame after connecting; lists the ids of local ops the client has not
  seen acknowledged (from before a reload or a dropped connection). The server answers with `init`.
- `{type:"op", opId, op, args}` — owner / editor only. `opId` is unique per client (`[A-Za-z0-9_:.-]{1,100}`);
  sending the same `opId` again is harmless (answered `ack` with `dup:true`, applied once).
- `{type:"focus", entityId}` — any role; the entity this client has selected (`null` = none).

Server → client

- `{type:"init", you, participants, doc, version, applied:[opId…], lock}` — the room document at `version`, and which of
  the `hello.pending` ids were already applied (do not apply or send those again; send the rest). `lock` is the
  current Claude edit lock (`{holder:{userId, username, clientName}, expiresAt}`) or `null`.
- `{type:"lock", lock}` — Claude took, extended or released the edit lock. While a lock is held the editor is
  read-only.
- `{type:"ack", opId, version, dup}` — your op was stored as `version` (`dup`: it already was).
- `{type:"nack", opId, code, reason}` — your op was refused and not stored: `invalid` (malformed), `conflict`
  (its target no longer exists / id already taken), `forbidden` (viewer), `locked` (Claude holds the diagram). `server_error` / `not_ready` are
  transient: reconnect and send it again.
- `{type:"op", opId, op, args, version, from}` — someone else's op (`from` = clientId, `"server"` for REST saves).
  Versions arrive strictly in order; a gap means the client must reconnect (`init` again).
- `{type:"presence", participants}` — on join/leave and when someone's `focus` changes.
- `{type:"versions"}` — a version of this diagram was stored (autosave, manual, restore): refresh the history list.
- `{type:"error", code, message}` — `forbidden` (access lost; the socket is closed), `unsupported`.

`doc` is `{entities, relationships, nodePositions, memos}` (the editor store shape). Ops and their args are listed in
`src/components/erd/ops.ts` and validated by `src/components/erd/validate.ts` on the server before they are applied.
The `patch` op replaces records `{k, id, parent?, from, to, at?}`: `e` entity, `ef` entity fields without columns,
`c` one column (`parent` = entity id), `co` column order, `r` relationship, `m` memo, `p` position. An entry whose record no longer equals
`from` is skipped unless `force` (used for undo / redo, so undo never overwrites someone else's newer change).

Client sync (`src/components/erd/sync-engine.ts`):

- The client keeps `confirmed` (server document at `version`) and `pending` (own unacknowledged ops, also in
  localStorage `erd-pending:<diagramId>`), and shows `confirmed + pending`.
- Remote op → applied to `confirmed`, pending ops replayed on top. Ack → head op moves into `confirmed`.
  Nack → op dropped, view rebased (status bar shows a notice).
- Edits made while disconnected stay pending and are sent after the next `init`.
- When nothing is pending the editor must equal `confirmed`; a mismatch is repaired from `confirmed`.

Durability:

- Acknowledged ops are in `diagram_ops` before the ack is sent. The document snapshot (`diagrams.data`,
  `diagrams.version`) is written ~1 s after the last op; on load the server replays logged ops newer than the
  snapshot, so a crash between the two loses nothing. The last 1000 ops behind the snapshot are kept for duplicate
  detection; older ones are pruned.
- `PUT /api/diagrams/:id` (owner, `{data, name?, baseVersion?}`) goes through the same log as one forced `patch`
  op and reaches open rooms as an `op` from `"server"`. With `baseVersion` it is refused with 409
  `version_conflict` when the document has changed since. `GET /api/diagrams/:id` returns the live document and
  its `version`. The editor does not upload whole documents while it is connected to the diagram.
- Schema changes are numbered migrations in `server/db.ts` (`schema_migrations` table), applied at start.

## MCP and OAuth

Needs `PUBLIC_URL`; without it these endpoints answer 503 `public_url_not_set`.

| Method & path | What |
|---|---|
| `POST /mcp` | MCP over Streamable HTTP, stateless, JSON responses. `Authorization: Bearer <token>`: an OAuth access token or a static token from `/api/mcp-tokens`. 401 carries `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp", scope="erd:read erd:write"`. GET/DELETE → 405 |
| `GET /.well-known/oauth-protected-resource[/mcp]` | RFC 9728: `resource` = `${PUBLIC_URL}/mcp`, `authorization_servers` = `[PUBLIC_URL]` |
| `GET /.well-known/oauth-authorization-server` | RFC 8414; S256 only; `client_id_metadata_document_supported: true` |
| `POST /oauth/register` | RFC 7591 (JSON). Redirects: https, or http on localhost. `client_secret` only for `client_secret_post`. 20 per hour per IP |
| `GET /oauth/authorize` | unknown client / redirect → 400 page (no redirect); other errors → redirect with `error`; else 302 to `/oauth/consent?request=<id>` (10 min) |
| `POST /oauth/token` | form. `authorization_code` (60 s, single use; reuse revokes the grant; PKCE S256) and `refresh_token` (rotated; a replay within 30 s is a retry, later revokes the grant) |
| `POST /oauth/revoke` | RFC 7009; revokes the token's grant; always 200 |
| `GET /api/oauth/request?id=` | consent page data `{clientName, clientHost, registered, scopes, user}` |
| `POST /api/oauth/approve` | `{request, approve, scopes}` (session; `Origin` must be `PUBLIC_URL`) → `{redirect}` |
| `GET /api/oauth/grants`, `DELETE /api/oauth/grants/:id` | connected apps of the signed-in user |
| `POST /api/diagrams/:id/lock/release` | the editor's stop button: ends Claude's editing session (workspace members) |
| `GET /api/config` | `{publicUrl, mcpUrl}` |

Tools (`server/mcp-tools.ts`): `list_diagrams`, `get_diagram`, `get_sql`, `check_diagram` (scope `erd:read`); with
`erd:write`: `start_editing` / `finish_editing` (edit lock, `edit_token`), `create_diagram`, `add_entity`,
`update_entity`, `delete_entity`, `add_column`, `update_column`, `delete_column`, `add_relationship`,
`update_relationship`, `delete_relationship`, `add_subtype_group`, `add_subtype`, `delete_subtype`, `add_memo`,
`update_memo`, `delete_memo`, `apply_ddl` (new tables only), `auto_layout`. Edits go through `collab.commitDoc` and
reach open editors as `op` from `"server"`; while locked, people's ops get `nack locked` and REST saves 423.

## FK constraints

Every relationship is one FK constraint. The child's FK columns carry `fkRelationshipId` (the relationship id);
their order inside the constraint follows the parent's PK order through `refColumnId`, whatever the column order
in the child. Two relationships from the same parent therefore give two constraints (e.g. `created_by` and
`approved_by` → `users`). The only shared case is lines from different subtypes of one supertype into the same
child (exclusive arc over subtypes): they feed one FK. `onDelete` / `onUpdate` on the relationship
(`NO ACTION`, `RESTRICT`, `CASCADE`, `SET NULL`, `SET DEFAULT`) become the constraint's actions.

Older documents have FK columns without `fkRelationshipId`. The server links them to their relationship the first
time it loads such a diagram, as one logged `patch` op; opened files are linked on load in the editor.

Connections are pinged every 30 s; one that does not answer within the next interval is closed.

## Constraints, indexes and schemas

`Entity` may carry `schema` (PostgreSQL schema / MySQL database), `uniques` (`{id, name?, columnIds}`), `checks`
(`{id, name?, expression}`, written as SQL) and `indexes` (`{id, name?, unique?, columns: [{columnId, desc?}]}`).
They refer to the entity's own columns; removing a column (directly, or with its relationship / parent entity)
removes it from them, and an empty UNIQUE / index is dropped. They change through `updateEntity` (the whole array).
Generated names (`uq_` / `ck_` / `ix_` / `ux_` / `fk_` + table + columns) are unique within the script and cut to
63 bytes; typed names are used as written. Rules that DDL cannot express (subtype exclusivity, required subtype
attributes in a single table, exclusive arcs) are listed above the SQL preview and written as `-- NOTE:` lines.
