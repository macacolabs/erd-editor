# ERD 편집기

브라우저에서 바로 쓰는 ERD(개체-관계 다이어그램) 편집기입니다. VS Code처럼 생긴 작업 화면에서 엔티티와 관계를 그리고,
슈퍼타입·서브타입과 배타 관계를 표기하고, 팀원과 실시간으로 함께 편집한 뒤 SQL로 내보낼 수 있습니다.

## 주요 기능

**모델링**
- 엔티티, 컬럼(물리명·논리명·타입·PK·FK·NOT NULL·UNIQUE), 메모
- 관계선 8종(1:1 / 1:N, 식별 / 비식별, 필수 / 선택. 관계를 그을 때 자주 쓰는 6종을 고르고 나머지는 관계 설정에서 바꿈)과 외래키 자동 생성, 연결점·꺾임 위치 조정
- **슈퍼타입 / 서브타입**: 엔티티 안에 서브타입 영역을 그리는 Barker 방식 표기, 배타 / 포함 구분, 서브타입별 고유 속성,
  서브타입 상자에서 바로 관계선 연결
- **배타 관계(Exclusive arc)**: 같은 자식으로 들어오는 관계들을 호로 묶어 표시
- 속성 기호 표기 `#` 식별자 · `*` 필수 · `o` 선택 (아이콘 표기와 전환)

**작업 화면**
- 메뉴 바, 아이콘 줄, 탐색기(다이어그램·엔티티·서브타입 트리), 속성 패널, 상태 표시줄
- **문제 패널**: PK 누락, 이름 중복, 끊어진 외래키, 타입 불일치, 구분자 누락 등 ERD 검사와 빠른 수정
- **SQL 미리보기·내보내기**: MySQL 8 / PostgreSQL DDL, 편집하는 대로 갱신, 서브타입 변환 방식(통합 테이블 / 서브타입별 테이블) 선택
- **명령 팔레트**: `Ctrl+P` 엔티티로 이동, `Ctrl+Shift+P` 명령 실행
- 자동 정렬, PNG / SQL(MySQL·PostgreSQL) / JSON 내보내기, JSON 불러오기, 실행 취소 / 다시 실행
- 다크 / 라이트 테마, 한국어 / English

**협업**
- 회원가입·로그인, 서버에 다이어그램 저장(자동 저장)
- **팀 워크스페이스**: 계정마다 개인 공간이 있고, 팀을 만들어 멤버(관리자 / 멤버)를 사용자명으로 추가하면
  팀의 다이어그램을 모든 멤버가 함께 보고 고칩니다. 탐색기 맨 위에서 공간을 전환하고, 다이어그램을 다른 공간으로 옮길 수 있습니다.
  영구 삭제, 멤버 관리, 팀 밖으로 꺼내기는 관리자만 할 수 있습니다.
- 공유 링크(편집자 / 보기 전용) `/d/<토큰>`: 팀 밖의 사람에게 다이어그램 하나를 보여 줄 때 씁니다.
  멤버가 팀에서 빠지면 그 사람이 만든 링크는 자동으로 취소됩니다.
- WebSocket 실시간 동시편집, 접속자 표시, 다른 사람이 보고 있는 엔티티 표시
- **Claude 연결(MCP)**: Claude가 다이어그램을 읽고 직접 그립니다. 아래 "Claude 연결" 참고.

## 빠르게 시작하기

Node.js 24 이상이 필요합니다.

```bash
npm install
npm run dev          # http://localhost:3000/app
```

`npm run dev` 하나로 화면(Next.js), REST API(`/api/*`), 동시편집 WebSocket(`/ws/diagram/:id`)이 함께 뜹니다.
데이터베이스를 따로 설치하지 않아도 되며, 이 경우 내장 PostgreSQL(PGlite)이 `data/pglite/`에 저장됩니다.

| 명령 | 설명 |
|---|---|
| `npm run dev` | 개발 서버 (`PORT`로 포트 변경) |
| `npm run build` → `npm start` | 운영 빌드 후 실행 |
| `npm run dev:next` | 서버 기능 없이 화면만 실행 |
| `npm run check` | lint + 타입 검사 + 빌드 |

## 환경 변수

| 이름 | 기본값 | 설명 |
|---|---|---|
| `PORT` | `3000` | 서버 포트 |
| `HOST` | `0.0.0.0` | 바인딩 주소 (같은 네트워크의 팀원이 `http://<이 PC IP>:<PORT>/app`으로 접속 가능) |
| `DATABASE_URL` | (없음) | 지정하면 실제 PostgreSQL 사용. 예: `postgres://user:pass@host:5432/erd` |
| `PGLITE_DIR` | `data/pglite` | `DATABASE_URL`이 없을 때 내장 DB 저장 위치 |
| `PUBLIC_URL` | (없음) | 사람과 Claude가 접속하는 공개 주소(예: `https://erd.example.com`). 없으면 `/mcp`와 OAuth가 503 |
| `REGISTER_PER_HOUR` | `10` | 접속 주소(IP)마다 1시간에 만들 수 있는 계정 수. 같은 공유기를 쓰는 강의실에서는 수강생 수보다 크게 설정 |
| `MCP_LOCK_SECONDS` | `120` | Claude 편집 잠금이 편집 없이 유지되는 시간(초) |
| `MCP_ACCESS_TTL_MIN` / `MCP_REFRESH_TTL_DAYS` | `60` / `30` | OAuth 액세스 토큰(분) / 리프레시 토큰(일) 수명 |

로컬에서 PostgreSQL을 쓰려면:

```bash
docker run -d --name erd-db -e POSTGRES_PASSWORD=erd -e POSTGRES_DB=erd -p 5432:5432 postgres:17
DATABASE_URL=postgres://postgres:erd@localhost:5432/erd npm run dev
```

스키마는 서버가 시작할 때 자동으로 만듭니다.

## Claude 연결 (MCP)

`PUBLIC_URL`을 설정하면 `${PUBLIC_URL}/mcp`가 MCP 서버(Streamable HTTP)로 동작합니다. 편집기의 **MCP 연결** 창에 주소와 연결 상태가 나옵니다.

- **claude.ai 웹**: 설정 → 커넥터 → 사용자 지정 커넥터 추가에 `${PUBLIC_URL}/mcp`를 넣습니다. 열리는 창에서 ERD 편집기 계정으로 로그인하고
  허용하면 연결됩니다(OAuth, 보기 전용으로도 허용 가능). 연결된 앱은 MCP 연결 창에서 끊을 수 있습니다. claude.ai가 접속해야 하므로
  `PUBLIC_URL`은 인터넷에서 443 포트로 열려 있어야 합니다. 프록시(예: `tailscale funnel`) 뒤에서는 `TRUST_PROXY=1`을 꼭 설정하세요.
  그래야 OAuth·로그인 시도 제한이 접속자마다 따로 적용됩니다(설정하지 않으면 모든 접속자가 프록시 주소 하나로 보입니다).
- **Claude Code / Desktop**: MCP 연결 창에서 토큰을 발급해 표시되는 `claude mcp add …` 명령을 실행합니다.

Claude는 내 개인 공간과 소속 팀의 다이어그램을 다룹니다. 편집하려면 먼저 `start_editing`으로 그 다이어그램을 잠그고, 잠긴 동안에는
다른 Claude는 편집할 수 없으며 편집기는 보기 전용이 되고 "Claude 편집 중" 배너가 뜹니다. 배너의 **작업 중지**로 언제든 풀 수 있고,
편집 없이 `MCP_LOCK_SECONDS`가 지나도 풀립니다. 잠금을 시작할 때마다 직전 상태가 버전 기록에 "Claude 편집 전"으로 남습니다.

## 배포

WebSocket 연결을 계속 유지해야 하므로 상시 실행되는 Node 서버(Railway, Render, Fly.io, VM 등)에 배포합니다.
Vercel 같은 서버리스 환경은 동시편집에 쓸 수 없습니다. HTTPS 프록시 뒤에 둘 때는 WebSocket 업그레이드를 전달하고
`X-Forwarded-Proto: https`를 설정해야 세션 쿠키에 `Secure`가 붙습니다.

Docker로 실행하려면 `.env`에 `POSTGRES_PASSWORD`를 두고 외부 볼륨을 만든 뒤 compose로 띄웁니다.
앱은 `127.0.0.1:3000`에만 열리므로, 다른 기기에서는 HTTPS 프록시(예: `tailscale serve` / `tailscale funnel`)를 거쳐 접속합니다.
프록시 뒤에서는 `.env`에 `TRUST_PROXY=1`과 `ALLOWED_ORIGINS=https://<공개 주소>`를 설정합니다.

```bash
docker volume create erd-pgdata
docker compose up -d --build
```

## 단축키

| 키 | 동작 |
|---|---|
| `Ctrl+P` / `Ctrl+Shift+P` | 이동 / 명령 팔레트 |
| `Ctrl+S` | 서버에 저장 |
| `Ctrl+Z`, `Ctrl+Y` | 실행 취소, 다시 실행 |
| `Ctrl+B` / `Ctrl+J` | 사이드바 / 하단 패널 표시 |
| `Delete` / `Esc` | 선택 항목 삭제 / 선택 해제 |
| 캔버스 빈 곳 더블클릭 | 메모 추가 |

## 기술 스택

Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS v4, React Flow(@xyflow/react), zustand,
Node.js HTTP + `ws`, PostgreSQL(`pg`) / PGlite.

## 폴더 구조

```
server/                 서버: index.ts(진입점) api.ts(REST) collab.ts(동시편집) auth.ts db.ts access.ts doc-format.ts
src/app/                라우트: /app(편집기), /d/[token](공유 링크), theme.css(디자인 토큰)
src/components/erd/     편집기
  workbench/            메뉴 바, 아이콘 줄, 사이드바, 속성 패널, 하단 패널, 명령 팔레트, 상태 표시줄
  nodes/ edges/         캔버스의 엔티티·메모 노드, 관계선·배타 호
  doc.ts ops.ts         문서 연산과 동시편집용 연산 재생
  lint.ts               ERD 검사 규칙
  subtype-physical.ts   서브타입 → 테이블 변환
docs/collab-protocol.md API·동시편집 프로토콜
```


## License

[MIT](LICENSE)
