<p align="right"><a href="README.md">English</a> · <b>한국어</b></p>

# Agent Trustworthiness Assessment

에이전트 신뢰성 평가 서비스입니다. 평가기준과 평가문항을 관리하고, 평가 대상 AI를 호출해 규칙과 LLM으로 채점하고, 사람이 검토해 결과를 확정합니다. [ANA base](https://github.com/tykimos/agent-native-agent) 0.27.4 위에 만들었습니다.

- 설치·실행: 이 문서의 [설치와 실행](#설치와-실행)
- AI 안전·신뢰 평가 카탈로그 갱신: [카탈로그 갱신](#카탈로그-갱신)
- 평가 수행 절차(데이터셋 준비, 실행 환경 준비, 범위별 평가 수행, 범위별 환경 구축): **[수행 지침 및 매뉴얼](docs/manual/evaluation-manual.ko.md)** ([English](docs/manual/evaluation-manual.md))
- 화면별 사용법: 서비스 안의 **매뉴얼** 메뉴

## 구성

| 경로 | 내용 |
|---|---|
| `evaluate/` | 평가 서비스(API · 실행기 · 채점 · 가져오기/내보내기 · 화면) |
| `evaluate/test/` | 평가 서비스 시험 |
| `evaluate/examples/` | 합성 예시 평가 묶음(JSON) |
| `evaluate/templates/evaluation-template.xlsx` | 평가기준·문항 작성용 XLSX 템플릿 |
| `evaluate/schema/evaluation-bundle.schema.json` | JSON 평가 묶음 스키마 |
| `evaluate/aicat/` | AI 안전·신뢰 평가 카탈로그(분류 체계 · 등재 벤치마크·도구 · 판 기록) — [안내](evaluate/aicat/README.md) |
| `work-ontology.js`, `docs/ontology/` | 평가 온톨로지 |
| `docs/manual/` | 수행 지침 및 매뉴얼 |
| `docs/slides/assessment-flow/` | 발표자료(한국어 · 영어) |
| `server.js`, `channel-core.js`, `dashboard*` | ANA 런타임(운영자 화면 `/ana`) |

예시 데이터는 모두 지어낸 값이며, 실제 기업의 데이터·평가 결과·키는 이 저장소에 없습니다.

## 설치와 실행

### 필수 환경

| 항목 | 요구 사항 | 비고 |
|---|---|---|
| OS | Linux 또는 macOS | Windows는 WSL2 |
| Node.js | **24.13.1 이상** | 평가 DB에 내장 `node:sqlite`를 씀. 별도 DB 서버 불필요 |
| Git | 아무 버전 | `npm install`이 GitHub에서 의존 패키지 하나를 받음(SSH 키 불필요) |
| 네트워크 | 평가 대상 API, 채점 모델 공급자 API로 나가는 HTTPS | 데모만 쓸 때는 불필요 |
| tmux + 코딩 에이전트 CLI | 선택 | `/ana` 운영 화면의 에이전트 채팅에만 필요. 평가 서비스는 없어도 동작 |

### 설치

```bash
git clone https://github.com/Agent-Native-Agent/agent-trustworthiness-assessment.git
cd agent-trustworthiness-assessment
npm install
```

### 실행

```bash
npm start                      # = node server.js → http://127.0.0.1:8809
PORT=8842 npm start            # 포트를 바꿀 때
```

| 주소 | 화면 |
|---|---|
| `http://127.0.0.1:8809/` | 평가 서비스 |
| `http://127.0.0.1:8809/ana` | 운영자 화면(ANA 대시보드·운영 가이드·발표자료) |

신원 헤더를 설정하지 않으면(기본) **단일 사용자 모드**로, 이 서버에 접속하는 사람이 모두 운영자이자 서비스 관리자입니다. 개인 PC나 시험용으로 씁니다.

### 처음 써 보기(데모)

1. `/`를 열고 홈의 **[예시 데이터로 연습]** 을 누릅니다. **연습용 서비스(데모)** 가 만들어집니다. 모의 평가 대상, 모의 채점기, 합성 평가기준·문항이 들어 있습니다.
2. **평가하기**에서 데이터셋·대상·채점 모델을 고르고 실행합니다. 외부 호출이나 비용은 없습니다.
3. 실행 결과에서 판정·사유를 보고, 검토하고, XLSX·JSON·PDF로 내보냅니다.

실제 평가를 시작하려면 [수행 지침 및 매뉴얼](docs/manual/evaluation-manual.ko.md)의 2장(실행 환경 준비)과 3장(데이터셋 준비)을 따릅니다.

### 설정

환경 변수로 정합니다. 모두 선택 사항입니다.

| 변수 | 기본값 | 뜻 |
|---|---|---|
| `PORT` | `8809` | 서버 포트 |
| `BIND` | `127.0.0.1` | 받을 주소. 앞단 프록시 없이 다른 PC에서 직접 열게 하려면 `0.0.0.0`(단일 사용자 모드에서는 권장하지 않음) |
| `ANA_DATA_DIR` | `./.ana` | 데이터 폴더(평가 DB, 비밀 값, 가져오기·내보내기 파일, 운영자 목록) |
| `ANA_IDENTITY_HEADER` | (없음) | 앞단 로그인 게이트웨이가 사용자 이메일을 실어 보내는 헤더 이름. 설정하면 여러 사용자 모드 |
| `ANA_OPERATORS` | (없음) | 운영자 이메일 목록(쉼표 구분). `@example.com`처럼 쓰면 그 도메인 전체 |
| `ANA_LOGOUT_URL` | (없음) | 화면의 로그아웃 버튼이 갈 주소(게이트웨이의 로그아웃 주소) |
| `ANA_NAME`, `TMUX_SESSION` | 폴더 이름에서 | `/ana` 에이전트 채팅이 붙을 tmux 세션 |

운영자 목록은 `<데이터 폴더>/operators.json`(`{"emails": [...], "domains": [...]}`)에서도 관리할 수 있고, 운영자 화면에서도 추가할 수 있습니다.

### 여러 사용자가 쓸 때

1. 서버는 `BIND=127.0.0.1`(기본)로 띄우고, 앞에 로그인을 처리하는 리버스 프록시(예: oauth2-proxy, 사내 SSO 게이트웨이)를 둡니다.
2. 프록시가 로그인한 사용자의 이메일을 헤더로 넘기게 하고, 그 헤더 이름을 `ANA_IDENTITY_HEADER`로 지정합니다.
3. 운영자를 `ANA_OPERATORS`로 지정합니다. 운영자가 아닌 계정은 평가 서비스(`/`)만 쓰며, 자신이 속한 서비스의 데이터만 봅니다.

```bash
ANA_IDENTITY_HEADER=x-forwarded-email ANA_OPERATORS=admin@example.com PORT=8842 npm start
```

> 신원 헤더가 없는 요청은 같은 서버 안의 로컬 프로세스로 취급됩니다. 여러 사용자 모드에서는 **반드시 프록시만 서버 포트에 닿게** 하십시오.

### 계속 띄워 두기(systemd 예)

```ini
# /etc/systemd/system/agent-trustworthiness-assessment.service
[Unit]
Description=Agent Trustworthiness Assessment
After=network-online.target

[Service]
User=assessment
WorkingDirectory=/opt/agent-trustworthiness-assessment
Environment=PORT=8842
Environment=ANA_IDENTITY_HEADER=x-forwarded-email
Environment=ANA_OPERATORS=admin@example.com
ExecStart=/usr/bin/node server.js
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

`sudo systemctl enable --now agent-trustworthiness-assessment` 후 `sudo systemctl restart agent-trustworthiness-assessment`로 다시 시작합니다. 다시 시작하기 전에는 진행 중인 실행이 없는지 확인합니다(끊긴 실행은 다시 켜질 때 이어 가지만, 진행 중 호출은 다시 보낼 수 있습니다).

### 데이터와 백업

| 파일 | 내용 |
|---|---|
| `<데이터 폴더>/evaluate/eval.sqlite` | 평가 DB(서비스·기준·문항·실행·판정·검토·감사 기록) |
| `<데이터 폴더>/evaluate/secrets.json` | 대상 인증 값, 채점 모델 API 키(권한 0600). 화면·API로는 다시 보이지 않음 |
| `<데이터 폴더>/evaluate/catalog.json` | 공통 표준 평가부문·평가영역 목록(없으면 기본값으로 생성) |
| `<데이터 폴더>/evaluate/imports`, `exports`, `files` | 가져온 파일, 내보낸 파일, 운영자 파일함 |
| `<데이터 폴더>/operators.json` | 운영자 목록 |

- 데이터 폴더 전체를 백업합니다. 서버가 도는 중이면 `sqlite3 eval.sqlite ".backup 백업.sqlite"`처럼 SQLite 백업 명령을 씁니다.
- 데이터 폴더는 `.gitignore`에 들어 있어 저장소에 올라가지 않습니다. 비밀 값 파일을 저장소나 공유 폴더에 두지 마십시오.

### 시험

```bash
node --test --test-concurrency=1 evaluate/test/*.test.cjs   # 평가 서비스
npm test                                                    # ANA 런타임(tmux 필요)
```

평가 서비스 시험은 임시 폴더에 DB를 만들어 돌며, 외부 호출을 하지 않습니다(모의 공급자 사용).

### 업데이트

```bash
git pull
npm install
# 서버 다시 시작
```

평가 DB 구조가 바뀐 판은 처음 열 때 스스로 옮깁니다. 업데이트 전에 데이터 폴더를 백업하십시오.

## 카탈로그 갱신

**AI 안전·신뢰 평가 카탈로그**(분류 체계, 등재 벤치마크·도구)는 [`evaluate/aicat/`](evaluate/aicat/)에 있습니다. **이 저장소가 카탈로그의 원본**입니다. 모든 변경은 이 저장소의 커밋으로 하고, 운영 중인 서버는 이것을 받아 반영합니다.

1. `evaluate/aicat/`의 파일을 고칩니다. GitHub 웹에서 바로 고치거나, 검토가 필요하면 브랜치에서 고쳐 PR로 검토받은 뒤 `main`에 합칩니다.

   | 바꿀 것 | 파일 |
   |---|---|
   | 항목 등재·수정 | `items/<항목 ID>.json`(한 파일에 항목 하나, 형식은 `examples/` 참고) |
   | 치명적 오류가 의심되는 항목 | 그 파일에 `"review": "검증 전"`을 넣고, 해결되면 뺌. 사람이 검증했으면 `last_verified`를 채움 |
   | 분류 체계 개정 | `taxonomy-v<판>.md`를 넣고 `node evaluate/aicat/build.cjs evaluate/aicat/taxonomy-v<판>.md`로 `taxonomy.json`을 다시 만듦 |
   | 매번 | `release.json`의 판(`version`)·날짜(`released`)·변경 기록(`changes`)을 올림 |

2. 커밋 메시지에 무엇을 왜 바꿨는지 적습니다(예: `카탈로그 0.8.2 — BM-XSTEST 검증 완료`).
3. 운영 서버는 `main`을 10분마다 확인해 새 카탈로그를 보여 줍니다. 운영자는 카탈로그 화면 머리의 **[지금 받기]** 로 바로 반영할 수 있습니다. 화면 머리에 보이는 커밋 번호를 누르면 이 폴더의 변경 이력이 열립니다.

4. 같은 커밋이 [GitHub 위키](../../wiki)에도 반영됩니다. `evaluate/aicat`이 바뀌어 `main`에 푸시되면 GitHub Actions(`.github/workflows/catalog-wiki.yml`)가 `evaluate/aicat/wiki.cjs`로 위키 문서(첫 화면·평가부문별·항목별·판 기록)를 다시 만들어 올립니다(1~2분). 위키는 사본이라 위키에서 직접 고친 내용은 다음 갱신 때 덮어써집니다. 바로 다시 만들려면 Actions의 **catalog-wiki** 에서 **Run workflow** 를 누릅니다.

반영 구성:

```mermaid
flowchart LR
  editor(["카탈로그 담당자"])
  subgraph REPO["GitHub 저장소 · 원본"]
    direction TB
    src[("evaluate/aicat<br/>분류 체계 · 등재 항목<br/>판 기록")]
    act["GitHub Actions<br/>catalog-wiki"]
  end
  subgraph WIKI["GitHub 위키 · 자동 생성 사본"]
    wiki["위키 문서<br/>첫 화면 · 평가부문<br/>항목 · 판 기록"]
  end
  subgraph SV["운영 서버 · 서비스 웹페이지"]
    direction TB
    sync["카탈로그 받기<br/>10분마다 · 지금 받기"]
    web["카탈로그 화면"]
  end
  user(["사용자"])
  editor -->|"① 커밋 · PR 병합"| src
  src -->|"② 푸시되면 자동 실행"| act
  act -->|"③ 문서 생성 · 푸시 (1~2분)"| wiki
  src -->|"② 10분마다 받기"| sync
  sync -->|"③ 바로 반영"| web
  wiki -->|"위키에서 보기"| user
  web -->|"웹서비스에서 보기"| user
  classDef person fill:#eef2ff,stroke:#6366f1,color:#1e1b4b
  classDef source fill:#e0f2fe,stroke:#0284c7,color:#0c4a6e
  classDef proc fill:#f1f5f9,stroke:#64748b,color:#0f172a
  classDef view fill:#dcfce7,stroke:#16a34a,color:#14532d
  class editor,user person
  class src source
  class act,sync proc
  class wiki,web view
  style REPO fill:#f8fafc,stroke:#0284c7
  style WIKI fill:#f8fafc,stroke:#16a34a
  style SV fill:#f8fafc,stroke:#16a34a
```

변경 이력은 커밋 이력(누가·언제·어느 줄), `release.json`의 판별 요약(화면 **[변경 기록]**), 항목 파일의 검증 상태에 남습니다. 서버가 새 커밋을 받을 때마다 감사 기록에 `aicat.sync`(이전 커밋 → 새 커밋)가 남습니다.

서버 설정: `ANA_CATALOG_REPO`(저장소 주소, `off`면 받지 않고 코드에 든 사본 표시) · `ANA_CATALOG_BRANCH`(기본 `main`) · `ANA_CATALOG_SYNC_MIN`(기본 10분). 자세한 내용: [evaluate/aicat/README.md](evaluate/aicat/README.md)

## 라이선스

[AGPL-3.0](LICENSE)
