# MCP 서버 + OAuth 인증 설계

작성일: 2026-12-02 · 상태: 검토 대기

## 1. 목적과 배경

claude.ai 웹의 커스텀 커넥터로 이 ERD 편집기를 연결해서, Claude가 사용자의 다이어그램을 **읽고 직접 그려 넣을 수 있게** 한다.
연결은 커넥터의 "연결" 버튼 → 이 앱의 로그인 → "Claude에 접근 허용" 승인 화면 → 연결 완료 순서로 이루어져야 한다(OAuth).
Claude가 그린 내용은 편집기를 열어 둔 사람의 화면에 실시간으로 나타나야 한다.

현재 상태:

- MCP 토큰 발급 UI(`McpModal.tsx`)와 API(`/api/mcp-tokens`), 테이블(`mcp_tokens`)은 있지만 `/mcp` 엔드포인트와 토큰 검증 코드는 없다(404).
- 서버는 프레임워크 없는 Node HTTP 서버(`server/index.ts`)이고, REST 라우터는 정규식 라우트 표(`server/api.ts`)다.
- 계정: `users`(scrypt 해시), 쿠키 세션 `erd_sid`(`server/auth.ts`). 로그인 시도 제한기(`server/rate-limit.ts`)가 있다.
- 쓰기 경로: `collab.commitDoc(id, doc, { baseVersion, userId })`가 문서 전체를 받아 `diffDocs`로 차이를 계산하고, op 로그에 기록한 뒤 열린 편집기에 `patch` op로 방송한다(`server/collab.ts:423`). `collab.current(id)`는 살아 있는 최신 문서와 버전을 준다.
- 문서 연산 순수 함수(`src/components/erd/doc.ts`), 검증(`validate.ts`), SQL 생성(`sql.ts`), ERD 검사(`lint.ts`), DDL 가져오기(`ddl-import.ts`)는 서버에서도 import할 수 있다(서버가 이미 `doc.ts`, `validate.ts`, `sync.ts`를 import한다).
- 배포: Docker compose(`erd-app`, `erd-db`, 앱은 `127.0.0.1:3000`), Tailscale Funnel(`tailscale funnel --bg 3000`)로 `https://<호스트>.ts.net` 전체를 인터넷에 공개 중(443 포트, 2026-12-02 사용자가 승인해 켬). `.env`에 `TRUST_PROXY=1`이 설정되어 있다. 저장소의 `compose.yaml` 주석은 아직 `tailscale serve`(tailnet 전용) 기준이므로 이번 작업에서 Funnel 기준으로 고친다.

## 2. 목표 / 비목표 / 반목표

**목표**

1. claude.ai 웹 커스텀 커넥터에서 OAuth로 연결된다. Claude Code / Claude Desktop도 같은 `/mcp`에 연결된다(OAuth 또는 기존 고정 토큰).
2. Claude가 다이어그램 목록, 내용, SQL, 검사 결과를 읽을 수 있다.
3. Claude가 다이어그램 생성, 엔티티·컬럼·관계·서브타입·메모 추가·수정·삭제, DDL 반영, 자동 정렬을 할 수 있다.
4. Claude의 편집은 동시편집 경로를 거쳐 열린 편집기에 실시간으로 나타나고, op 로그와 버전 기록에 남는다.
5. 사용자가 연결된 앱을 보고 연결을 끊을 수 있다(즉시 무효화).
6. 한 다이어그램은 한 번에 Claude 하나만 고칠 수 있고, 그동안 사람의 편집기는 보기 전용이 된다. 잠금은 시간이 지나거나 [작업 중지]로 풀린다(5.5.1).

**비목표**

- OpenID Connect(id_token, userinfo), 외부 로그인(Google 등).
- 공유 링크로 받은 다이어그램을 MCP로 다루는 것. MCP가 다루는 범위는 **연결한 사람이 접근할 수 있는 공간(개인 공간 + 소속 팀)의 다이어그램**이며, 팀 워크스페이스 설계(별도 문서, 이 작업보다 먼저 구현)를 따른다. 이 문서의 "토큰 주인 소유" 검사는 그 설계의 접근 검사 함수로 바꿔 적용한다.
- 회원가입 제한(초대 코드 등). 앱은 Funnel로 공개되어 있어 PC가 켜져 있는 동안 누구나 가입할 수 있지만, 사용자가 이 위험을 알고 받아들였다(2026-12-02).
- 여러 서버 인스턴스 지원(현재 구조가 단일 인스턴스다).
- MCP 리소스·프롬프트 기능. 도구(tools)만 제공한다.

**반목표** (동작하더라도 실패로 보는 것)

- Claude의 편집이 사람이 동시에 하던 편집을 덮어써서 사라지게 하는 것.
- MCP용 토큰으로 일반 REST API(`/api/*`)나 세션 권한을 얻을 수 있는 것.
- Claude가 실수로 망친 다이어그램을 되돌릴 방법이 없는 것.
- 승인 화면 없이 토큰이 발급되는 것(CSRF, 오픈 리다이렉트 포함).

## 3. 제약

- MCP 인증 규격 2025-11-25판을 따른다(2025-06-18판 클라이언트와도 호환되게 한다).
  - 보호 리소스 메타데이터(RFC 9728) 필수, `authorization_servers` 포함.
  - 401 응답에 `WWW-Authenticate: Bearer resource_metadata="…", scope="…"`.
  - 인증 서버 메타데이터(RFC 8414), `code_challenge_methods_supported: ["S256"]` 필수(없으면 클라이언트가 중단한다).
  - PKCE S256 필수, `resource` 파라미터(RFC 8707)를 받아 토큰의 audience로 묶고 `/mcp`에서 검증한다.
  - 공개 클라이언트의 리프레시 토큰은 교체(rotation)해야 한다.
- claude.ai 조건: 공개 HTTPS 443 포트, 콜백 `https://claude.ai/api/mcp/auth_callback`. 클라이언트 등록은 "Claude 공개 ID / 자동 등록 / 직접 만든 클라이언트" 중 하나이며, 앞의 두 방식이 각각 Client ID Metadata Document(CIMD)와 동적 등록(DCR, RFC 7591) 중 무엇을 쓰는지는 도움말에 나와 있지 않다. 그래서 **둘 다 지원한다.**
- 프록시(Funnel) 뒤에서 동작한다. 발급자(issuer)와 리소스 URL은 요청 헤더가 아니라 환경 변수 `PUBLIC_URL`로 고정한다(헤더 위조로 메타데이터가 바뀌지 않게).
- 새 의존성은 `@modelcontextprotocol/sdk`와 `zod`(SDK 도구 스키마용)만 추가한다. OAuth는 직접 구현한다.

## 4. 접근 방식

| 방식 | 내용 | 결과 |
|---|---|---|
| **A. OAuth 인증 서버를 앱 안에 직접 구현** | 기존 계정·세션 재사용, 승인 화면은 Next.js 페이지, 토큰은 불투명 랜덤 문자열을 해시해 DB에 저장 | **선택함.** 사용자 요청인 "웹에서 연결 버튼으로 쓰는 경험"을 그대로 만들고, 프레임워크 없는 현재 서버 구조와 가장 잘 맞는다. |
| B. `oidc-provider` 라이브러리 | 규격 세부를 라이브러리에 맡김 | 의존성이 크고, 직접 만든 라우터·세션과 연결하는 코드가 A만큼 길어진다. |
| C. OAuth 없이 고정 토큰 헤더 | claude.ai 커넥터의 요청 헤더에 기존 MCP 토큰을 붙여 넣음 | 가장 싸지만 토큰 복사가 필요하고 만료가 없다. 사용자가 A를 골랐다. 다만 고정 토큰 검증은 Claude Code용으로 함께 구현한다. |

진행 순서(위험 분리): MCP 도구 + 고정 토큰 인증 먼저 → OAuth를 얹는다. 1단계가 끝나면 Claude Code로 실제 연결을 확인할 수 있다.

## 5. 설계

### 5.1 전체 구조

```
claude.ai ──HTTPS──> Funnel ──> erd-app (server/index.ts)
                                   ├─ /.well-known/oauth-protected-resource[/mcp]   (mcp-oauth.ts)
                                   ├─ /.well-known/oauth-authorization-server       (mcp-oauth.ts)
                                   ├─ /oauth/register, /oauth/token, /oauth/revoke  (mcp-oauth.ts)
                                   ├─ /oauth/authorize  → Next 페이지(로그인 + 승인 화면)
                                   ├─ /api/oauth/*      → 승인 화면이 쓰는 REST (api.ts)
                                   ├─ /mcp              → MCP Streamable HTTP (mcp.ts)
                                   │     └─ 도구 → mcp-tools.ts → doc.ts 순수 함수 → collab.commitDoc
                                   └─ 기존 /api/*, /ws/diagram/:id, Next 페이지
```

새 서버 파일:

- `server/mcp-oauth.ts`: 메타데이터, 클라이언트 등록(DCR, CIMD), 승인 코드, 토큰 발급·갱신·폐기, 토큰 검증 함수.
- `server/mcp.ts`: `/mcp` 요청 처리. Bearer 토큰 검증 후 SDK의 `StreamableHTTPServerTransport`를 **상태 없는 모드**(`sessionIdGenerator: undefined`)로 요청마다 만들어 처리한다.
- `server/mcp-tools.ts`: 도구 정의와 구현(HTTP와 무관한 순수 로직, 테스트 대상).

`server/index.ts`의 요청 처리 순서: `/.well-known/*`, `/oauth/*`(authorize 제외), `/mcp` → 기존 `api` → Next.

### 5.2 환경 변수

| 이름 | 기본값 | 설명 |
|---|---|---|
| `PUBLIC_URL` | 없음 | 외부에서 보이는 앱 주소(예: `https://erd.example.ts.net`). 없으면 MCP·OAuth 엔드포인트가 503과 설정 안내를 돌려준다. compose와 `.env`에 추가한다. |
| `MCP_ACCESS_TTL_MIN` | 60 | 액세스 토큰 수명(분) |
| `MCP_REFRESH_TTL_DAYS` | 30 | 리프레시 토큰 수명(일). 사용할 때마다 새로 발급(교체)한다. |
| `MCP_LOCK_SECONDS` | 120 | Claude 편집 잠금이 쓰기 없이 유지되는 시간(초, 5.5.1) |

리소스 식별자(canonical URI)는 `${PUBLIC_URL}/mcp`, 발급자는 `PUBLIC_URL`이다.

### 5.3 DB (마이그레이션 추가, `server/db.ts`의 번호 매긴 마이그레이션 방식)

```sql
CREATE TABLE oauth_clients (
  id TEXT PRIMARY KEY,                 -- DCR: 랜덤 문자열, CIMD: 메타데이터 문서 URL
  kind TEXT NOT NULL CHECK (kind IN ('dcr', 'cimd')),
  name TEXT NOT NULL,
  redirect_uris JSONB NOT NULL,
  secret_hash TEXT,                    -- DCR에서 client_secret_post를 요청한 경우만
  metadata JSONB NOT NULL,             -- 받은 등록 정보 / 문서(로고 URI 등 표시용)
  fetched_at TIMESTAMPTZ,              -- CIMD 캐시 시각
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE oauth_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,        -- S256만
  resource TEXT NOT NULL,
  scope TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,     -- 발급 후 60초
  used_at TIMESTAMPTZ
);
CREATE TABLE oauth_grants (            -- "연결된 앱" 한 줄 = 사용자 × 클라이언트 승인 1건
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  resource TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
);
CREATE TABLE oauth_tokens (
  token_hash TEXT PRIMARY KEY,
  grant_id INTEGER NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ                  -- refresh: 교체되면 기록(재사용 감지)
);
```

토큰과 코드는 `randomToken()`(32바이트 base64url)으로 만들고 `sha256`만 저장한다(세션과 같은 방식).
기존 `mcp_tokens`(고정 토큰)는 그대로 두고 `/mcp`에서 함께 받는다.

### 5.4 OAuth 흐름

1. **발견:** Claude가 `/mcp`를 토큰 없이 호출 → 401과 `WWW-Authenticate: Bearer resource_metadata="${PUBLIC_URL}/.well-known/oauth-protected-resource/mcp", scope="erd:read erd:write"`.
   - 보호 리소스 메타데이터: `{ resource: "${PUBLIC_URL}/mcp", authorization_servers: [PUBLIC_URL], scopes_supported: ["erd:read","erd:write"], bearer_methods_supported: ["header"] }`. 경로가 붙은 형태와 붙지 않은 형태(`/.well-known/oauth-protected-resource`) 모두 같은 문서를 준다.
   - 인증 서버 메타데이터: `issuer`, `authorization_endpoint: /oauth/authorize`, `token_endpoint: /oauth/token`, `registration_endpoint: /oauth/register`, `revocation_endpoint: /oauth/revoke`, `response_types_supported: ["code"]`, `grant_types_supported: ["authorization_code","refresh_token"]`, `code_challenge_methods_supported: ["S256"]`, `token_endpoint_auth_methods_supported: ["none","client_secret_post"]`, `scopes_supported`, `client_id_metadata_document_supported: true`.
2. **클라이언트 등록**
   - DCR(`POST /oauth/register`): `redirect_uris`(필수, https 또는 localhost만), `client_name`, `token_endpoint_auth_method`(none 기본). 응답 201 + `client_id`(+ 요청 시 `client_secret`). IP당 시간당 20회 제한.
   - CIMD: `client_id`가 `https://` URL이면 그 문서를 가져온다. 제한: https만, 5초 제한, 64KB 이하, 리다이렉트 따라가지 않음, 사설·루프백·링크로컬 IP로 해석되는 호스트 거부(SSRF 방지), 문서의 `client_id`가 URL과 정확히 같아야 함. 24시간 캐시.
3. **승인 요청** `GET /oauth/authorize?response_type=code&client_id&redirect_uri&code_challenge&code_challenge_method=S256&state&scope&resource`
   - 서버가 먼저 검증한다: 클라이언트 존재(또는 CIMD 조회), `redirect_uri`가 등록값과 정확히 일치. **이 둘이 틀리면 리다이렉트하지 않고 오류 페이지를 보여 준다**(오픈 리다이렉트 방지). 나머지 오류(PKCE 없음, `S256` 아님, `resource` ≠ `${PUBLIC_URL}/mcp`, 모르는 scope)는 `redirect_uri`로 `error=`와 `state`를 돌려준다.
   - 검증을 통과하면 Next 페이지 `src/app/oauth/authorize/page.tsx`가 렌더링된다. 로그인하지 않았으면 같은 페이지에서 기존 로그인 폼(AuthModal의 폼 부분 재사용)을 보여 준다.
   - 승인 화면 내용: 클라이언트 이름과 도메인(CIMD면 URL 호스트, DCR이면 "자동 등록된 앱" 표시와 redirect 호스트), 로그인한 계정, [허용] [거부].
   - 권한: "다이어그램 읽기"는 항상 포함하고, "다이어그램 편집"은 요청된 경우 체크된 상태로 보여 준다. 사용자가 체크를 풀면 읽기 전용으로 승인한다. 줄어든 scope는 `request_id` 서명 범위 밖의 승인 입력으로 받되, 요청된 scope의 부분집합인지 서버가 검사한다. grant와 토큰 응답의 `scope`, McpModal의 연결된 앱 목록에 줄어든 값이 나온다. *(설계자 결정)*
   - 승인 페이지의 로그인 폼은 **로그인만** 보여 준다(회원가입 탭 없음). 계정이 없으면 "앱에서 먼저 가입하세요" 링크를 둔다.
4. **승인** `POST /api/oauth/approve` (세션 쿠키 필요, 동일 출처 검사: `Origin`이 `PUBLIC_URL`과 같아야 함 + 승인 요청 파라미터를 서버가 서명한 일회용 `request_id`로 주고받는다). 성공하면 `{ redirect: "<redirect_uri>?code=…&state=…&iss=<issuer>" }`를 돌려주고 페이지가 이동한다. 거부도 같은 경로로 `error=access_denied`.
   - 같은 사용자 × 클라이언트의 기존 grant가 있으면 새 grant를 만들고 이전 grant의 토큰은 유지한다(서로 다른 대화·기기에서 연결할 수 있으므로).
5. **토큰** `POST /oauth/token` (`application/x-www-form-urlencoded`)
   - `authorization_code`: 코드 일회성(재사용 시 그 코드로 만든 grant 폐기), 만료 60초, `client_id`·`redirect_uri` 일치, `code_verifier` S256 검증, `resource` 일치. 응답: `access_token`, `token_type: "Bearer"`, `expires_in`, `refresh_token`, `scope`.
   - `refresh_token`: 교체 발급, 이전 리프레시 토큰은 `used_at` 기록. 이미 쓴 리프레시 토큰이 다시 오면, **사용 후 30초 이내면 새 토큰 쌍을 한 번 더 발급**하고(응답 유실 후 재시도, 동시 갱신 대비), 30초가 지났으면 grant 전체를 폐기한다(탈취 감지). `resource`가 오면 일치 검사. *(설계자 결정: 엄격한 즉시 폐기는 네트워크 재시도 한 번에 연결이 조용히 끊기는 문제가 있다.)*
   - 오류 형식은 RFC 6749(`{"error":"invalid_grant"}` 등), `Cache-Control: no-store`. IP당 분당 60회 제한.
6. **폐기** `POST /oauth/revoke`(RFC 7009): 토큰이 속한 grant를 폐기. 항상 200.
7. **`/mcp` 인증:** `Authorization: Bearer <토큰>` → (a) `oauth_tokens`에서 access 종류, 미만료, grant 미폐기, grant.resource == `${PUBLIC_URL}/mcp` 확인, 또는 (b) `mcp_tokens` 고정 토큰(scope는 `erd:read erd:write`로 취급). 실패는 401 + `WWW-Authenticate`(5.4-1과 같은 값, `error="invalid_token"` 추가). 쓰기 도구를 `erd:read`만 가진 토큰으로 부르면 도구 오류로 "쓰기 권한 없음"을 돌려준다. `last_used_at`은 분 단위로만 갱신한다.
   - MCP 토큰은 `/api/*`에서 받지 않는다(세션 쿠키만 받는 기존 코드 그대로).

### 5.5 MCP 도구

모든 도구는 토큰 주인이 접근할 수 있는 공간(개인 공간 + 소속 팀)에 있고 휴지통에 없는 다이어그램만 다룬다. `list_diagrams`는 공간별로 묶어 보여 주고, `create_diagram`은 만들 공간(기본: 개인 공간)을 받는다. 다이어그램은 숫자 `diagram_id`로, 엔티티는 **이름**(물리명, 대소문자 무시) 또는 id로 지정한다. 결과는 사람이 읽을 요약 텍스트와 구조화된 JSON(`structuredContent`)을 함께 준다.

읽기 (`erd:read`):

| 도구 | 설명 |
|---|---|
| `list_diagrams` | id, 이름, 엔티티 수, 수정 시각 |
| `get_diagram` | 엔티티(컬럼, 서브타입 그룹), 관계, 메모를 Claude가 읽기 좋은 압축 형태로. 좌표는 기본 제외(`include_layout`으로 포함) |
| `get_sql` | `dialect`(mysql / postgresql), 서브타입 변환 방식 선택. 기존 `sql.ts` 사용 |
| `check_diagram` | `lint.ts` 검사 결과(PK 누락, 끊어진 FK 등) |

쓰기 (`erd:write`):

| 도구 | 설명 |
|---|---|
| `create_diagram` | 이름, 선택적으로 DDL을 받아 새 다이어그램 생성 |
| `add_entity` / `update_entity` / `delete_entity` | 물리명, 논리명, 설명, 색상, 컬럼 목록(추가 시 한 번에) |
| `add_column` / `update_column` / `delete_column` | 타입, 크기, PK, NOT NULL, UNIQUE, 기본값 등 |
| `add_relationship` / `update_relationship` / `delete_relationship` | 1:1 / 1:N, 식별 / 비식별, 필수 / 선택. FK 자동 생성은 기존 `addRelationship` 동작 그대로 |
| `add_subtype_group` / `add_subtype` / 수정·삭제 | 배타 / 포함, 서브타입 컬럼 |
| `add_memo` / `update_memo` / `delete_memo` | |
| `apply_ddl` | `CREATE TABLE …` DDL을 받아 **이름이 겹치지 않는 테이블만 새 엔티티로 추가**한다(`ddl-import.ts`의 `importDdl` 결과에서 골라 옮긴다). 이름이 겹치는 테이블은 건너뛰고 결과에 "이미 있음, update 도구로 수정하라"고 알려 준다. DDL의 FK는 새 테이블끼리, 그리고 새 테이블에서 기존 엔티티로 향하는 것만 관계로 만든다. *(설계자 결정: 기존 엔티티와 병합하면 논리명·서브타입·자동 FK 컬럼이 사라지거나 중복될 위험이 크다. 기존 엔티티 수정은 세분화된 도구로만 한다.)* |
| `auto_layout` | 기존 자동 정렬 |

쓰기 구현 공통 절차 (`mcp-tools.ts`):

1. `collab.current(id)`로 최신 문서와 버전을 얻는다.
2. `doc.ts` 순수 함수로 새 문서를 만든다. 새 엔티티 좌표가 없으면 기존 엔티티들의 경계 상자 오른쪽 빈 곳에 둔다.
3. `validateDoc`으로 검증한다. 실패하면 도구 오류(무엇이 틀렸는지 포함)를 돌려준다.
4. `collab.commitDoc(id, doc, { baseVersion, userId })`. `VersionConflict`면 1번부터 최대 3번 다시 한다(그 사이 사람이 고친 내용 위에 Claude의 변경을 다시 적용하므로 사람의 편집을 덮어쓰지 않는다).
5. 결과로 바뀐 내용 요약과 새 버전을 돌려준다.

되돌리기 안전장치: Claude가 편집 잠금을 새로 얻을 때(5.5.1, 연장은 제외) 그 직전 상태를 버전 기록에 `before_mcp` 이유로 저장한다. 사용자는 버전 기록에서 이 항목을 복원해 그 작업을 통째로 되돌릴 수 있다. (`history.ts`의 `VersionReason`에 `before_mcp` 추가, 히스토리 UI에 "Claude 편집 전" 라벨.)

### 5.5.1 편집 잠금 (사용자 결정: 다이어그램당 Claude 하나)

여러 Claude가 같은 다이어그램을 동시에 고치거나, Claude의 여러 단계 작업 도중에 사람이 같은 엔티티를 고쳐서 작업 흐름이 꼬이는 것을 막는다. **MCP 연결 수는 제한하지 않고**, 다이어그램 하나에 대한 쓰기만 한 번에 Claude 하나로 제한한다. 읽기 도구는 잠금과 관계없이 항상 동작한다.

- **작업 표:** 같은 사람이 대화 두 개에서 Claude를 쓰면 액세스 토큰이 같아서 구분할 수 없다. 그래서 잠금은 토큰이 아니라 `start_editing`이 발급하는 **작업 표(edit token)**로 식별한다.
- **도구:**
  - `start_editing(diagram_id)` → `{ edit_token, expires_in }`. 이미 다른 작업 표로 잠겨 있으면 도구 오류: "hong의 Claude가 작업 중, 약 N초 뒤 해제". 자기 작업 표로 다시 부르면 연장만 한다.
  - 모든 쓰기 도구는 `edit_token` 입력이 필수다. 표가 없거나 맞지 않으면 "먼저 start_editing을 호출하라"는 오류를 돌려준다.
  - `finish_editing(diagram_id, edit_token)`: 잠금 해제.
  - `create_diagram`은 잠금 없이 만들고, 만든 다이어그램의 작업 표를 함께 돌려준다(바로 이어서 그릴 수 있게).
  - 도구 설명에 "여러 단계 편집 전에 start_editing, 끝나면 finish_editing"을 적어 Claude가 순서를 따르게 한다.
- **시간 제한:** 쓰기가 성공할 때마다 `MCP_LOCK_SECONDS`(기본 120초)로 연장한다. 그동안 쓰기가 없으면 자동으로 풀린다. 잠금은 서버 메모리에 둔다(단일 인스턴스). 서버가 재시작되면 모두 풀린다.
- **사람 편집기:**
  - 잠금 상태가 바뀌면 `collab.notify(id, { type: "lock", holder: { username, clientName } | null, expiresAt })`로 방송한다. 새로 접속한 클라이언트는 접속 응답에서 현재 잠금 상태를 받는다.
  - 클라이언트는 잠금 중에 편집기를 읽기 전용으로 만들고 캔버스 위에 배너를 띄운다: "Claude 작업 중 (hong의 연결) · N초 후 자동 해제 [작업 중지]". 스토어의 읽기 전용 상태에 세 번째 원인(`lockReadOnly`)을 더한다(`shareReadOnly`, `deviceReadOnly`와 같은 방식). Claude의 변경은 실시간으로 보인다.
  - 서버도 강제한다: 잠금 중 사람 클라이언트의 op는 `nack`(`code: "locked"`), REST 저장(`commitDoc` 경로)은 423 `locked`. 잠금 직전에 보낸 사람의 op가 늦게 도착해 거부될 때 클라이언트가 그 op를 버리고 서버 상태로 맞추는지 확인하고, 아니면 처리를 추가한다. *(구현자 확인 사항)*
- **[작업 중지]:** 그 다이어그램 공간의 멤버면 누구나 누를 수 있다. `POST /api/diagrams/:id/lock/release` → 잠금 해제, 방송, 그 작업 표를 "중지됨"으로 기록한다. 중지된 표로 쓰기가 오면 "사용자가 작업을 중지했습니다"라는 별도 오류를 돌려주어 Claude가 멈추고 사용자에게 알리게 한다(새로 `start_editing`하는 것은 막지 않는다).
- **테스트(`mcp-tools.test.mts`, `mcp.test.mts`에 추가):** 두 번째 작업 표의 쓰기 거부와 안내 문구, 서로 다른 다이어그램은 동시에 가능, 시간 만료 후 자동 해제, 쓰기마다 연장, `finish_editing`, 잠금 중 사람 op `nack locked`와 REST 저장 423, [작업 중지] 후 기존 표의 쓰기가 "중지됨" 오류, 잠금 방송과 접속 시 잠금 상태 전달, 잠금 획득 시 `before_mcp` 체크포인트.

편집기 표시: `commitDoc`의 op는 `userId`를 남긴다. 열린 편집기에서는 원격 변경으로 보인다(기존 동작). 별도 "Claude가 편집 중" 표시는 이번 범위가 아니다.

### 5.6 UI 변경

- `McpModal.tsx`:
  - 맨 위에 "claude.ai 웹에서 연결하기" 안내: 커넥터 URL `${PUBLIC_URL}/mcp`를 복사 버튼과 함께 보여 준다.
  - "연결된 앱" 목록(`GET /api/oauth/grants`): 앱 이름, 권한, 연결 시각, 마지막 사용, [연결 끊기](`DELETE /api/oauth/grants/:id`).
  - 기존 고정 토큰 발급은 "Claude Code / Desktop용 토큰"으로 이름을 바꿔 아래에 둔다.
- 승인 페이지 `src/app/oauth/authorize/page.tsx`: 데스크톱·모바일 모두 한 열로 읽히는 단순 카드. 기존 테마 토큰 사용.
- README의 "MCP 토큰 발급(엔드포인트 준비 중)"을 실제 연결 방법으로 바꾼다. `docs/collab-protocol.md`에 OAuth·MCP 엔드포인트 표를 추가한다.

### 5.7 테스트

기존 방식(`tests/*.test.mts`, 서버 테스트는 임시 PGlite)으로:

- `tests/oauth.test.mts`: 메타데이터 내용, DCR 등록과 redirect 검증, authorize 파라미터 오류(잘못된 redirect는 리다이렉트 안 함), PKCE 실패, 코드 재사용 → grant 폐기, 리프레시 교체와 재사용 감지, `resource` 불일치 거부, 폐기 후 `/mcp` 401, 만료 토큰 401, CIMD 문서 검증(로컬 테스트 서버, 사설 IP 차단 로직은 해석 함수 단위로).
- `tests/mcp-tools.test.mts`: 각 도구의 문서 변경 결과, 이름으로 엔티티 지정, 검증 실패 메시지, `VersionConflict` 재시도, 남의 다이어그램 접근 거부, 읽기 전용 토큰의 쓰기 거부, `before_mcp` 체크포인트 생성 조건.
- `tests/mcp.test.mts`: 실제 HTTP로 `initialize` → `tools/list` → `tools/call`, 401 응답의 `WWW-Authenticate` 형식, 열린 WebSocket 방에 `patch` op가 방송되는지.
- 수동 확인: 배포 후 claude.ai에서 커넥터를 추가해 연결, 다이어그램 읽기, 엔티티 추가가 열린 편집기에 나타나는지.

## 6. 구현 단계

1. **MCP 도구 + 고정 토큰 인증**: `mcp-tools.ts`, `mcp.ts`, `/mcp` 라우팅, `mcp_tokens` 검증, `before_mcp` 체크포인트. → Claude Code로 연결 확인.
2. **OAuth 서버**: 마이그레이션, 메타데이터, DCR, CIMD, authorize 검증, 승인 페이지와 API, token, revoke, `/mcp`의 OAuth 토큰 검증.
3. **UI와 문서**: McpModal 개편(연결된 앱), README·프로토콜 문서, `PUBLIC_URL`을 compose와 `.env`에 추가.
4. **배포와 실제 연결 확인**: 컨테이너 재배포 후 claude.ai 커넥터로 연결.

## 7. 구현자에게 맡기는 부분

- 도구 입력 스키마의 세부 필드명과 설명 문구(Claude가 이해하기 쉽게).
- `get_diagram` 압축 형식의 구체적인 모양.
- 승인 페이지의 세부 레이아웃.
- CIMD에서 DNS 해석 후 IP 검사를 구현하는 방법(해석된 주소로 직접 연결해 DNS 재바인딩을 막는 방식 권장).
