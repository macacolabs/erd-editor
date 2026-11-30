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

| Method & path | Body | 2xx response | Errors |
|---|---|---|---|
| `POST /api/auth/register` | `{username, password}` | `{id, username}` + cookie | 400 `invalid_input` (username 3–32 of `[A-Za-z0-9_.-]`, password ≥ 8), 409 `username_taken` |
| `POST /api/auth/login` | `{username, password}` | `{id, username}` + cookie | 401 `invalid_credentials` |
| `POST /api/auth/logout` | – | `{ok: true}` (cookie cleared) | |
| `GET /api/auth/me` | – | `{id, username}` | 401 `unauthorized` |
| `GET /api/diagrams` | – | `[{id, name, created_at, updated_at}]` own, newest first | 401 |
| `GET /api/diagrams/:id` | – | `{id, name, data, created_at, updated_at}` (owner only) | 401, 404 `not_found` |
| `POST /api/diagrams` | `{name, data}` | `{id, name, created_at, updated_at}` | 400, 401 |
| `PUT /api/diagrams/:id` | `{data, name?}` | `{id, name, updated_at}` | 401, 404 |
| `PATCH /api/diagrams/:id` | `{name}` | `{id, name, updated_at}` | 401, 404 |
| `DELETE /api/diagrams/:id` | – | `{ok: true}` | 401, 404 |
| `GET /api/diagrams/:id/shares` | – | `[{id, token, label, role, created_at, last_used_at}]` active only | 401, 404 |
| `POST /api/diagrams/:id/shares` | `{role: "viewer"\|"editor", label?}` | `{id, token, label, role, created_at, last_used_at}` | 400, 401, 404 |
| `DELETE /api/diagrams/:id/shares/:shareId` | – | `{ok: true}` | 401, 404 |
| `GET /api/shared/:token` | – | `{id, name, role, data}`; marks `last_used_at` | 401 `unauthorized` (login required), 403 `invalid_or_revoked_share` |
| `GET /api/mcp-tokens` | – | `[{id, label, created_at, last_used_at}]` | 401 |
| `POST /api/mcp-tokens` | `{label?}` | `{id, label, token, created_at, last_used_at}` — raw token shown once | 401 |
| `DELETE /api/mcp-tokens/:id` | – | `{ok: true}` | 401, 404 |

`id` values are integers. `data` is the diagram file object (`DiagramFile`, `version: "1.0"`, including the optional
fields `subtypeGroups`, `sourceSubtypeId`, `targetSubtypeId`, `exclusiveArcId`). Timestamps are ISO strings.

The share link page is `/d/<token>` (`${origin}/d/${token}`).

## WebSocket `/ws/diagram/:id[?share=<token>]`

Authenticated by the `erd_sid` cookie. Role: `owner` if the user owns the diagram, otherwise the role of a valid
share token (`editor` / `viewer`). No access → server sends `{type:"error", code:"forbidden"}` and closes.

All frames are JSON text.

Server → client

- `{type:"init", you:{clientId, id, username, role, focus}, participants:[{clientId, id, username, role, focus}], doc}`
- `{type:"op", op, args, from}` — an edit made by another client (`from` = its clientId)
- `{type:"snapshot", doc, from}` — full document from another editor
- `{type:"presence", participants}` — on join/leave and when someone's `focus` changes
- `{type:"error", code, message}`

Client → server

- `{type:"focus", entityId}` — any role; the entity this client has selected (`null` = none). `focus` in
  participant entries lets others show "editing …".

Only `owner` / `editor` (viewer frames are ignored):

- `{type:"op", op, args}` — relayed to every other client in the room
- `{type:"snapshot", doc}` — becomes the room's document, relayed to others, persisted to `diagrams.data`
  (debounced ~1 s)

`doc` is `{entities, relationships, nodePositions, memos}` (the editor store shape).
The server never interprets `op`/`args`; their meaning is defined by the client (`applyRemote`).

Sync rules:

- On `init`, every client (editors too) loads `init.doc` (silently) instead of editors pushing their own snapshot,
  so a late joiner cannot overwrite newer edits. The room document is the latest snapshot in memory, else the DB row.
- Editors send a `snapshot` 1.5 s after the last local document change, so actions without an op
  (auto layout, multi delete, …) still converge.
- A REST `PUT /api/diagrams/:id` by the owner also replaces the room document.
