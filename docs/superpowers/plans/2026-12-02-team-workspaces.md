# Team Workspaces Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every diagram belongs to a workspace (a personal one per account, or a team); every member of a workspace can open and edit all its diagrams.

**Architecture:** New `workspaces` / `workspace_members` tables; `diagrams.workspace_id` replaces `owner_id` for access. One server-side check (`diagramAccess`) replaces the three owner checks (REST `ownDiagram`, collab `diagramRole`, collab `revalidate`). Client gets a workspace store, a switcher at the top of the explorer and a team settings modal.

**Tech Stack:** Node 24 (type stripping, `server/*.ts`), PostgreSQL / PGlite, Next.js 16 + React 19 + zustand, tests as plain `node` scripts (`tests/*.test.mts`, run with `npm test`).

**Spec:** `docs/superpowers/specs/2026-12-02-team-workspaces-design.md`

## Global Constraints

- Migrations: append to `MIGRATIONS` in `server/db.ts` (next id **5**, then **6**); never edit ids 1–4. Each migration's SQL is split on `;` — no semicolons inside string literals.
- Inaccessible diagram → **404 `not_found`** (hide existence). Admin-only action by a member → **403 `forbidden`**.
- Error codes used by this plan: `not_found`, `forbidden`, `invalid_input`, `user_not_found`, `already_member`, `last_admin`, `not_empty`, `personal_workspace`.
- Workspace roles: `"admin" | "member"`. Collab role for a workspace member stays `"owner"` (client treats it as full rights).
- Personal workspace: exactly one per user, name = username, cannot add members, rename, delete or leave.
- Server JSON field style follows existing responses (snake_case for DB columns: `workspace_id`, `owner_name`, `created_at`); new aggregate objects use camelCase as the spec's API table shows (`memberCount`, `diagramCount`, `userId`, `addedAt`).
- UI strings: add keys to both `src/components/erd/data/i18n-ko.json` and `i18n-en.json`.
- After each task: `npm run typecheck`, `npx eslint src/components/erd server`, `npm test` must pass (one pre-existing warning in `edges/RelationshipEdge.tsx` is allowed).

## Review Focus

1. A user who belongs to several teams opens a diagram from one team via "last opened" restore while the switcher shows another — the switcher must follow the diagram (Task 6 test: `open()` sets current workspace).
2. Two admins remove each other at the same time, or the only admin demotes themself — the team must never end with zero admins (Task 2 test: `last_admin` on demote/remove/leave inside one transaction).
3. A removed member still holds an editor link someone else created — survives unless the admin ticks "revoke editor links" (Task 4 tests both paths).
4. Diagram moved team → personal by an admin while a member has it open — the member's socket must close within the request, not after 30 s (Task 4 test).
5. Registration fails half-way (username taken race) — no orphan personal workspace (Task 1: user + workspace in one `db.transaction`).

---

### Task 1: Schema, personal workspaces, access helpers

**Files:**
- Modify: `server/db.ts` (add migration 5; export `openDb(opts?: { migrateUpTo?: number })`)
- Modify: `server/access.ts` (new helpers)
- Modify: `server/api.ts:120-140` (register in a transaction)
- Create: `tests/workspaces.test.mts`

**Interfaces:**
- Produces (`server/access.ts`):
  - `export type WsRole = "admin" | "member"`
  - `workspaceRole(db: Db, userId: number, workspaceId: number): Promise<WsRole | null>`
  - `diagramAccess(db: Db, userId: number, diagramId: number, o?: { trashed?: boolean }): Promise<{ workspaceId: number; role: WsRole } | null>` — `trashed` true → only rows with `deleted_at IS NOT NULL`, else only `IS NULL`
  - `personalWorkspaceId(q: Query, userId: number): Promise<number>`
  - `createPersonalWorkspace(q: Query, userId: number, username: string): Promise<number>`
- Produces (`server/db.ts`): `openDb(opts?: { migrateUpTo?: number })` — applies migrations with `id <= migrateUpTo` only (test use).

- [ ] **Step 1: Write failing tests in `tests/workspaces.test.mts`** (same harness as `tests/access.test.mts`: `openDb`, `createCollab`, `createApi`, `call(jar, method, path, body)`)

```ts
// migration on existing data: open with migrations 1-4, insert, reopen
const db0 = await openDb({ migrateUpTo: 4 });
const [u0] = await db0.query<{ id: number }>(`INSERT INTO users (username, password_hash) VALUES ('old', 'x') RETURNING id`);
const [d0] = await db0.query<{ id: number }>(`INSERT INTO diagrams (owner_id, name, data) VALUES ($1, 'd', '{}') RETURNING id`, [u0.id]);
await db0.close();
const db = await openDb();
const [w] = await db.query(`SELECT w.id, w.kind, w.name, m.role FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id WHERE m.user_id = $1`, [u0.id]);
assert.deepEqual([w.kind, w.name, w.role], ["personal", "old", "admin"]);
assert.equal((await db.query(`SELECT workspace_id FROM diagrams WHERE id = $1`, [d0.id]))[0].workspace_id, w.id);
// register creates a personal workspace
await call(alice, "POST", "/api/auth/register", { username: "alice1", password: "secret11" });
assert.equal((await db.query(`SELECT count(*)::int AS n FROM workspaces WHERE kind = 'personal' AND created_by = (SELECT id FROM users WHERE username = 'alice1')`))[0].n, 1);
// helpers
assert.equal(await workspaceRole(db, aliceId, alicePersonal), "admin");
assert.equal(await workspaceRole(db, bobId, alicePersonal), null);
assert.deepEqual(await diagramAccess(db, aliceId, aliceDiagram), { workspaceId: alicePersonal, role: "admin" });
assert.equal(await diagramAccess(db, aliceId, aliceDiagram, { trashed: true }), null);
```

- [ ] **Step 2: Run** `npm test -- workspaces` → FAIL (`openDb` ignores options / `workspaces` missing).

- [ ] **Step 3: Migration 5 "workspaces"** in `server/db.ts`: tables, indexes and backfill exactly as spec §4.1, plus:
  - `ALTER TABLE diagrams ALTER COLUMN owner_id DROP NOT NULL`; replace FK `diagrams_owner_id_fkey` with `ON DELETE SET NULL`.
  - Backfill order: insert personal workspace per user without one → insert admin membership → `UPDATE diagrams SET workspace_id = …` from owner's personal workspace → `SET NOT NULL` → index.
  - `openDb(opts)`: pass `migrateUpTo` into `migrate()` and skip `m.id > migrateUpTo`.

- [ ] **Step 4: Helpers in `server/access.ts`** (signatures above). Register handler: wrap the `INSERT INTO users` and `createPersonalWorkspace` in one `c.db.transaction`. `POST /api/diagrams` inserts `workspace_id = personalWorkspaceId(user)` for now (Task 3 adds the parameter).

- [ ] **Step 5: Run** `npm test` → all pass (existing `server`, `access`, `collab` tests unchanged).

- [ ] **Step 6: Commit** `feat(workspaces): schema, personal workspaces, access helpers`

---

### Task 2: Workspace and member API

**Files:**
- Modify: `server/api.ts` (routes; helper `requireWorkspace(c, id, need: WsRole | "any")`)
- Test: `tests/workspaces.test.mts`

**Interfaces:**
- Consumes: `workspaceRole`, `personalWorkspaceId` (Task 1).
- Produces (HTTP, spec §4.4): `GET/POST /api/workspaces`, `PATCH/DELETE /api/workspaces/:id`, `GET/POST /api/workspaces/:id/members`, `PATCH/DELETE /api/workspaces/:id/members/:userId`.
  - `GET /api/workspaces` → `{ id, kind, name, role, memberCount, diagramCount }[]`, personal first, then teams by name. `diagramCount` excludes trash.
  - `GET …/members` → `{ userId, username, role, addedAt }[]`.

- [ ] **Step 1: Failing tests**

```ts
const team = (await call(alice, "POST", "/api/workspaces", { name: "결제팀" })).body;
assert.equal(team.role, "admin");
assert.equal((await call(alice, "POST", `/api/workspaces/${team.id}/members`, { username: "nobody" })).body.error, "user_not_found");
assert.equal((await call(alice, "POST", `/api/workspaces/${team.id}/members`, { username: "bob1" })).status, 200);
assert.equal((await call(alice, "POST", `/api/workspaces/${team.id}/members`, { username: "bob1" })).body.error, "already_member");
assert.equal((await call(bob, "PATCH", `/api/workspaces/${team.id}`, { name: "x" })).status, 403);
assert.equal((await call(carol, "GET", `/api/workspaces/${team.id}/members`)).status, 404);
assert.equal((await call(alice, "PATCH", `/api/workspaces/${team.id}/members/${aliceId}`, { role: "member" })).body.error, "last_admin");
assert.equal((await call(alice, "DELETE", `/api/workspaces/${team.id}/members/${aliceId}`)).body.error, "last_admin");
assert.equal((await call(bob, "DELETE", `/api/workspaces/${team.id}/members/${bobId}`)).status, 200); // leave
assert.equal((await call(alice, "POST", `/api/workspaces/${alicePersonal}/members`, { username: "bob1" })).body.error, "personal_workspace");
assert.equal((await call(alice, "DELETE", `/api/workspaces/${alicePersonal}`)).body.error, "personal_workspace");
// list
const list = (await call(alice, "GET", "/api/workspaces")).body;
assert.equal(list[0].kind, "personal");
```

- [ ] **Step 2: Run** → FAIL (404 routes).
- [ ] **Step 3: Implement routes.** Rules: non-member → 404; member on admin action → 403; `last_admin` check runs inside `c.db.transaction` with `SELECT … FOR UPDATE` on the team's admin rows; team name via existing `str(b.name, 100)`; `DELETE /api/workspaces/:id` returns 409 `not_empty` if any diagram (trash included) has this `workspace_id`; member removal by self = leave (allowed for members; for admins only if another admin exists).
- [ ] **Step 4: Run** `npm test` → PASS.
- [ ] **Step 5: Commit** `feat(workspaces): workspace and member API`

---

### Task 3: Diagram access by workspace, listing, moving, trash

**Files:**
- Modify: `server/api.ts` (`ownDiagram` → `diagramIn(c, idParam, o?: { trashed?: boolean; need?: WsRole })`, list/create/trash/shared/move routes)
- Modify: `server/access.ts:30-36` (`diagramRole`)
- Modify: `server/collab.ts:471-473` (`revalidate`)
- Test: `tests/workspaces.test.mts`

**Interfaces:**
- Consumes: `diagramAccess`, `workspaceRole`, `personalWorkspaceId`.
- Produces (HTTP): `GET /api/diagrams?workspace=:id` (default personal) rows gain `workspace_id`, `owner_name`; `POST /api/diagrams` accepts `workspaceId`; `GET /api/diagrams/:id` adds `workspace_id`; `POST /api/diagrams/:id/move {workspaceId}`; `GET /api/trash?workspace=:id`; `DELETE /api/trash/:id` admin only.
- Produces: `diagramRole()` returns `{ role: "owner", shareId: null }` for any workspace member.

- [ ] **Step 1: Failing tests**

```ts
const d = (await call(bob, "POST", "/api/diagrams", { name: "주문", data: file, workspaceId: team.id })).body; // bob re-added as member
assert.equal((await call(alice, "GET", `/api/diagrams?workspace=${team.id}`)).body[0].owner_name, "bob1");
assert.equal((await call(alice, "PUT", `/api/diagrams/${d.id}`, { data: file })).status, 200);
assert.equal((await call(carol, "GET", `/api/diagrams/${d.id}`)).status, 404);
assert.equal((await call(carol, "POST", "/api/diagrams", { name: "x", data: file, workspaceId: team.id })).status, 404);
assert.equal((await call(bob, "DELETE", `/api/diagrams/${d.id}`)).status, 200);          // member → trash
assert.equal((await call(bob, "POST", `/api/trash/${d.id}/restore`)).status, 200);
await call(bob, "DELETE", `/api/diagrams/${d.id}`);
assert.equal((await call(bob, "DELETE", `/api/trash/${d.id}`)).status, 403);              // purge: admin only
// move rules
assert.equal((await call(bob, "POST", `/api/diagrams/${bobOwn.id}/move`, { workspaceId: team.id })).status, 200);  // personal → team
assert.equal((await call(bob, "POST", `/api/diagrams/${bobOwn.id}/move`, { workspaceId: bobPersonal })).status, 403); // out of team: admin only
assert.equal((await call(alice, "POST", `/api/diagrams/${bobOwn.id}/move`, { workspaceId: alicePersonal })).status, 200);
// collab: member joins over WebSocket with full rights (reuse join() from access.test.mts)
const ws = await join(bob, teamDiagram.id); assert.equal(ws.init.role, "owner");
```

- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** Replace every `ownDiagram(` call (`api.ts` lines in spec §1) with `diagramIn(`; list/trash queries filter by `workspace_id` after `workspaceRole` check (non-member → 404); `/api/shared/:token` role = `"owner"` if `diagramAccess` succeeds else the share role; move: target must be a workspace the caller is a member of, and leaving a team requires admin of the source team; after move call `void c.collab.revalidate()`. `revalidate()` replaces the `owner_id` query with a membership join on the diagram's `workspace_id`.
- [ ] **Step 4: Run** `npm test` → PASS (including existing tests).
- [ ] **Step 5: Commit** `feat(workspaces): diagram access by workspace membership`

---

### Task 4: Share-link creator, revocation on removal, immediate disconnect

**Files:**
- Modify: `server/db.ts` (migration 6 "share link creator")
- Modify: `server/api.ts` (share create/list, member DELETE)
- Test: `tests/workspaces.test.mts`

**Interfaces:**
- Consumes: Task 2 member DELETE route, `collab.dropClients`, `collab.revalidate`.
- Produces: `diagram_shares.created_by`; share list rows gain `created_by_name`; `DELETE /api/workspaces/:id/members/:userId?revokeEditorLinks=1`.

- [ ] **Step 1: Failing tests**

```ts
const bobLink = (await call(bob, "POST", `/api/diagrams/${td.id}/shares`, { role: "editor" })).body;
const aliceLink = (await call(alice, "POST", `/api/diagrams/${td.id}/shares`, { role: "editor" })).body;
const viewLink = (await call(alice, "POST", `/api/diagrams/${td.id}/shares`, { role: "viewer" })).body;
assert.equal((await call(alice, "GET", `/api/diagrams/${td.id}/shares`)).body.find((s) => s.id === bobLink.id).created_by_name, "bob1");
const sock = await join(bob, td.id);                         // bob's open editor
await call(alice, "DELETE", `/api/workspaces/${team.id}/members/${bobId}`);
await until(() => sock.closed, "bob dropped right away", 1000);   // not the 30 s timer
assert.equal((await call(bob, "GET", `/api/shared/${bobLink.token}`)).status, 403);   // his link revoked
assert.equal((await call(bob, "GET", `/api/shared/${aliceLink.token}`)).status, 200); // others' kept
// with the checkbox
await call(alice, "POST", `/api/workspaces/${team.id}/members`, { username: "bob1" });
await call(alice, "DELETE", `/api/workspaces/${team.id}/members/${bobId}?revokeEditorLinks=1`);
assert.equal((await call(bob, "GET", `/api/shared/${aliceLink.token}`)).status, 403);
assert.equal((await call(bob, "GET", `/api/shared/${viewLink.token}`)).status, 200);
// move keeps links
await call(alice, "POST", `/api/diagrams/${td.id}/move`, { workspaceId: alicePersonal });
assert.equal((await call(carol, "GET", `/api/shared/${viewLink.token}`)).status, 200);
```

- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** Migration 6: `ALTER TABLE diagram_shares ADD COLUMN IF NOT EXISTS created_by INTEGER REFERENCES users(id) ON DELETE SET NULL` + backfill from `diagrams.owner_id`. Member removal/leave: in the same transaction revoke `diagram_shares` where `created_by = removed user` and diagram in this workspace; with `revokeEditorLinks=1` also all `role = 'editor'` links of the workspace's diagrams; after commit `dropClients` for the revoked share ids and `await c.collab.revalidate()`.
- [ ] **Step 4: Run** `npm test` → PASS.
- [ ] **Step 5: Commit** `feat(workspaces): revoke a leaving member's share links`

---

### Task 5: Client API and workspace store

**Files:**
- Modify: `src/components/erd/api.ts` (types + methods)
- Modify: `src/components/erd/app-stores.ts` (`useWorkspaceStore`; diagram store uses current workspace)

**Interfaces:**
- Consumes: HTTP from Tasks 2–4.
- Produces (`api.ts`): `interface Workspace { id: number; kind: "personal" | "team"; name: string; role: "admin" | "member"; memberCount: number; diagramCount: number }`, `interface WorkspaceMember { userId: number; username: string; role: "admin" | "member"; addedAt: string }`; `DiagramMeta` gains `workspace_id: number; owner_name: string | null`; `ShareLink` gains `created_by_name: string | null`; methods `listWorkspaces()`, `createWorkspace(name)`, `renameWorkspace(id, name)`, `deleteWorkspace(id)`, `listMembers(id)`, `addMember(id, username)`, `setMemberRole(id, userId, role)`, `removeMember(id, userId, revokeEditorLinks?: boolean)`, `moveDiagram(id, workspaceId)`; `listDiagrams(workspaceId?: number)`, `createDiagram(name, data, workspaceId?: number)`, `listTrash(workspaceId?: number)`.
- Produces (`app-stores.ts`): `useWorkspaceStore` = `{ list: Workspace[]; currentId: number | null; refresh(): Promise<void>; select(id: number): Promise<void>; current(): Workspace | null }`, `currentId` persisted in localStorage key `erd_workspace`; falls back to the personal workspace when the stored id is not in `list`.

- [ ] **Step 1:** Add types/methods; `useWorkspaceStore`; `useDiagramStore.refresh` lists `currentId`'s diagrams; diagram creation/first save of a sample uses `currentId`; `open(id)` → after load, `if (d.workspace_id !== currentId) select(d.workspace_id)` without reloading the open diagram; on auth `authed` → `refresh()`; on `anon` → clear.
- [ ] **Step 2: Run** `npm run typecheck` → PASS; `npm test` → PASS.
- [ ] **Step 3: Commit** `feat(workspaces): client API and workspace store`

---

### Task 6: Explorer switcher, team settings, move menu, share/trash UI

**Files:**
- Create: `src/components/erd/workbench/WorkspaceSwitcher.tsx`
- Create: `src/components/erd/TeamSettingsModal.tsx`
- Modify: `src/components/erd/workbench/SideBar.tsx` (Explorer top, row menu "move", owner name; trash purge admin-only)
- Modify: `src/components/erd/ShareModal.tsx` (creator column)
- Modify: `src/components/erd/App.tsx` (mount modal)
- Modify: `src/components/erd/data/i18n-ko.json`, `i18n-en.json`

**Interfaces:**
- Consumes: Task 5 store and API.
- Produces: `WorkspaceSwitcher` (no props), `TeamSettingsModal` opened via `useWorkspaceStore.getState().openSettings(id)` / `closeSettings()` (add `settingsId: number | null` to the store).

- [ ] **Step 1:** Switcher per spec §4.5 sketch: current name + dropdown (personal, teams, divider, "+ 새 팀 만들기" → prompt via existing `useDialogStore` prompt), ⚙ only for teams. Explorer rows show `· owner_name`. Row actions add "다른 공간으로 옮기기…" listing only allowed targets (member of target; if current is a team, only when admin). Trash: purge button only when `role === "admin"`.
- [ ] **Step 2:** `TeamSettingsModal`: rename (admin), members table, add by username, role select, remove with confirm dialog that has checkbox "이 팀 ERD의 편집자 링크도 모두 취소", leave, delete (disabled with reason when `diagramCount > 0`). Map error codes `user_not_found`, `already_member`, `last_admin`, `not_empty` to i18n messages.
- [ ] **Step 3: Browser check** (`npm run build`, run server, Chrome): create team, add second account, both see the same list; second account edits live; remove member → their open editor shows no-access; switcher follows a diagram opened from another workspace.
- [ ] **Step 4: Run** typecheck, eslint, `npm test` → PASS.
- [ ] **Step 5: Commit** `feat(workspaces): workspace switcher and team settings`

---

### Task 7: Mobile drawer, docs, deploy

**Files:**
- Modify: `src/components/erd/workbench/MobileShell.tsx` (switcher above the diagrams tab content; no settings/move)
- Modify: `docs/collab-protocol.md` (API table), `README.md` (팀 기능)
- Modify: `compose.yaml` comments (Funnel, not `tailscale serve`)

- [ ] **Step 1:** Mobile drawer shows `WorkspaceSwitcher` with a `compact` prop that hides ⚙ and "+ 새 팀".
- [ ] **Step 2:** Docs as listed.
- [ ] **Step 3:** `docker compose up -d --build app`; check `docker compose logs app` shows migrations 5 and 6 applied without error; open `/app` over HTTPS.
- [ ] **Step 4: Commit** `docs(workspaces): protocol, README, compose notes`
