# AI 안전·신뢰 평가 카탈로그 (evaluate/aicat)

업체용 화면 로고 메뉴의 **카탈로그**. 운영자와 열람 목록(TTA 담당자)만 보며, 화면은 보기 전용이다(2026-12-09 지시).
기존 평가 서비스의 공통 표준 평가부문·평가영역(`evaluate/catalog.js`)이나 서비스와는 연결하지 않는다.

| 파일 | 내용 |
| --- | --- |
| `taxonomy-v0.3.md` | 분류 기준안 v0.3(초안, 2026-12-05) 원문 |
| `build.cjs` | 원문 → `taxonomy.json` (평가부문 카드·평가기준 표·부록 대조·읽기 안내 표). 부록과 카드가 다르면 멈춘다 |
| `taxonomy.json` | 화면이 읽는 분류 체계(평가부문 10 · 평가영역 33 · 평가기준 91) |
| `release.json` | 카탈로그 판(version · released = 화면의 '마지막 반영' · changes = 변경 기록) |
| `items/*.json` | 등재 항목. 한 파일에 항목 하나(분류 기준안 6.2절 벤치마크 · 6.3절 평가 도구 스키마) |
| `examples/` | 항목 형식 예시(화면에 나오지 않음) |

## 원본과 변경 절차

**원본은 GitHub 저장소 [Agent-Native-Agent/agent-trustworthiness-assessment](https://github.com/Agent-Native-Agent/agent-trustworthiness-assessment)의 `evaluate/aicat/`** 이다(2026-12-10 지시). 카탈로그의 모든 변경은 이 저장소의 커밋으로 하고, 변경 이력은 커밋 이력이 된다.

1. 저장소에서 파일을 고친다 — GitHub 웹에서 바로 고치거나, 브랜치를 만들어 PR로 검토받은 뒤 `main`에 합친다.
   - 항목 등재·수정: `items/<id>.json`
   - 치명적 오류가 의심되는 항목: 그 파일에 `"review": "검증 전"`을 넣고, 해결되면 뺌. 사람이 검증했으면 `last_verified`를 채움
   - 분류 체계 개정: 새 `taxonomy-v<판>.md`를 두고 `node evaluate/aicat/build.cjs evaluate/aicat/taxonomy-v<판>.md`로 `taxonomy.json`을 다시 만듦
   - 언제나: `release.json`의 판(`version`)·날짜(`released`)·변경 기록(`changes`)을 올림
2. 커밋 메시지에 무엇을 왜 바꿨는지 적는다(예: `카탈로그 0.8.2 — BM-XSTEST 검증 완료`).
3. 서버는 `main`의 `evaluate/aicat/`를 10분마다 받아 반영한다. 바로 반영하려면 카탈로그 화면의 **[지금 받기]**(운영자). 화면 머리의 '원본 GitHub · <커밋>'을 누르면 이 폴더의 커밋 이력이 열린다.

4. 같은 커밋이 GitHub 위키에도 반영된다. `main`에 이 폴더 변경이 푸시되면 Actions `catalog-wiki`(`.github/workflows/catalog-wiki.yml`)가 `node evaluate/aicat/wiki.cjs <폴더>`로 위키 문서를 만들어 위키 저장소에 올린다. 위키는 사본 — 위키에서 고친 것은 다음 갱신 때 덮어써진다. 로컬에서 모양을 보려면 `node evaluate/aicat/wiki.cjs /tmp/wiki`.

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

변경 이력은 세 곳에서 본다: 커밋 이력(누가·언제·어느 줄), `release.json`의 변경 기록(판 단위 요약 — 화면 [변경 기록]), 항목 파일의 검증 상태(`review`·`last_verified`). 서버가 새 커밋을 받을 때마다 감사 기록 `aicat.sync`(이전 커밋 → 새 커밋)가 남는다.

서버 동작:

- `<데이터>/catalog-repo`에 저장소를 얕게(`evaluate/aicat`만) 받아 그 파일을 읽는다. 받은 상태는 `<데이터>/catalog-sync.json`.
- 아직 받지 못했거나 받은 `taxonomy.json`이 깨졌으면 이 폴더(서버에 설치된 코드와 함께 온 사본)를 보여 준다. 받기 오류는 화면 머리에 '받기 오류'로 표시.
- 환경 변수: `ANA_CATALOG_REPO`(저장소 주소, `off`면 받지 않음) · `ANA_CATALOG_BRANCH`(기본 `main`) · `ANA_CATALOG_SYNC_MIN`(기본 10분). 공개 저장소라 인증이 필요 없다.

## 기타

- 분류 체계를 고치면: 새 md를 두고 `node evaluate/aicat/build.cjs evaluate/aicat/taxonomy-v<판>.md`, `release.json`의 판·날짜·변경 기록을 올린다.
- 항목을 등재하면: `items/<id>.json`을 더하고 `release.json`을 올린다. 평가맵 열(LLM·VLA·Agent)은 저장하지 않고 `target`의 세 축에서 자동 판정한다.
- 서버를 다시 켜지 않아도 받은 파일이 바뀌면 다음 요청부터 반영된다. 항목 파일 오류는 운영자 화면 위에만 보인다.
- 열람 목록: `<데이터>/catalog-viewers.json` · API `GET/POST /api/eval/v1/ops/catalog-viewers`, `DELETE …/:email`(운영자만, 감사 기록 aicat.viewer.add/remove).
