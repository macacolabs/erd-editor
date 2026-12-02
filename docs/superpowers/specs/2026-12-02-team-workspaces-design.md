# 팀 워크스페이스 설계

작성일: 2026-12-02 · 상태: 검토 대기 · 후속 작업: `2026-12-02-mcp-oauth-design.md`(이 설계의 접근 검사를 쓴다)

## 1. 목적과 배경

한 팀이 여러 ERD를 함께 관리하고, 팀원이면 누구든 열어서 고칠 수 있게 한다(사용자 요구). ERDCloud처럼 개인 공간과 팀 공간을 나누는 관리 구조를 쓴다(화면·디자인을 따라 하는 것이 아니라 관리 구조만 가져온다).

현재 상태:

- 다이어그램마다 소유자 한 명(`diagrams.owner_id`). 팀·워크스페이스 개념이 없다.
- 탐색기 목록은 본인 소유만(`server/api.ts:191`). 함께 작업하는 방법은 다이어그램 하나 단위의 공유 링크(`/d/<토큰>`, viewer/editor)뿐이고, 공유받은 다이어그램은 목록에 나오지 않는다.
- 소유자 검사 위치: REST `ownDiagram()`(`api.ts:96`, 다이어그램 관련 라우트 대부분), 휴지통 목록(`api.ts:401`), 생성(`api.ts:205`), 공유 링크 진입(`api.ts:326-331`), 동시편집 접속 `diagramRole()`(`access.ts:30`), 연결 재검사(`collab.ts:472`).
- DB에 계정·다이어그램이 하나도 없다(2026-12-02 확인). 기존 데이터 이전 부담이 없다. 그래도 마이그레이션은 데이터가 있는 경우를 올바르게 처리하게 만든다.

## 2. 목표 / 비목표 / 반목표

**목표**

1. 계정마다 개인 공간이 있고, 누구나 팀을 만들 수 있으며, 한 사람이 여러 팀에 속할 수 있다.
2. 팀 멤버는 그 팀의 모든 ERD를 목록에서 보고, 만들고, 고치고, 휴지통에 넣고 되살리고, 공유 링크를 만들 수 있다.
3. 팀 관리자는 사용자명으로 멤버를 추가·제거하고 역할을 바꾸고 팀 이름을 바꿀 수 있다.
4. 멤버에서 빠진 사람은 즉시(열린 편집기 포함) 그 팀 ERD에 접근할 수 없다.
5. ERD를 개인 공간과 팀 사이에서 옮길 수 있다.

**비목표**

- 보기 전용 팀 역할. 팀 밖 사람에게는 기존 공유 링크(보기 전용 / 편집자)를 쓴다.
- 초대 수락 절차, 이메일 초대, 초대 링크. 관리자가 사용자명으로 바로 추가한다.
- 폴더·태그 등 공간 안의 분류.
- 팀 단위 권한 세분화(ERD별 권한), 감사 로그.
- 회원가입 제한(사용자가 열어 두기로 결정).

**반목표**

- 멤버에서 빠진 사람이 열어 둔 편집기로, 또는 자기가 만든 공유 링크로 계속 고칠 수 있는 것(4.3.1).
- 한 멤버가 팀 ERD를 자기 개인 공간으로 가져가서 다른 팀원이 접근하지 못하게 되는 것.
- 실수 한 번으로 팀 ERD가 영구 삭제되는 것.
- 팀에 관리자가 한 명도 남지 않는 상태.

## 3. 접근 방식

| 방식 | 내용 | 결과 |
|---|---|---|
| **A. 공간(workspace) 테이블로 통일** | 개인 공간도 "멤버가 나 한 명인 공간"으로 만든다. 모든 ERD는 공간 하나에 속하고, 접근 검사는 "이 ERD가 속한 공간의 멤버인가" 하나다. | **선택함.** 검사 코드가 한 갈래라 빠뜨릴 곳이 적다. MCP도 같은 함수를 쓴다. |
| B. `diagrams.team_id` 추가(NULL이면 개인) | 기존 `owner_id`를 그대로 두고 팀만 덧붙인다. | 모든 검사가 "개인이면 소유자 / 팀이면 멤버" 두 갈래가 되어 빠뜨리기 쉽다. |

## 4. 설계

### 4.1 DB (번호 매긴 마이그레이션)

```sql
CREATE TABLE workspaces (
  id SERIAL PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('personal', 'team')),
  name TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE workspace_members (
  workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX workspace_members_user_idx ON workspace_members(user_id);
-- 사용자마다 개인 공간은 정확히 하나
CREATE UNIQUE INDEX workspaces_personal_once ON workspaces(created_by) WHERE kind = 'personal';

ALTER TABLE diagrams ADD COLUMN workspace_id INTEGER REFERENCES workspaces(id) ON DELETE RESTRICT;
-- 기존 사용자마다 개인 공간을 만들고(이름은 사용자명), 그 사용자를 admin으로 넣고,
-- 기존 다이어그램을 소유자의 개인 공간으로 옮긴 뒤:
ALTER TABLE diagrams ALTER COLUMN workspace_id SET NOT NULL;
CREATE INDEX diagrams_workspace_idx ON diagrams(workspace_id, updated_at DESC);
```

- `diagrams.owner_id`는 "만든 사람"으로 의미를 바꿔 유지한다(목록에 표시). 접근 검사에는 더 이상 쓰지 않는다. 사용자 삭제 시 다이어그램이 같이 지워지지 않도록 FK를 `ON DELETE SET NULL`로 바꾸고 NULL을 허용한다. *(설계자 결정: 컬럼 이름 변경은 하지 않는다. 바꿀 곳이 많아지고 얻는 것이 적다.)*
- 회원가입(`/api/auth/register`) 트랜잭션에서 개인 공간과 멤버 행을 함께 만든다.

### 4.2 권한

| 동작 | 공간 멤버 | 공간 관리자 |
|---|---|---|
| ERD 목록 보기, 열기, 편집, 생성, 이름 바꾸기, 복제 | ✓ | ✓ |
| 버전 기록 보기·저장·복원 | ✓ | ✓ |
| 공유 링크 만들기·취소 | ✓ | ✓ |
| 휴지통으로 보내기, 휴지통에서 되살리기 | ✓ | ✓ |
| 휴지통에서 영구 삭제 | | ✓ |
| ERD를 다른 공간으로 옮기기 | 옮겨 갈 공간의 멤버이고, **팀에서 꺼낼 때는 그 팀의 관리자**여야 함 | |
| 멤버 추가·제거, 역할 변경, 팀 이름 변경 | | ✓ |
| 팀 삭제 | | ✓ (팀에 ERD가 하나도 없을 때만, 휴지통 포함) |
| 팀 나가기 | ✓ | ✓ (다른 관리자가 있을 때만) |

*(설계자 결정)* 근거: "누구든 고칠 수 있어야" 하므로 ERD 작업은 모든 멤버에게 연다. 되돌릴 수 없는 동작(영구 삭제)과 다른 팀원의 접근을 끊는 동작(팀에서 꺼내기, 멤버 관리)만 관리자에게 둔다. 휴지통 자동 비우기(`TRASH_DAYS`)는 그대로 동작한다.

- 개인 공간은 멤버 추가, 이름 변경, 삭제, 나가기를 할 수 없다.
- 마지막 관리자는 강등·제거·나가기를 할 수 없다(서버에서 거부, `last_admin`).

### 4.3 서버 접근 검사

`server/access.ts`에 공통 함수를 둔다.

```ts
/** 사용자가 이 공간의 멤버면 역할, 아니면 null */
workspaceRole(db, userId, workspaceId): Promise<"admin" | "member" | null>
/** 다이어그램이 속한 공간에서의 역할 (휴지통 포함 여부 옵션) */
diagramAccess(db, user, diagramId, { trashed?: boolean }): Promise<{ workspaceId: number; role: "admin" | "member" } | null>
```

- `api.ts`의 `ownDiagram()`을 `diagramAccess()` 기반 함수로 바꾼다. 접근할 수 없으면 지금처럼 404를 돌려준다(존재 여부를 숨긴다). 관리자 전용 동작은 403 `forbidden`.
- `diagramRole()`(동시편집): 공간 멤버면 기존 `"owner"` 역할을 준다. 클라이언트에서 `"owner"`는 "전체 권한"을 뜻하므로 그대로 두면 편집기 쪽 변경이 최소화된다. 멤버가 아니면 기존처럼 공유 토큰을 본다. *(설계자 결정, 역할 이름 정리는 구현자가 판단해도 된다.)*
- `collab.revalidate()`의 소유자 재검사(`collab.ts:472`)를 공간 멤버 검사로 바꾼다.
- 멤버 제거·팀 나가기·ERD를 다른 공간으로 옮기기 직후에는 30초 재검사를 기다리지 않고 `collab.revalidate()`를 바로 호출해 접근을 잃은 연결을 끊는다.

### 4.3.1 멤버가 빠질 때의 공유 링크 (사용자 결정: A안)

공유 링크는 가진 사람이면 누구나 들어오는 방식이라, 팀에서 빠진 사람이 알고 있는 편집 링크로 다시 들어올 수 있다. 이를 막기 위해:

- 마이그레이션에서 `diagram_shares`에 `created_by INTEGER REFERENCES users(id) ON DELETE SET NULL`을 추가한다(기존 행은 그 다이어그램의 `owner_id`로 채운다). 공유 링크 생성 시 기록한다.
- **멤버 제거와 팀 나가기 때, 그 사람이 만든 그 팀 ERD의 공유 링크를 자동으로 취소**한다(`revoked_at`), 그리고 `collab.dropClients`로 그 링크로 들어온 연결을 끊는다.
- 관리자가 멤버를 제거할 때 확인 창에 **"이 팀 ERD의 편집자 링크도 모두 취소"** 체크박스를 둔다(기본 꺼짐). 켜면 그 팀 모든 ERD의 `editor` 링크를 취소하고 연결을 끊는다. 보기 전용 링크는 유지한다. API: `DELETE /api/workspaces/:id/members/:userId?revokeEditorLinks=1`.
- 공유 창의 링크 목록에 만든 사람을 표시한다.
- **ERD를 다른 공간으로 옮길 때 공유 링크는 유지**한다. *(설계자 결정: 이동은 관리자가 의도해서 하는 동작이고, 외부 협업자용 링크는 공간이 바뀌어도 필요하다.)*
- 테스트(4.6에 추가): 제거된 멤버가 만든 링크는 취소되고 그 링크로 재접속이 거부된다, 다른 사람이 만든 링크는 유지된다, 체크박스를 켜면 editor 링크만 모두 취소된다, 이동 후 링크가 유지된다.
- `/api/shared/:token`의 역할 계산(`api.ts:331`)도 공간 멤버 기준으로 바꾼다.

### 4.4 API

| 메서드·경로 | 권한 | 내용 |
|---|---|---|
| `GET /api/workspaces` | 로그인 | 내가 속한 공간 목록: `{id, kind, name, role, memberCount, diagramCount}`. 개인 공간이 맨 앞 |
| `POST /api/workspaces` `{name}` | 로그인 | 팀 생성, 만든 사람이 관리자 |
| `PATCH /api/workspaces/:id` `{name}` | 관리자 | 팀 이름 변경 |
| `DELETE /api/workspaces/:id` | 관리자 | 팀 삭제(ERD가 남아 있으면 409 `not_empty`) |
| `GET /api/workspaces/:id/members` | 멤버 | `{userId, username, role, addedAt}` |
| `POST /api/workspaces/:id/members` `{username, role?}` | 관리자 | 사용자명 정확히 일치하는 계정 추가. 없으면 404 `user_not_found`, 이미 있으면 409 |
| `PATCH /api/workspaces/:id/members/:userId` `{role}` | 관리자 | 역할 변경 |
| `DELETE /api/workspaces/:id/members/:userId` | 관리자, 또는 본인(나가기) | 제거 / 나가기 |
| `GET /api/diagrams?workspace=:id` | 멤버 | 그 공간의 ERD 목록(만든 사람, 수정 시각 포함). `workspace`가 없으면 개인 공간 |
| `POST /api/diagrams` `{name, data, workspaceId?}` | 멤버 | 지정한 공간(기본 개인 공간)에 생성 |
| `POST /api/diagrams/:id/move` `{workspaceId}` | 4.2 표 | 공간 이동 |
| `GET /api/trash?workspace=:id` | 멤버 | 그 공간의 휴지통 |

나머지 다이어그램 라우트(조회, 저장, 이름 변경, 삭제, 공유, 버전)는 경로와 응답을 바꾸지 않고 검사만 4.3으로 바꾼다. 다이어그램 조회 응답에 `workspaceId`를 추가한다. `docs/collab-protocol.md`의 API 표를 갱신한다.

### 4.5 화면

- **공간 전환:** 탐색기 맨 위에 현재 공간 이름과 드롭다운을 둔다. 목록: 개인 공간, 소속 팀들, 구분선, "+ 새 팀 만들기". 고른 공간은 localStorage에 기억한다.
  ```
  ┌ 탐색기 ─────────────────┐
  │ [👥 결제팀           ▾] [⚙] │   ⚙ = 팀 설정 (팀 공간일 때만)
  │ ▾ 다이어그램          [+] │
  │   주문 시스템   · hong     │   · 만든 사람
  │   회원          · kim      │
  │ ▸ 현재 다이어그램 트리      │
  └──────────────────────────┘
  ```
- **팀 설정 모달:** 팀 이름(관리자만 수정), 멤버 목록(사용자명, 역할, 추가 시각), 관리자에게는 사용자명 입력 + [추가], 역할 드롭다운, [제거]. 맨 아래 [팀 나가기], 관리자에게는 [팀 삭제](비어 있을 때만 활성, 아니면 이유 표시).
- **ERD 이동:** 다이어그램 행의 메뉴(이름 바꾸기·복제·삭제 옆)에 "다른 공간으로 옮기기…"를 추가한다. 옮길 수 있는 공간만 보여 준다.
- **새 다이어그램 / 저장:** 현재 고른 공간에 만든다. 샘플을 수정해 처음 저장할 때도 현재 공간에 저장한다.
- **다른 공간의 ERD를 열 때:** 마지막으로 연 다이어그램 복원(`erd_last_diagram_id`), 히스토리, MCP 등으로 다른 공간의 ERD가 열리면 공간 전환도 그 공간으로 맞춘다.
- **멤버에서 빠졌을 때:** 열린 편집기는 서버가 연결을 끊고, 기존 "접근 권한 없음" 처리로 빈 화면이 된다. 공간 목록을 다시 불러 그 팀을 목록에서 뺀다.
- **휴지통:** 현재 공간의 휴지통을 보여 준다. 영구 삭제 버튼은 관리자에게만 보인다.
- **모바일(보기 전용):** 서랍의 "다이어그램" 탭 위쪽에 같은 공간 전환을 둔다. 팀 설정·이동 메뉴는 숨긴다.

### 4.6 테스트

`tests/workspaces.test.mts`(서버 테스트, 임시 PGlite):

- 가입하면 개인 공간이 생긴다. 개인 공간에는 멤버를 추가할 수 없다.
- 팀 생성, 멤버 추가(없는 사용자명 404, 중복 409), 역할 변경, 제거. 마지막 관리자 보호.
- 멤버는 팀 ERD를 목록·조회·저장·삭제·되살리기·공유 링크 생성할 수 있고, 멤버가 아닌 사람은 404.
- 영구 삭제는 관리자만(멤버 403).
- 이동 규칙: 개인→팀(멤버면 가능), 팀→개인(관리자만), 팀→팀(꺼내는 팀의 관리자 + 넣는 팀의 멤버).
- 팀 삭제는 비어 있을 때만(휴지통 포함).
- 멤버 제거 후 그 사람의 WebSocket 연결이 끊기고 재접속이 거부된다.
- 마이그레이션: 계정·다이어그램이 있는 DB에 적용하면 각 계정에 개인 공간이 생기고 다이어그램이 그 공간으로 옮겨진다.
- 기존 테스트(`server.test.mts`, `access.test.mts`, `collab.test.mts`)는 개인 공간 기준으로 그대로 통과해야 한다.

## 5. 구현 단계

1. DB 마이그레이션, `access.ts` 공통 검사, 기존 라우트·동시편집 검사 교체(기존 테스트 통과 유지).
2. 공간·멤버 API, 공간 이동, 휴지통 범위, 즉시 연결 끊기.
3. 화면: 공간 전환, 팀 설정 모달, 이동 메뉴, 모바일 서랍.
4. 문서(`docs/collab-protocol.md`, README) 갱신, 배포.

## 6. 구현자에게 맡기는 부분

- 공간 전환 드롭다운과 팀 설정 모달의 세부 모양(기존 테마·컴포넌트 스타일을 따른다).
- 동시편집 역할 이름(`"owner"`를 그대로 쓸지 `"member"`로 바꿀지).
- 목록 API의 정렬·필드 세부.
