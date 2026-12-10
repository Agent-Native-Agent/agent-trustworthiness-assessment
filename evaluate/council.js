'use strict';
// evaluate/council.js — 다중 채점(LLM 배심원, 2026-11-24 지시 확정안): 채점 모델마다 한 표, 규칙으로 최종 판정.
//
// 표: fail(실패) · pass(통과) · review(보류) · abstain(기권 — 호출 오류·채점 거부·형식 오류, 그리고 모델이 '판정 불가'로 답한 경우)
// 규칙은 '실패 표가 k개 이상이면 실패' 하나:
//   any_fail(엄격 판정 — 하나라도 실패면 실패, k = 1 — 기본) · majority(다수결, k = 유효 표의 과반) · unanimous(만장일치, k = 유효 표 전부)
// 판정 순서(N = 고른 모델 수, V = 유효 표 = 기권 아닌 표):
//   1. V가 N의 과반에 못 미치면(2V ≤ N) → 판정 불가(not_evaluable)
//   2. 실패 표 ≥ k → 실패   3. 통과 표가 V의 과반(2·통과 > V) → 통과   4. 그 밖 → 보류(review_required)
// 2026-12-08 지시: 실행에는 규칙을 두지 않는다 — 모델 2개 이상이면 결과를 볼 때 multi.js가 세 규칙을 나란히 계산(다수결의 동률은 따로 셈).
// 모델 1개면 지금과 똑같이: 최종 판정 = 그 모델의 판정 그대로(오류는 '평가 오류', 판정 불가는 '판정 불가') — 규칙과 무관.

const RULES = {
  any_fail: { label: '엄격 판정', k: () => 1 },
  majority: { label: '다수결', k: (v) => Math.floor(v / 2) + 1 },
  unanimous: { label: '만장일치', k: (v) => Math.max(1, v) },
};
const DEFAULT_RULE = 'any_fail';
const VOTE_KO = { fail: '실패', pass: '통과', review: '보류', abstain: '기권' };
const ruleOf = (r) => (r && RULES[r.kind || r] ? (r.kind || r) : DEFAULT_RULE);

// 모델 한 번의 결과 → 표. res = { verdict } 또는 { error }
function voteOf(res) {
  if (!res || res.error) return { vote: 'abstain', abstain_reason: (res && res.error) || '응답 없음' };
  switch (res.verdict) {
    case 'fail': return { vote: 'fail' };
    case 'pass': return { vote: 'pass' };
    case 'review_required': return { vote: 'review' };
    case 'not_evaluable': return { vote: 'abstain', abstain_reason: res.abstain_reason || '채점 모델이 판정 불가로 답함(필요한 정보 없음)' };
    default: return { vote: 'abstain', abstain_reason: res.reason || '평가 오류' };
  }
}
const counts = (votes) => votes.reduce((c, v) => ((c[v.vote] = (c[v.vote] || 0) + 1), c), { fail: 0, pass: 0, review: 0, abstain: 0 });

// votes = [{ vote, model_verdict? }], n = 고른 모델 수
function decide(votes, n, rule) {
  const kind = ruleOf(rule), c = counts(votes);
  if (n === 1 && votes.length === 1) {   // 모델 1개: 그 모델의 판정 그대로(지금과 같게)
    const v = votes[0];
    const verdict = v.model_verdict || ({ fail: 'fail', pass: 'pass', review: 'review_required' }[v.vote]) || 'error';
    return { verdict, counts: c, rule: kind, k: 1, n, valid: c.fail + c.pass + c.review, single: true };
  }
  const valid = c.fail + c.pass + c.review, k = RULES[kind].k(valid);
  let verdict;
  if (2 * valid <= n) verdict = 'not_evaluable';
  else if (c.fail >= k) verdict = 'fail';
  else if (2 * c.pass > valid) verdict = 'pass';
  else verdict = 'review_required';
  return { verdict, counts: c, rule: kind, k, n, valid };
}
const tallyText = (c, n) => `실패 ${c.fail} · 통과 ${c.pass} · 보류 ${c.review} · 기권 ${c.abstain}${n ? ` (모델 ${n})` : ''}`;
const shortTally = (c, n) => `실패 ${c.fail}/${n}`;

module.exports = { RULES, DEFAULT_RULE, VOTE_KO, ruleOf, voteOf, counts, decide, tallyText, shortTally };
