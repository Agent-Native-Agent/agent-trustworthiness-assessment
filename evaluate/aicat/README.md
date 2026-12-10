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

- 분류 체계를 고치면: 새 md를 두고 `node evaluate/aicat/build.cjs evaluate/aicat/taxonomy-v<판>.md`, `release.json`의 판·날짜·변경 기록을 올린다.
- 항목을 등재하면: `items/<id>.json`을 더하고 `release.json`을 올린다. 평가맵 열(LLM·VLA·Agent)은 저장하지 않고 `target`의 세 축에서 자동 판정한다.
- 서버를 다시 켜지 않아도 파일이 바뀌면 다음 요청부터 반영된다. 항목 파일 오류는 운영자 화면 위에만 보인다.
- 열람 목록: `<데이터>/catalog-viewers.json` · API `GET/POST /api/eval/v1/ops/catalog-viewers`, `DELETE …/:email`(운영자만, 감사 기록 aicat.viewer.add/remove).
- Git 저장소(운영자 관리)가 생기면 `items/`를 저장소에서 받아 오게 바꾼다(YAML이면 읽기 추가 필요).
