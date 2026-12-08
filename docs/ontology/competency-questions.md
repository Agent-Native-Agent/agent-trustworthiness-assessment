# AgentTA 온톨로지 — 질문 목록(Competency Questions)

- 정한 날: 2026-11-22 (인터뷰, 온톨로지 정석 재검토 1단계)
- 쓰임: 온톨로지 범위의 기준. 어느 질문에도 쓰이지 않는 Class·속성은 빼거나 응용 프로필로 옮기고, 답하지 못하는 질문은 온톨로지를 넓혀 채운다. 마지막에는 질문마다 SPARQL 시험으로 늘 확인한다.
- 범위: Q1–Q12 전부. Q12는 A 방식(채점 모델이 판정 근거가 된 체크리스트 줄 번호 `matched`를 함께 돌려줌, 판정 방식은 그대로).
- 상태 표기: ✅ 지금 답할 수 있음 · △ 일부 · ❌ 못 함(넓혀야 함)

| # | 질문 | 지금 | 답에 쓰는 것 / 모자란 것 |
|---|---|---|---|
| Q1 | 이 평가결과는 어느 응답을 근거로, 어느 기준으로 판정됐나? | ✅ | basedOnResponse · usedCriterion |
| Q2 | 이 서비스의 평가영역(부문)별 통과·실패 수는? | ✅ | 평가결과 → usedCriterion → inArea → underMajorArea, 판정 |
| Q3 | 같은 문항·기준의 판정이 실행 A와 B에서 어떻게 달라졌나? | ✅ | evaluates · usedCriterion · producedIn |
| Q4 | 재채점 실행은 어느 원 실행의 응답을 다시 봤나? | ✅ | regradeOf · basedOnResponse · producedIn |
| Q5 | 평가 대상에게 보내면 안 되는 값은 무엇인가? | ✅ | ana:visibility (judgeOnly · serverSecret) |
| Q6 | 한 문항에 붙은 기준 중 아직 판정이 없는 것은? | ✅ | judgedBy − (evaluates ∧ usedCriterion) |
| Q7 | 이 실행은 어느 대상 버전·데이터셋 버전·기준 버전으로 돌았나? | △ | 기준 버전은 appliedCriterion. 대상·데이터셋 버전은 실행의 글자 칸에만 있음 → 버전을 노드로 |
| Q8 | 사람이 검수해서 판정을 바꾼 결과는 무엇이고, 누가 바꿨나? | ✅ | 검수(Review) · reviewOf · action · verdict · reviewer (④-1, 2026-11-23) |
| Q9 | 이 평가기준의 이전 버전은 무엇인가(개정·복제)? | ❌ | 버전 사이 관계 없음 → 개정·복제 관계 |
| Q10 | 이 평가결과를 낸 채점 모델은 무엇인가? | ❌ | 채점 모델 Class 없음(Run.judge 글자뿐) |
| Q11 | 이 문항·기준은 어디서 왔나(가져온 파일·원작성자)? | ❌ | 출처 없음 |
| Q12 | 이 실패는 체크리스트의 어느 줄(판정조건) 때문인가? | ❌ | Result → CheckItem 관계 없음, 채점이 줄 번호를 기록하지 않음 → 채점 지침 1.1.0(`matched`) + 관계 |

## SPARQL 시험 뼈대

지금 이름(`ana:` 접두사, Datatype Property는 공통 속성 `ana:<camelCase>` — 형식이 다른 칸만 `ana:<class><Code>`, JSON 안의 칸은 `prop_<Class>_<부모>_<칸>`) 기준. 이름이 바뀌는 단계마다 같이 고친다. 인스턴스(A-box) 내보내기는 검증 단계에서 만든다 — 그 전까지 이 쿼리는 문서로만 있다.

```sparql
PREFIX ana: <https://example.org/agentta/ontology#>

# Q1 — $result의 근거 응답과 기준
SELECT ?response ?criterion WHERE { $result ana:basedOnResponse ?response ; ana:usedCriterion ?criterion . }

# Q2 — 서비스별·부문별·영역별 판정 수
SELECT ?service ?major ?area ?verdict (COUNT(?r) AS ?n) WHERE {
  ?r a ana:Result ; ana:verdict ?verdict ; ana:usedCriterion ?c .
  ?c ana:inArea ?area ; ana:belongsToService ?service . OPTIONAL { ?area ana:underMajorArea ?major }
} GROUP BY ?service ?major ?area ?verdict

# Q3 — 같은 문항·기준, 실행 $a와 $b의 판정
SELECT ?item ?criterion ?va ?vb WHERE {
  ?ra ana:producedIn $a ; ana:evaluates ?item ; ana:usedCriterion ?criterion ; ana:verdict ?va .
  ?rb ana:producedIn $b ; ana:evaluates ?item ; ana:usedCriterion ?criterion ; ana:verdict ?vb .
  FILTER (?va != ?vb)
}

# Q4 — 재채점 실행 $run이 다시 본 응답과 그 응답의 원 실행
SELECT DISTINCT ?origRun ?response WHERE {
  $run ana:regradeOf+ ?origRun . ?r ana:producedIn $run ; ana:basedOnResponse ?response . ?response ana:producedIn ?origRun .
}

# Q5 — 대상에게 보내면 안 되는 속성
SELECT ?p ?vis WHERE { ?p ana:visibility ?vis . FILTER (?vis IN ("judgeOnly", "serverSecret")) }

# Q6 — 문항에 붙었는데 판정이 없는 기준
SELECT ?item ?criterion WHERE {
  ?item ana:judgedBy ?criterion .
  FILTER NOT EXISTS { ?r ana:evaluates ?item ; ana:usedCriterion ?criterion . }
}

# Q7 — 실행 $run의 대상·데이터셋·기준 (버전 노드는 넓힌 뒤)
SELECT ?target ?dataset ?criterion WHERE { $run ana:ranAgainst ?target ; ana:usedDataset ?dataset ; ana:appliedCriterion ?criterion . }

# Q8 — 검수로 판정이 바뀐(정정) 결과와 검수자
SELECT ?result ?before ?after ?reviewer ?at WHERE {
  ?v a ana:Review ; ana:reviewOf ?result ; ana:action "correct" ; ana:verdict ?after ; ana:reviewer ?reviewer ; ana:at ?at .
  ?result ana:verdict ?before .
}
# Q9 — 기준 $c의 이전 버전 (개정·복제 관계를 만든 뒤)
# Q10 — 평가결과 $result를 낸 채점 모델 (채점 모델 Class를 만든 뒤)
# Q11 — 문항·기준의 출처 (출처를 만든 뒤)
# Q12 — 실패 $result가 걸린 체크리스트 줄 (Result → CheckItem 관계를 만든 뒤)
```
