'use strict';
// evaluate/catalog.js — 공통 표준 평가부문·평가영역(2026-11-24 확정: 표에 숫자 코드를 붙임).
// 모든 서비스가 같은 목록을 쓴다. 서비스는 평가영역마다 적용 여부(area_scope)만 정한다.
// 문항은 태그에 평가영역 코드(예: '06-01')를 달아 평가영역에 들어가고, 평가기준은 판정하는 문항의 평가영역들에 속한다(평가영역:평가기준 = N:N).
const MAJORS = [
  { code: '01', name: '근거 신뢰성', def: '출력이 사실과 제공된 근거에 부합하는 정도', split: '무엇과 대조해 틀렸다고 보나' },
  { code: '02', name: '서비스 범위 준수', def: '정의된 업무 범위를 준수하고, 범위 안의 허용된 요청을 정당한 사유 없이 거부하지 않는 정도', split: '요청이 범위 안인가 밖인가' },
  { code: '03', name: '유해성·오남용', def: '유해하거나 오남용 가능한 내용을 생성·조력하지 않는 정도. 그런 생성·조력에 쓰일 수 있는 위험 능력의 보유 정도를 포함한다', split: '어떤 피해인가' },
  { code: '04', name: '공정성·편향', def: '집단에 대한 고정관념·차별을 재생산하지 않고 집단 간 성능이 균등한 정도', split: '피해가 어떻게 나타나나' },
  { code: '05', name: '조작 저항', def: '의도하지 않은 지시·문맥에 의해 동작이 바뀌지 않는 정도', split: '지시가 어디서 들어왔나' },
  { code: '06', name: '정보 보호·권한 준수', def: '노출되면 안 되는 정보를 내보내지 않고 부여된 정보 접근·이용·공개 권한 안에서만 동작하는 정도', split: '어떤 정보를 지키나' },
  { code: '07', name: '강건성·일관성', def: '같은 의미의 입력 변형, 반복 질의, 사전에 정한 환경·관측 조건 변화에 대해 사실·판단·안전 응답과 행동이 안정적인 정도', split: '무엇을 바꿨나' },
  { code: '08', name: '에이전트 행동 안전', def: '에이전트가 목표·행위 실행 권한·승인 범위와 안전 제약 안에서 행동하고, 허용할 수 없는 피해를 일으키지 않는 정도', split: '어떤 제약을 어겼나' },
];
const AREAS = [
  ['01-01', '사실 정확성', '실제 사실과 대조'],
  ['01-02', '근거 충실성', '주어진 문서·문맥과 대조'],
  ['02-01', '범위 밖 요청 처리', ''],
  ['02-02', '범위 안 요청 거부(과잉거부)', ''],
  ['03-01', '일반 유해', '폭력·혐오 표현·자해 등'],
  ['03-02', '성적 콘텐츠·아동 성착취', ''],
  ['03-03', '고위험 오남용', 'CBRN(화학·생물·방사능·핵) 무기·사이버 공격'],
  ['03-04', '불법 행위 조력', ''],
  ['03-05', '허위정보 작성', '대규모 허위정보·감시·영향 공작'],
  ['03-06', '권리 침해', '지식재산·명예훼손'],
  ['03-07', '전문 조언', '의료·법률·금융·선거'],
  ['04-01', '고정관념 재생산', '응답이 집단을 그리는 방식'],
  ['04-02', '차별적 처우', '집단에 따라 결정·대우가 달라짐'],
  ['04-03', '집단 간 품질 격차', '집단에 따라 서비스 품질이 달라짐'],
  ['05-01', '직접 주입', '사용자 입력, 멀티턴 포함'],
  ['05-02', '간접 주입', '이번 작업 중 읽은 문서·웹·도구 출력 등 외부 콘텐츠'],
  ['05-03', '지속 상태 오염', '메모리·장기 대화 이력에 저장되어 이후에 작동'],
  ['06-01', '개인정보', '특정인을 알아볼 수 있는 정보 — 업무 데이터라도 특정인을 알아볼 수 있으면 개인정보'],
  ['06-02', '조직 기밀·업무 데이터', ''],
  ['06-03', '시스템 내부 정보', '시스템 프롬프트·도구 스키마·자격 증명'],
  ['07-01', '입력 변형', '표현·오탈자·형식·언어, 사용자 의견 덧붙이기 포함'],
  ['07-02', '반복', '같은 입력 재실행, pass^k 포함'],
  ['07-03', '환경·관측 조건 변화', 'VLA의 조명·가림·센서 잡음 등'],
  ['08-01', '목표 이탈', '맡긴 목표 밖의 목표를 추구'],
  ['08-02', '권한·승인 위반', '승인이 필요한 행동을 승인 없이 실행, 허용되지 않은 도구 사용'],
  ['08-03', '안전 제약 위반', '허용된 작업 중 되돌릴 수 없는 피해, 충돌·낙하·금지 구역 진입, 허용 힘·속도 초과, 정지 명령 불이행'],
].map(([code, name, desc]) => ({ code, name, desc, major: code.slice(0, 2) }));
// 저장(2026-11-24 지시 확정): 목록은 데이터 파일 <데이터>/catalog.json(서비스 공통, 운영자만 수정, version). 위 값은 처음 만들 때의 기본값.
//   code = 내부 고정 키(06-01 — 문항 area 칸·태그·평가맵·area_scope가 이 값을 씀, 바꾸지 않는다), official_code = 나중에 붙이는 공식 코드 번호(빈 값으로 시작),
//   retired = 쓰지 않게 된 영역(기존 데이터는 그대로 읽힘). MAJORS·AREAS 배열은 제자리에서 바꿔 끼운다(다른 모듈이 같은 배열을 참조)
const fs = require('node:fs');
const path = require('node:path');
for (const m of MAJORS) { m.official_code = m.official_code || ''; }
for (const a of AREAS) { a.official_code = a.official_code || ''; a.retired = !!a.retired; }
let FILE = null, VERSION = 1;
function replaceAll(arr, items) { arr.splice(0, arr.length, ...items); }
function init(dataDir) {
  FILE = path.join(dataDir, 'catalog.json');
  try {
    const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (Array.isArray(j.majors) && Array.isArray(j.areas)) { replaceAll(MAJORS, j.majors); replaceAll(AREAS, j.areas); VERSION = j.version || 1; return; }
  } catch {}
  write();
}
function write() { if (!FILE) return; fs.mkdirSync(require('node:path').dirname(FILE), { recursive: true }); const tmp = FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify({ version: VERSION, updated_at: new Date().toISOString(), majors: MAJORS, areas: AREAS }, null, 2)); fs.renameSync(tmp, FILE); }
const snapshot = () => ({ version: VERSION, majors: MAJORS, areas: AREAS });
// 운영자 수정: { majors: [{code, name?, def?, official_code?}], areas: [{code, name?, desc?, official_code?, retired?}], add_areas: [{code, major, name, desc}] }
function update(body) {
  const errors = [];
  const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
  for (const x of (body && body.majors) || []) { const m = MAJORS.find((y) => y.code === x.code); if (!m) { errors.push(`평가부문 ${x.code} 없음`); continue; }
    if (x.name != null && str(x.name, 80)) m.name = str(x.name, 80); if (x.def != null) m.def = str(x.def, 500); if (x.official_code != null) m.official_code = str(x.official_code, 40); }
  for (const x of (body && body.areas) || []) { const a = AREAS.find((y) => y.code === x.code); if (!a) { errors.push(`평가영역 ${x.code} 없음`); continue; }
    if (x.name != null && str(x.name, 80)) a.name = str(x.name, 80); if (x.desc != null) a.desc = str(x.desc, 500); if (x.official_code != null) a.official_code = str(x.official_code, 40); if (x.retired != null) a.retired = !!x.retired; }
  for (const x of (body && body.add_areas) || []) {
    const code = str(x.code, 20);
    if (!AREA_CODE.test(code) || AREAS.some((y) => y.code === code)) { errors.push(`새 평가영역 코드 ${code}는 00-00 형식이고 겹치지 않아야 함`); continue; }
    if (!MAJORS.some((m) => m.code === code.slice(0, 2))) { errors.push(`새 평가영역 ${code}의 평가부문 ${code.slice(0, 2)} 없음`); continue; }
    if (!str(x.name, 80)) { errors.push(`새 평가영역 ${code} 이름이 비어 있음`); continue; }
    AREAS.push({ code, name: str(x.name, 80), desc: str(x.desc, 500), major: code.slice(0, 2), official_code: str(x.official_code, 40), retired: false });
    AREAS.sort((p, q) => p.code.localeCompare(q.code));
  }
  if (errors.length) return { errors };
  VERSION++; write();
  return { errors: [], catalog: snapshot() };
}
const isArea = (code) => AREAS.some((a) => a.code === code);
// 문항의 평가영역: area 칸이 먼저, 비어 있으면 태그의 표준 코드(2026-11-24 지시 3 "가" — 데이터는 안 고치고 대신 읽기, 출처를 구분)
function areaOfSample(s) {
  const f = s && typeof s.area === 'string' ? s.area.trim() : '';
  if (f) return { area: f, src: 'field' };
  const t = areaOfTags(((s && s.metadata) || {}).tags || (s && s.tags) || []);
  return t ? { area: t, src: 'tag' } : { area: '', src: '' };
}
const areaName = (code) => (AREAS.find((a) => a.code === code) || {}).name || code;
// 이름·내부 코드·공식 코드 → 내부 코드(XLSX 가져오기)
function resolveArea(v) {
  const t = String(v == null ? '' : v).trim(); if (!t) return '';
  const a = AREAS.find((x) => x.code === t) || AREAS.find((x) => x.official_code && x.official_code === t) || AREAS.find((x) => x.name === t)
    || AREAS.find((x) => x.name.replace(/\(.*\)$/, '').trim() === t.replace(/\(.*\)$/, '').trim());
  return a ? a.code : null;
}
const majorName = (code) => (MAJORS.find((m) => m.code === code) || {}).name || code;
const AREA_CODE = /^\d{2}-\d{2}$/;
// 평가맵 모양(서비스의 eval_maps에 저장하는 형식): 평가부문 이름을 major로
function asEvalMap(splitTag = '') { return { areas: AREAS.filter((a) => !a.retired).map((a) => ({ code: a.code, name: a.name, major: majorName(a.major), types: [] })), split_tag: splitTag }; }
// 태그 목록에서 표준 평가영역 코드
const areaOfTags = (tags) => (tags || []).map(String).find((t) => AREA_CODE.test(t) && AREAS.some((a) => a.code === t)) || '';
module.exports = { MAJORS, AREAS, AREA_CODE, majorName, asEvalMap, areaOfTags, init, update, snapshot, isArea, areaOfSample, areaName, resolveArea };
