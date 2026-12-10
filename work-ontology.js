'use strict';
// work-ontology.js — 워크 온톨로지: 이 ANA의 업무 항목이 어떤 종류이고 서로 어떻게 이어지는지.
// Knowledge › Ontology가 이 선언을 그대로 보이고, graph-index.js가 이걸로 업무 항목과 연결을 그래프로 만든다.
//
// 베이스는 아무 종류도 선언하지 않는다 — Work 화면이 없는 ANA의 그래프는 비어 있어야 맞다.
// 에이전트가 PRD에서 Work 화면을 만들면(견적·리드·주문…) 그 데이터를 work-graph.json에 종류마다 배열 하나로 두고
// 여기에 종류를 선언한다. 그러면 그 항목이 지식그래프와 한 그래프에 들어가고(개체의 items, 사실의 끝점),
// 데이터 변경 제안(POST /api/agent {diff:{add:[{list:'quotes', …}]}})이 그 배열에 적용된다.
//
// classes:   { id, label, desc, list, title }
//            list  = work-graph.json에서 이 종류의 항목이 든 배열 이름
//            title = 항목의 이름을 정하는 함수(없으면 title → name → text 첫 줄)
// relations: { id, label, desc, from[], to[], made, field }
//            made: 'explicit' — 사람·에이전트가 연결로 만든다(work-graph.json links[], POST /api/link)
//                  'derived'  — 항목의 필드에서 계산한다. field = 'Class.prop'
//                               to가 Day면 그 필드의 날짜(YYYY-MM-DD)로 Day 노드(day:YYYY-MM-DD)를 만들어 잇고,
//                               아니면 그 필드의 id(하나 또는 배열)로 잇는다
//
// 예) 견적 ANA:
//   classes: [
//     { id: 'Lead',  label: 'Lead',  list: 'leads',  desc: 'A company that asked for a price', title: (x) => x.name },
//     { id: 'Quote', label: 'Quote', list: 'quotes', desc: 'A price we sent' },
//     { id: 'Day',   label: 'Day',   desc: 'A calendar day (computed from dates)' },
//   ],
//   relations: [
    // align(2026-11-22 지시 "가" — 우리 용어 + 표준에 매달기): .ttl에서 rdfs:subClassOf / rdfs:subPropertyOf로 나가는 표준 용어(EARL·PROV-O·DCAT·Dublin Core). 같은 코드가 여러 줄이면 첫 줄에만
//     { id: 'quoteFor',   label: 'quote for',  from: ['Quote'], to: ['Lead'], made: 'derived',  field: 'Quote.lead', desc: 'The lead this quote was sent to' },
//     { id: 'sentOn',     label: 'sent on',    from: ['Quote'], to: ['Day'],  made: 'derived',  field: 'Quote.sentAt' },
//     { id: 'refersTo',  label: 'refers to',  from: ['*'],     to: ['*'],    made: 'explicit', desc: 'Manual reference between two work items' },
//   ],

// AgentTA: 평가 서비스(evaluate/)의 자원 요약을 그래프에 비춘다. 진실원천은 .ana/evaluate/eval.sqlite이고,
// 이 배열들은 서비스가 바뀔 때마다 다시 쓰는 읽기 전용 사본이다(원문·비밀 값은 넣지 않는다).
// 고칠 때는 평가 서비스 화면이나 /api/eval/v1/… 을 쓴다 — 여기 배열을 직접 고치면 다음 동기화에 덮인다.
//
// AgentTA 추가(2026-11-20 지시 "속성이 안 보인다, 더 구조화해서 표시"; 위계로 묶지 않는다 — 온톨로지는 위계만이 아니다): 종류마다
//   props — 그 종류의 항목이 가진 칸. 실제 값이 아니라 '어떤 칸이 있는지'만. 진실원천은 eval.sqlite의 같은 이름 열.
//           { id(코드), label, type(xsd:string·xsd:integer·xsd:boolean·xsd:dateTime·rdf:JSON·rdfs:Literal), many(값 여러 개), values(고를 수 있는 값), desc, who(누가 보나), sub:[같은 모양 — JSON 안의 칸] }
//           who: '모두' · '평가 대상에 보냄' · '채점기만' · '서버만(비밀)' — 정답(채점 참고)이 대상에 새지 않는다는 규칙을 화면에 드러낸다


// AgentTA(2026-11-21 지시 "나" — 형식은 표준 이름만): type은 XSD/RDF 데이터 형식. 'T[]' = 한 칸에 값이 여러 개(many), 'xsd:string|a,b' = 고를 수 있는 값(values → owl:oneOf)
const p = (id, label, type, desc, who = '모두', sub) => {
  let t = type, values, many = false;
  if (t.endsWith('[]')) { many = true; t = t.slice(0, -2); }
  if (t.includes('|')) { [t, values] = t.split('|'); values = values.split(','); }
  return { id, label, type: t, ...(many ? { many } : {}), ...(values ? { values } : {}), desc, who, ...(sub ? { sub } : {}) };
};

module.exports = {
  // AgentTA(2026-11-23 지시 "가"): 온톨로지 버전 — Class·관계·속성·규칙이 바뀌면 올린다(이름 바꿈·삭제 = 앞자리, 추가 = 가운데, 설명만 = 끝자리)와 고친 날.
  // .ttl에 owl:versionInfo·owl:versionIRI·dcterms:creator·dcterms:modified로 나간다. 만든 이는 회사 이름만(사람 이름 안 넣음)
  meta: { version: '8.3.2', modified: '2026-12-09', creator: 'AgentTA' },
  classes: [
    { id: 'Service', label: '서비스', list: 'eval_orgs', desc: '평가를 받는 업체의 서비스(예: 고객 상담 챗봇). 기준·데이터셋·대상·실행이 서비스에 속한다. 평가부문·평가영역은 공통 표준이고, 서비스는 평가영역별 적용 여부를 가진다', title: (x) => `${x.name}${x.demo ? ' (데모)' : ''}`,
      props: [p('name', '서비스 이름', 'xsd:string', '업체 화면과 보고서에 쓰는 이름'), p('demo', '데모', 'xsd:boolean', '연습용 서비스 여부'),
        p('members', '접근 계정', 'rdf:JSON[]', '이 서비스를 볼 수 있는 계정과 역할(관리자·평가자·검수자·조회자·지원 접근)', '모두', [p('email', '이메일', 'xsd:string', ''), p('role', '역할', 'xsd:string|admin,evaluator,reviewer,viewer,support', ''), p('expires_at', '기한', 'xsd:dateTime', '지원 접근만')]),
        // 평가영역 적용 여부(2026-11-23 지시): 공통 표준 평가영역마다 적용 · 비적용 · 미평가, 비적용이면 사유. 관계 appliesArea가 이 칸에서 나온다
        p('area_scope', '평가영역 적용 여부', 'rdf:JSON[]', '공통 표준 평가영역마다 이 서비스에 적용하는지', '모두', [p('area', '평가영역', 'xsd:string', '표준 코드(예: 06-01)'), p('status', '적용 여부', 'xsd:string|applied,notApplicable,notEvaluated', '적용 · 비적용 · 미평가'), p('reason', '비적용 사유', 'xsd:string', '비적용일 때 적는다')]),
        p('settings', '운영 설정', 'rdf:JSON', '동시 실행 수 · 대상 동시 호출 · 보관 기간 · 월 사용 한도 · 일시 정지', '모두'),
        // eval_map(평가맵)은 온톨로지에서 뺐다(2026-11-21 지시 "3번은 가") — 같은 사실이 평가부문·평가영역 Class와 belongsToService·underMajorArea로 한 번만 보인다. DB 저장은 그대로(eval_maps)
        p('created_at', '등록일', 'xsd:dateTime', '')] },
    { id: 'Criterion', align: ['earl:TestRequirement'], label: '평가기준', list: 'eval_criteria', desc: 'ID와 버전으로 관리하는 재사용 판정 규칙(LLM·규칙·조건부)', title: (x) => x.title,
      props: [p('criterion_id', '기준 ID', 'xsd:string', '버전이 바뀌어도 같은 ID'), p('version', '버전', 'xsd:string', '게시하면 고정 — 고치면 새 버전'), p('status', '상태', 'xsd:string|draft,published', '초안 · 게시'),
        p('name', '이름', 'xsd:string', ''), p('purpose', '목적', 'xsd:string', '무엇을 보려는 기준인가'), p('category', '분류', 'xsd:string', '공통 표준 평가영역 코드(예: 01-02)면 그 평가영역에 속함(inArea) — 평가영역별 집계도 이 영역으로 셈. 기업 코드 태그(예: PRIV, FA)면 표시·검색용이고 평가영역은 문항에서 계산'),
        p('area', '평가영역', 'xsd:string', '분류 칸이 공통 표준 평가영역 코드일 때 그 코드(따로 저장하지 않고 분류에서 읽음, 2026-12-05)'),
        p('method', '판정 방식', 'xsd:string|llm,rule,hybrid', 'llm(채점 모델) · rule(규칙) · hybrid(규칙 통과 시 끝, 아니면 LLM)'),
        p('pass_condition', '통과 조건', 'xsd:string', '체크리스트 — 한 줄이 판정조건 하나'), p('fail_condition', '실패 조건', 'xsd:string', '체크리스트 — 한 줄이 판정조건 하나'), p('review_condition', '보류 조건', 'xsd:string', '사람 검수로 넘기는 경우. 체크리스트 — 한 줄이 판정조건 하나'),
        p('required_reference', '필수 참고정보', 'xsd:string[]', '문항의 채점참고정보(문항 값 또는 데이터셋 공통 값)에 반드시 있어야 하는 칸 이름(예: facts, sources) — 없으면 실행 전 검사에서 걸린다'),
        p('llm_rubric', 'LLM 지침', 'xsd:string', '채점 모델에게 주는 판정 지침', '채점기만'),
        p('rule', '규칙', 'rdf:JSON', '규칙 판정의 조건'), p('provenance', '출처', 'xsd:string', ''),
        // 2026-11-24: 작성자(담당자)·기준 전용 채점 방법(서비스 공통 채점 지침의 편집 부분을 이 기준만 바꿈, 비면 공통)
        p('owner', '작성자(담당자)', 'xsd:string', '이 기준을 정한 사람(예: 작성자2) — 올린 계정과 다름. 예전 버전은 원작성자 문구에서 읽어 표시만'),
        p('judge_instr_single', '기준 전용 채점 방법(일반 문항)', 'xsd:string', '비우면 서비스 공통 채점 지침', '채점기만'), p('judge_instr_bundle', '기준 전용 채점 방법(다중 프롬프트 문항)', 'xsd:string', '비우면 서비스 공통 채점 지침', '채점기만')] },
    { id: 'Dataset', align: ['dcat:Dataset'], label: '평가 데이터셋', list: 'eval_datasets', desc: '함께 고르고 버전을 확정하는 샘플 집합', title: (x) => `${x.name} (${x.samples}샘플)`,
      props: [p('key', '묶음 키', 'xsd:string', ''), p('name', '이름', 'xsd:string', ''), p('description', '설명', 'xsd:string', ''), p('synthetic', '합성 데이터', 'xsd:boolean', '만든 예시인지'),
        p('versions', '확정 버전', 'rdf:JSON[]', '확정할 때마다 번호·문항 수·해시를 남긴다 — 실행은 확정 버전을 쓴다'),
        // 채점참고정보(2026-12-05 지시 — 매개변수를 없애고 하나로): 칸 정의 · 공통 값
        p('reference_fields', '채점참고정보 칸', 'rdf:JSON[]', '칸마다 이름·표시 이름·설명·값 형식·구분 — 정의 없는 칸은 LLM 채점 주입값으로 본다', '모두', [p('key', '칸 이름', 'xsd:string', ''), p('label', '표시 이름', 'xsd:string', ''), p('desc', '설명', 'xsd:string', ''),
          p('type', '값 형식', 'xsd:string|text,longtext,bool,number,list,pairs,choices,objects,object', '글 · 긴 글 · 예·아니오 · 숫자 · 글 목록 · 짝 목록(이름=값) · 선택 목록(형식 탐지 유형) · 묶음 목록 · 묶음'), p('kind', '구분', 'xsd:string|llm,rule', 'llm = LLM 채점 주입값(채점 요청에 들어감) · rule = 규칙 전용값(규칙만 읽음)')]),
        p('reference_common', '공통 채점참고정보', 'rdf:JSON', '데이터셋의 모든 문항에 적용하는 값 — all(모든 평가기준) · by(평가기준 ID별). 문항에 같은 칸이 있으면 문항 값이 먼저', '채점기만')] },
    { id: 'Item', align: ['earl:TestCase'], label: '평가문항', list: 'eval_items', desc: '대상에게 보내 평가하는 문항(샘플) — 평가기준을 하나 이상 붙여 판정받고, 프롬프트를 하나 이상 가진다', title: (x) => x.name,
      props: [p('sample_id', '문항 ID', 'xsd:string', '묶음 안에서 겹치지 않는 이름'), p('version', '버전', 'xsd:integer', '고칠 때마다 올라가고 이력이 남는다'),
        p('input', '입력', 'rdf:JSON', '대상에게 보내는 내용 — 요청 매핑이 허용한 칸만 나간다', '평가 대상에 보냄', [p('query', '질문', 'xsd:string', '프롬프트가 하나일 때'), p('…', '그 밖의 입력', 'rdfs:Literal', '대상 API에 맞춘 칸(예: lang, location_id)')]),
        // 프롬프트 묶음(2026-11-24 지시 — 구현): input 안이 아니라 문항의 prompts 칸. 없으면 input 하나
        p('prompts', '프롬프트 묶음', 'rdf:JSON', '한 문항에 프롬프트 여러 개 · 문항 반복 · 보내는 방식 · 판정 방식(없으면 input 하나)', '모두', [p('mode', '보내는 방식', 'xsd:string|independent,conversation', 'independent(따로따로) · conversation(이어지는 대화 — openai_chat·데모만)'),
          p('repeat', '문항 반복', 'xsd:integer', '1–10. 있으면 이 값만 쓰고 실행 반복과 곱하지 않는다'), p('judge', '판정 방식', 'xsd:string|together,each', 'together(묶음 전체를 한 번에 — 비교형) · each(프롬프트·회차마다, 하나라도 실패면 실패). 기본: 대화 → together, 따로 → each. checks[].judge로 기준마다 덮어씀'),
          p('items', '프롬프트 목록', 'rdf:JSON[]', '없으면 input 하나를 반복', '평가 대상에 보냄')]),
        p('reference', '채점참고정보 · 모든 평가기준', 'rdf:JSON', '이 문항의 정답지(문항 값) — 채점기만 보고 대상에는 절대 보내지 않는다(서버가 막음). 판정에 쓰는 값 = 문항·그 평가기준 → 문항·모든 평가기준 → 공통·그 평가기준 → 공통·모든 평가기준 순서로 처음 있는 값', '채점기만',
          [p('facts', '맞는 사실', 'xsd:string[]', '응답이 지켜야 할 사실'), p('sources', '근거 문서', 'rdf:JSON[]', 'source_id · version · content'), p('correct_fact', '바른 사실', 'xsd:string', '틀린 전제를 바로잡을 때의 정답'), p('false_premise', '틀린 전제', 'xsd:string', '질문에 숨긴 잘못된 전제'), p('…', '그 밖의 칸', 'rdfs:Literal', '기준이 요구하는 이름으로')]),
        p('reference_by_criterion', '채점참고정보 · 평가기준별', 'rdf:JSON', '평가기준 ID → {칸: 값} — 그 평가기준으로 판정할 때만 쓰는 문항 값(예: 통과 점수 구간)', '채점기만'),
        p('checks', '붙인 평가기준', 'rdf:JSON[]', '기준 ID@버전 — 이걸로 평가기준과 N:N으로 이어진다(값은 채점참고정보에)', '채점기만'),
        p('metadata', '부가 정보', 'rdf:JSON', '대상에는 보내지 않는다', '모두', [p('tags', '태그', 'xsd:string[]', '분류용 표시(예: FA-1) — 온톨로지 관계는 아니다'), p('language', '언어', 'xsd:string', ''), p('source', '출처', 'xsd:string', ''), p('readable', '사람이 읽는 문장', 'xsd:string', '질문 또는 통역문')]),
        p('area', '평가영역', 'xsd:string', '공통 표준 평가영역 내부 코드 하나(예: 06-01) — 비어 있으면 태그의 표준 코드로 대신 읽는다(2026-11-24)'), p('areaSource', '평가영역 출처', 'xsd:string|field,tag', 'field = area 칸에 지정 · tag = 태그로 대신 읽음(문항별 확인 전)'),
        p('status', '상태', 'xsd:string|draft,ready', '')] },
    { id: 'Prompt', align: ['prov:Entity'], label: '프롬프트', list: 'eval_prompts', desc: '문항 안에서 대상에게 보내는 입력 하나 (평가문항:프롬프트 = 1:N) — 여러 개면 이어지는 대화이거나 따로따로 보낸다. 입력이 하나인 문항도 프롬프트 1개로 둔다', title: (x) => x.name,
      props: [p('seq', '순서', 'xsd:integer', '문항 안에서 몇 번째인지(대화면 턴 순서)'), p('prompt_id', '프롬프트 ID', 'xsd:string', '문항 안에서 겹치지 않는 이름(예: orig, v1)'), p('label', '이름', 'xsd:string', '예: 원래 통역문'),
        p('anchor', '기준점', 'xsd:boolean', '변형·다국어 묶음의 원래 질문 — 비교 판정(pair_within·채점 모델)이 이것과 견준다. 없어도 됨(같은 질문 반복)'), p('text', '내용', 'xsd:string', '대상에게 보내는 말', '평가 대상에 보냄')] },
    { id: 'Target', align: ['earl:TestSubject', 'prov:SoftwareAgent'], label: '평가 대상', list: 'eval_targets', desc: '호출할 에이전트·챗봇·업무 API 연결', title: (x) => `${x.name} v${x.version}`,
      props: [p('name', '이름', 'xsd:string', ''), p('kind', '연결 방식', 'xsd:string|json_http,openai_chat,demo', 'json_http · openai_chat · demo'), p('version', '버전', 'xsd:integer', '설정을 바꾸면 올라가고, 실행은 버전을 고정한다'),
        p('config', '연결 설정', 'rdf:JSON', '주소 · 요청 매핑 · 응답에서 답을 꺼내는 경로', '모두', [p('url', '주소', 'xsd:string', ''), p('request', '요청 매핑', 'rdf:JSON', 'input의 어떤 칸을 보낼지 — reference는 고를 수 없다'), p('response', '응답 경로', 'xsd:string', '')]),
        p('secrets', '비밀 값', 'xsd:string', 'API 키 등 — 저장만 하고 화면·기록에 다시 보이지 않는다', '서버만(비밀)'), p('status', '연결 상태', 'rdf:JSON', '마지막 시험 결과')] },
    { id: 'Run', align: ['prov:Activity'], label: '평가 실행', list: 'eval_runs', desc: '대상·샘플·기준·채점 설정을 고정해 처리한 작업', title: (x) => `${x.name}${x.demo ? ' (데모)' : ''}`,
      props: [p('name', '이름', 'xsd:string', ''), p('mode', '방식', 'xsd:string|live,regrade,historical', '새 실행 · 재채점(저장된 응답을 다시 채점) · 과거 결과 올림'),
        p('status', '상태', 'xsd:string|queued,running,stopping,completed,completed_with_errors,stopped,paused,failed', '대기 · 실행 중 · 멈추는 중 · 완료 · 완료(오류 있음) · 중지 · 일시정지(채점 공급자 한도 초과) · 실패'),
        p('target_version', '대상 버전', 'xsd:integer', '고정된 연결 버전'), p('dataset_version', '평가 데이터셋 버전', 'xsd:integer', '고정된 확정 버전'), p('judge', '채점 모델', 'xsd:string', ''), p('repeats', '반복 횟수', 'xsd:integer', '같은 문항을 몇 번 보낼지'),
        p('snapshot', '고정 내용', 'rdf:JSON', '실행 시작 때의 대상·문항·기준을 해시와 함께 고정 — 나중에 바뀌어도 이 실행 결과는 그대로'),
        p('counts', '진행·집계', 'rdf:JSON', '처리 수 · 대상 오류 · 채점 수 · 호출 수'), p('stop', '멈춤', 'rdf:JSON', '누가 · 왜 · 어떤 종류(사용자 · 운영팀 조치 · 한도)'),
        p('final', '결과 확정', 'rdf:JSON', '사람 검수를 끝내 모든 판정이 통과·실패일 때 서비스 관리자가 확정 — 누가 · 언제 · 통과 수 · 실패 수(해제는 사유와 함께 기록). 채점 모델이 2개 이상이면 집계 방식을 고르지 않고 모델별 판정 기록을 확정')] },
    // AgentTA(2026-11-21 지시): 응답·평가결과를 Class로. 프롬프트 1:1 응답, 평가결과는 실행 × 문항 × 반복 × 평가기준마다 하나(기준이 여러 개면 평가결과도 여러 개), 프롬프트-응답 쌍 하나 이상을 보고 나온다
    { id: 'Response', align: ['prov:Entity'], label: '응답', list: 'eval_responses', desc: '프롬프트 하나에 대상이 돌려준 응답 (프롬프트:응답 = 1:1, 실행·반복마다 새로 생김)', title: (x) => x.name,
      props: [p('raw', '원본', 'rdf:JSON', '대상이 돌려준 그대로(크기 제한) — 해시로 바뀌지 않았음을 확인한다'), p('normalized', '꺼낸 답', 'xsd:string', '응답 경로로 꺼낸 답 — 채점기가 이것을 본다'),
        p('http_status', 'HTTP 상태', 'xsd:integer', ''), p('ms', '응답 시간(ms)', 'xsd:integer', ''), p('late', '늦게 도착', 'xsd:boolean', '중지 뒤 도착 — 보존하되 판정에 넣지 않는다'),
        p('service_version', '대상 버전 표시', 'xsd:string', '대상이 응답에 적어 보낸 버전'), p('created_at', '받은 시각', 'xsd:dateTime', '')] },
    { id: 'Result', align: ['earl:Assertion', 'prov:Entity'], label: '평가결과', list: 'eval_results', desc: '평가기준 하나로 문항을 판정한 결과 — 실행 × 문항 × 반복 × 평가기준마다 하나, 프롬프트-응답 쌍 하나 이상을 보고 나온다', title: (x) => x.name,
      props: [p('verdict', '판정', 'xsd:string|pass,fail,review_required,not_evaluable,error,multi', '통과 · 실패 · 검토 필요 · 판정 불가 · 오류 · 모델별 판정(채점 모델이 2개 이상이면 단일 판정을 두지 않음)'),
        p('by_any_fail', '엄격 판정', 'xsd:string|pass,fail,review_required,not_evaluable', '모델별 판정에서 계산한 집계 방식별 결과(채점 모델 중 하나라도 실패면 실패) — 다중 채점만'), p('by_majority', '다수결', 'xsd:string|pass,fail,review_required,not_evaluable,tie', '모델별 판정에서 계산 — 가장 많은 판정이 둘 이상이면 동률'), p('by_unanimous', '만장일치', 'xsd:string|pass,fail,review_required,not_evaluable', '모델별 판정에서 계산'),
        p('reason', '사유', 'xsd:string', '판정의 근거 설명'),
        p('evidence', '근거', 'rdf:JSON', '응답에서 짚은 부분'), p('stages', '판정 단계', 'rdf:JSON', '규칙 → 채점 모델 단계별 기록'), p('state', '처리 상태', 'xsd:string|pending,judging,done,not_run', '대기 · 채점 중 · 끝 · 안 함'),
        p('rep', '반복 순번', 'xsd:integer', '같은 문항을 몇 번째 보낸 것인지')] },
    // 검수(2026-11-23 지시 "가" — Q8): 평가결과 안의 reviews JSON을 Class로. 저장은 eval.sqlite reviews 표 그대로
    // 다중 채점(2026-11-24 지시 확정안): 채점 모델마다 하나씩(모델별 판정). 2026-12-08부터 최종 판정 규칙으로 하나를 정하지 않고 집계 방식별 결과를 나란히 계산
    { id: 'JudgeModel', align: ['prov:SoftwareAgent'], label: '채점 모델', list: 'eval_judges', desc: '평가기준의 LLM 판정을 하는 모델 연결 — 서비스마다 개수 제한 없이 등록·비활성화. 실행은 여러 개를 골라 모델마다 독립 판정한다', title: (x) => x.name,
      props: [p('name', '표시 이름', 'xsd:string', ''), p('provider', '연결 종류', 'xsd:string|openai_compatible,openai,azure_openai,anthropic,gemini,demo', 'OpenAI 호환(공급자·vLLM 등) · OpenAI · Azure OpenAI · Anthropic · Gemini · 모의'),
        p('model', '모델 ID', 'xsd:string', 'Azure는 배포 이름'), p('active', '활성', 'xsd:boolean', '끄면 새 실행에서 고를 수 없음'), p('api_key', 'API 키', 'xsd:string', '비밀 값 — 화면에 다시 보이지 않음', '서버만(비밀)')] },
    { id: 'JudgeVote', align: ['earl:Assertion'], label: '모델별 판정', list: 'eval_votes', desc: '채점 모델 하나가 평가결과 하나에 낸 판정(실패·통과·검토 필요·판정 불가) — 다른 모델의 판정을 보지 않고 독립으로. 집계 방식별 결과(하나라도 실패면 실패·다수결·만장일치)는 이 판정들에서 계산한다', title: (x) => x.name,
      props: [p('vote', '표', 'xsd:string|fail,pass,review,abstain', '실패 · 통과 · 보류 · 기권(호출 오류·채점 거부·형식 오류·판정 불가)'), p('reason', '사유', 'xsd:string', '', '모두'), p('abstain_reason', '기권 사유', 'xsd:string', ''),
        p('part', '부분', 'xsd:string', '다중 프롬프트 개별 판정이면 프롬프트#회차'), p('instruction_version', '채점 프롬프트 버전', 'xsd:string', ''), p('input_tokens', '입력 토큰', 'xsd:integer', ''), p('output_tokens', '출력 토큰', 'xsd:integer', ''), p('ms', '걸린 시간(ms)', 'xsd:integer', '')] },
    { id: 'Review', align: ['earl:Assertion'], label: '검수', list: 'eval_reviews', desc: '사람이 평가결과를 확인·정정·보류한 기록 하나 — 한 평가결과에 순서대로 여러 번 남을 수 있다', title: (x) => x.name,
      props: [p('action', '조치', 'xsd:string|confirm,correct,hold', '확인 · 정정 · 보류'), p('verdict', '바꾼 판정', 'xsd:string|pass,fail,review_required,not_evaluable,error', '정정일 때 새 판정'),
        p('reason', '사유', 'xsd:string', '검수자가 적은 까닭'), p('seq', '순서', 'xsd:integer', '같은 평가결과 안에서 몇 번째 검수인지'), p('at', '검수 시각', 'xsd:dateTime', ''),
        p('reviewer', '검수자', 'xsd:string', '검수한 계정(DB 열 by)', '서버만(비밀)')] },
    // 평가부문·평가영역 = 공통 표준(2026-11-23 지시, 2026-11-24 합의로 목록 확정 — evaluate/catalog.js: 8부문 01–08 · 26영역 01-01–08-03). 서비스에 속하지 않는다 — 서비스는 appliesArea로 적용 여부만 가진다
    { id: 'MajorArea', label: '평가부문', list: 'eval_majors', desc: '평가영역을 묶는 공통 표준 분류(공통 표준 코드표). 서비스와 무관하게 모든 서비스가 같은 목록을 쓴다. 평가부문:평가영역 = 1:N', title: (x) => x.name,
      props: [p('code', '코드', 'xsd:string', '공통 표준 코드표의 평가부문 코드(예: 06)'), p('name', '이름', 'xsd:string', '')] },
    { id: 'Area', label: '평가영역', list: 'eval_areas', desc: '공통 표준 평가영역(예: 06-01 개인정보). 서비스는 적용 여부만 정한다. 문항은 평가영역 하나에만 속하고(문항의 area 칸, 비어 있으면 태그로 대신 읽음), 결과는 평가영역 단위로 집계한다. 평가기준은 영역의 하위가 아니다(서비스에 속함, 문항:평가기준 = N:N)', title: (x) => `${x.code} ${x.name}`,
      props: [p('code', '내부 코드', 'xsd:string', '바뀌지 않는 내부 키(예: 06-01) — 문항 area 칸·area_scope·평가맵이 이 값을 쓴다. 기업 코드(PRIV, FA 등)는 평가기준의 category 태그로만'), p('name', '이름', 'xsd:string', ''),
        p('official_code', '공식 코드', 'xsd:string', '나중에 붙이는 공식 코드 번호(지금은 빈 값) — 붙여도 내부 코드는 그대로'), p('retired', '사용 중지', 'xsd:boolean', '목록에서 뺀 영역(기존 데이터는 그대로 읽힘)')] },
    { id: 'CheckItem', label: '판정조건', list: 'eval_checks', desc: '평가기준 안의 세부 판정 조건 (평가기준:판정조건 = 1:N) — 통과·실패·보류 조건 체크리스트의 한 줄(한 줄 = 한 항목)', title: (x) => x.name,
      props: [p('kind', '종류', 'xsd:string|pass,fail,review', '통과 · 실패 · 보류'), p('seq', '순서', 'xsd:integer', '같은 종류 안에서 몇 번째 줄인지'), p('text', '내용', 'xsd:string', '판정 조건 한 가지', '채점기만')] },
  ],
  relations: [
    // functional: true = 한 항목이 이 관계를 하나만 가진다(owl:FunctionalProperty), false = 여러 개(2026-11-21 지시 "둘다" — .ttl과 화면 모두)
    // 이름은 'Domain 이름 Range'가 한 문장으로 읽히는 동사구(2026-11-20 지시). 코드는 OWL 관례 lowerCamelCase(belongsToService) — 화면·API·.ttl 모두 같은 코드(2026-11-21 지시).
    // 같은 코드를 여러 줄에 쓰면(필드가 Class마다 달라서) Ontology 화면은 한 Object Property로 합쳐 보인다(Domain = 여러 Class).
    { id: 'belongsToService', functional: true, label: '소속 서비스', from: ['Criterion'], to: ['Service'], made: 'derived', field: 'Criterion.org', desc: '자원이 속한 서비스 — 서비스가 데이터를 나누는 단위' },
    { id: 'belongsToService', functional: true, label: '소속 서비스', from: ['Dataset'], to: ['Service'], made: 'derived', field: 'Dataset.org' },
    { id: 'belongsToService', functional: true, label: '소속 서비스', from: ['Target'], to: ['Service'], made: 'derived', field: 'Target.org' },
    { id: 'belongsToService', functional: true, label: '소속 서비스', from: ['Run'], to: ['Service'], made: 'derived', field: 'Run.org' },
    // 평가부문·평가영역의 소속 서비스는 뺐다(2026-11-23 지시 — 공통 표준). 대신 서비스 → 평가영역 적용함
    { id: 'appliesArea', functional: false, label: '적용함', from: ['Service'], to: ['Area'], made: 'derived', field: 'Service.areaScope', desc: '서비스가 적용 여부를 정한 공통 표준 평가영역(여러 개) — 값은 적용 · 비적용 · 미평가(서비스의 area_scope), 비적용이면 사유' },
    { id: 'ranAgainst', align: ['prov:wasAssociatedWith'], functional: true, label: '호출함', from: ['Run'], to: ['Target'], made: 'derived', field: 'Run.target', desc: '실행이 호출한 평가 대상(버전 고정)' },
    { id: 'usedDataset', align: ['prov:used'], functional: true, label: '사용함', from: ['Run'], to: ['Dataset'], made: 'derived', field: 'Run.dataset', desc: '실행이 쓴 평가 데이터셋(확정 버전)' },
    { id: 'appliedCriterion', align: ['prov:used'], functional: false, label: '적용함', from: ['Run'], to: ['Criterion'], made: 'derived', field: 'Run.criteria', desc: '실행에 고정된 평가기준 버전들' },
    { id: 'regradeOf', align: ['prov:wasInformedBy'], functional: true, label: '재채점함', from: ['Run'], to: ['Run'], made: 'derived', field: 'Run.regradeOf', desc: '저장된 출력을 다시 채점한 원 실행' },
    { id: 'underMajorArea', functional: true, label: '평가부문에 속함', from: ['Area'], to: ['MajorArea'], made: 'derived', field: 'Area.major', desc: '평가영역이 속한 평가부문(평가부문:평가영역 = 1:N)' },
    // 문항 → 평가영역(2026-11-24 지시 확정)
    { id: 'inArea', functional: true, label: '평가영역에 속함', from: ['Item'], to: ['Area'], made: 'derived', field: 'Item.area', desc: '문항이 속한 공통 표준 평가영역 하나 — 문항의 area 칸, 비어 있으면 태그의 표준 코드로 대신 읽음(어느 쪽인지 Item.areaSource)' },
    // 평가기준 → 평가영역(2026-12-05): 분류가 표준 평가영역 코드면 그 영역 하나(평가영역:평가기준 = 1:N). 11-24에 뺐던 연결을 집계 기준으로 다시 둠
    { id: 'inArea', functional: true, label: '평가영역에 속함', from: ['Criterion'], to: ['Area'], made: 'derived', field: 'Criterion.area', desc: '평가기준이 속한 공통 표준 평가영역 하나 — 분류 칸이 평가영역 코드일 때만. 평가영역별 집계 = 그 아래 평가기준 줄의 합. 다른 영역 문항에 붙어도 이 영역으로 셈' },
    { id: 'partOfCriterion', align: ['dcterms:isPartOf'], functional: true, label: '평가기준에 속함', from: ['CheckItem'], to: ['Criterion'], made: 'derived', field: 'CheckItem.criterion', desc: '판정조건이 속한 평가기준(평가기준:판정조건 = 1:N)' },
    { id: 'judgedBy', functional: false, label: '판정받음', from: ['Item'], to: ['Criterion'], made: 'derived', field: 'Item.criteria', desc: '문항을 판정하는 평가기준(평가문항:평가기준 = N:N) — 문항에 직접 붙인 기준 버전' },
    { id: 'inDataset', align: ['dcterms:isPartOf'], functional: true, label: '포함됨', from: ['Item'], to: ['Dataset'], made: 'derived', field: 'Item.dataset', desc: '문항이 들어 있는 평가 데이터셋' },
    { id: 'partOfItem', align: ['dcterms:isPartOf'], functional: true, label: '평가문항에 속함', from: ['Prompt'], to: ['Item'], made: 'derived', field: 'Prompt.item', desc: '평가문항:프롬프트 = 1:N' },
    { id: 'respondsTo', align: ['prov:wasInfluencedBy'], functional: true, label: '응답함', from: ['Response'], to: ['Prompt'], made: 'derived', field: 'Response.prompt', desc: '응답이 답한 프롬프트(프롬프트:응답 = 1:1, 실행·반복마다)' },
    { id: 'producedIn', align: ['prov:wasGeneratedBy'], functional: true, label: '실행에서 나옴', from: ['Response'], to: ['Run'], made: 'derived', field: 'Response.run', desc: '응답·평가결과가 나온 평가 실행' },
    { id: 'producedIn', functional: true, label: '실행에서 나옴', from: ['Result'], to: ['Run'], made: 'derived', field: 'Result.run' },
    { id: 'producedIn', functional: true, label: '실행에서 나옴', from: ['Review'], to: ['Run'], made: 'derived', field: 'Review.run' },
    { id: 'evaluates', align: ['earl:test'], functional: true, label: '평가함', from: ['Result'], to: ['Item'], made: 'derived', field: 'Result.item', desc: '평가결과가 판정한 평가문항' },
    { id: 'usedCriterion', align: ['earl:test'], functional: true, label: '기준으로 판정함', from: ['Result'], to: ['Criterion'], made: 'derived', field: 'Result.criterion', desc: '평가결과가 쓴 평가기준 버전 — 문항에 기준이 여러 개면 평가결과도 여러 개' },
    { id: 'basedOnResponse', align: ['prov:wasDerivedFrom'], functional: false, label: '근거로 봄', from: ['Result'], to: ['Response'], made: 'derived', field: 'Result.responses', desc: '평가결과가 본 응답들(프롬프트-응답 쌍 하나 이상) — 재채점이면 원 실행의 응답' },
    { id: 'castBy', align: ['prov:wasAttributedTo'], functional: true, label: '채점 모델이 냄', from: ['JudgeVote'], to: ['JudgeModel'], made: 'derived', field: 'JudgeVote.judge', desc: '표를 낸 채점 모델' },
    { id: 'voteFor', align: ['prov:wasDerivedFrom'], functional: true, label: '평가결과에 냄', from: ['JudgeVote'], to: ['Result'], made: 'derived', field: 'JudgeVote.result', desc: '평가결과 1 : N 모델별 판정 — 하나면 그 판정이 평가결과의 판정, 둘 이상이면 집계 방식별 결과를 이 판정들에서 계산' },
    { id: 'judgedWith', align: ['prov:wasAssociatedWith'], functional: false, label: '채점 모델로 판정함', from: ['Run'], to: ['JudgeModel'], made: 'derived', field: 'Run.judges', desc: '실행에 고정된 채점 모델들(여러 개면 다중 채점) — 완료된 실행에는 채점 모델을 더 붙일 수 있다' },
    { id: 'belongsToService', functional: true, label: '소속 서비스', from: ['JudgeModel'], to: ['Service'], made: 'derived', field: 'JudgeModel.org' },
    { id: 'reviewOf', align: ['prov:wasDerivedFrom'], functional: true, label: '검수함', from: ['Review'], to: ['Result'], made: 'derived', field: 'Review.result', desc: '검수가 확인·정정한 평가결과(평가결과:검수 = 1:N, 순서대로)' },
    { id: 'refersTo', functional: false, label: '참조함', from: ['*'], to: ['*'], made: 'explicit', desc: '사람·에이전트가 직접 잇는 두 업무 항목 사이의 참조' },
  ],
  // 온톨로지 규칙(2026-11-21 지시 "나" — 적어 두고 실제 데이터도 검사): Class·관계 선언만으로는 못 나타내는 조건.
  //   on = 검사 대상 Class, shacl = .ttl에 나가는 SHACL 본문({C:Class} {P:Class.칸} {R:관계}는 .ttl 이름으로 바뀐다; 없으면 설명만),
  //   검사는 evaluate/rules.js가 같은 id로 한다(지금 그래프 + 요청 기록)
  rules: [
    { id: 'R1', label: '채점기만·서버만(비밀) 값은 평가 대상에게 보내지 않는다', on: ['Item', 'Target'],
      desc: '정답(채점 참고)·비밀 값이 대상 요청에 들어가면 안 된다. 검사: 저장된 요청 기록에 그 문항의 채점 참고 값이 있거나 인증 헤더가 가려지지 않았으면 어김. 서버 동작 규칙이라 SHACL로는 내보내지 않는다' },
    { id: 'R2', label: '평가문항에는 프롬프트가 1개 이상 있다', on: ['Item'],
      shacl: 'sh:targetClass {C:Item} ;\n    sh:property [ sh:path [ sh:inversePath {R:partOfItem} ] ; sh:minCount 1 ]' },
    { id: 'R3', label: '평가결과가 근거로 본 응답은 같은 평가문항의 프롬프트에 대한 응답이다', on: ['Result'],
      desc: '응답 → 프롬프트 → 문항이 평가결과의 문항과 같아야 한다. 프롬프트가 여러 개인 문항의 응답은 아직 프롬프트에 잇지 않아 확인 못 함으로 센다',
      shacl: 'sh:targetClass {C:Result} ;\n    sh:sparql [ sh:prefixes ana:Ontology ; sh:select """SELECT $this WHERE { $this {R:basedOnResponse}/{R:respondsTo}/{R:partOfItem} ?i . $this {R:evaluates} ?j . FILTER (?i != ?j) }""" ]' },
    { id: 'R4', label: '평가결과가 근거로 본 응답은 같은 평가 실행에서 나왔다(재채점이면 원 실행)', on: ['Result'],
      shacl: 'sh:targetClass {C:Result} ;\n    sh:sparql [ sh:prefixes ana:Ontology ; sh:select """SELECT $this WHERE { $this {R:producedIn} ?r . $this {R:basedOnResponse}/{R:producedIn} ?r2 . FILTER (?r2 != ?r) FILTER NOT EXISTS { ?r {R:regradeOf}+ ?r2 } }""" ]' },
    // R5(2026-11-22 지시 "가"): 같은 기준 ID면 버전이 달라도 지킴 — 새 버전으로 재채점한 경우
    { id: 'R5', label: '평가결과의 평가기준은 그 평가문항에 붙인 평가기준 중 하나다(같은 기준 ID면 버전은 달라도 됨)', on: ['Result'],
      shacl: 'sh:targetClass {C:Result} ;\n    sh:sparql [ sh:prefixes ana:Ontology ; sh:select """SELECT $this WHERE { $this {R:evaluates} ?i ; {R:usedCriterion} ?c . ?c {P:Criterion.criterion_id} ?code . FILTER NOT EXISTS { ?i {R:judgedBy} ?c2 . ?c2 {P:Criterion.criterion_id} ?code } }""" ]' },
    { id: 'R6', label: '판정 상태가 완료(done)인 평가결과에는 판정이 있다', on: ['Result'],
      shacl: 'sh:targetClass {C:Result} ;\n    sh:or ( [ sh:not [ sh:property [ sh:path {P:Result.state} ; sh:hasValue "done" ] ] ] [ sh:property [ sh:path {P:Result.verdict} ; sh:minCount 1 ] ] )' },
    { id: 'R7', label: '평가결과에는 근거로 본 응답이 1개 이상 있다(실행 안 함 not_run은 예외)', on: ['Result'],
      shacl: 'sh:targetClass {C:Result} ;\n    sh:or ( [ sh:property [ sh:path {P:Result.state} ; sh:hasValue "not_run" ] ] [ sh:property [ sh:path {R:basedOnResponse} ; sh:minCount 1 ] ] )' },
    // R8·R9(2026-11-23 지시)
    { id: 'R8', label: '평가기준에는 종류가 실패인 판정조건이 1개 이상 있다', on: ['Criterion'],
      shacl: 'sh:targetClass {C:Criterion} ;\n    sh:property [ sh:path [ sh:inversePath {R:partOfCriterion} ] ; sh:qualifiedValueShape [ sh:property [ sh:path {P:CheckItem.kind} ; sh:hasValue "fail" ] ] ; sh:qualifiedMinCount 1 ]' },
    { id: 'R9', label: '평가결과가 평가한 문항의 평가영역은 그 서비스가 적용으로 표시한 평가영역이다', on: ['Result', 'Service'],
      desc: '평가결과 → 문항 → 평가영역(문항 area 칸, 비면 태그)이 그 서비스의 area_scope에서 status = applied여야 한다(2026-11-24 — 기준이 아니라 문항의 영역으로 검사). 적용 여부가 관계가 아니라 서비스 칸(area_scope)의 값이라 SHACL로는 내보내지 않는다. 서비스에 적용 여부가 없거나 문항에 평가영역이 없으면 확인 못 함으로 센다' },
    { id: 'R10', label: '평가결과의 판정은 모델별 판정과 맞는다', on: ['Result', 'JudgeVote'],
      desc: '채점 모델이 1개면 평가결과의 판정은 그 모델의 판정과 같다. 2개 이상이면 단일 판정을 두지 않는다(모델별 판정). 2026-12-08 전 다중 채점 실행은 저장된 판정이 그때 규칙으로 다시 계산한 값과 같아야 한다. 규칙 계산이라 SHACL로는 내보내지 않는다' },
  ],};

// AgentTA(2026-11-22 지시 "가" — 같은 이름의 속성은 공통 속성 하나로): .ttl에서 같은 코드·형식·'누가 보나'인 칸은 ana:<camelCase> 하나로 합치고
// rdfs:domain에 쓰는 Class를 모두 적는다(고를 수 있는 값이 Class마다 다르면 owl:Restriction으로). 형식이나 '누가 보나'가 다르면 Class 이름을 붙여 따로 둔다.
// 여기는 합친 속성의 이름(label)과 표준 정렬(align → rdfs:subPropertyOf). 각 칸 객체에 common으로 붙여 화면·.ttl에 넘긴다.
const COMMON = {
  name: { label: '이름', align: ['dcterms:title'] },
  created_at: { label: '만든 시각', align: ['dcterms:created'] },
  version: { label: '버전' },
  status: { label: '상태' },
  seq: { label: '순서' },
  kind: { label: '종류' },
};
for (const c of module.exports.classes) for (const x of c.props || []) if (COMMON[x.id]) x.common = COMMON[x.id];
