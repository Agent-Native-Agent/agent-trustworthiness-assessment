'use strict';
// evaluate/aicat/index.js — AI 안전·신뢰 평가 카탈로그(2026-12-09 지시). 업체용 화면 로고 메뉴의 '카탈로그'.
//  · 볼 수 있는 사람: 운영자 + 카탈로그 열람 목록(<데이터>/catalog-viewers.json {"emails":[…]}, TTA 담당자 — 운영자가 정함)
//  · 보기 전용. 원본 = GitHub 저장소의 evaluate/aicat(2026-12-10 지시 "GitHub을 원본으로"). 서버는 <데이터>/catalog-repo에
//    얕은 클론으로 받아 그 파일을 읽는다(10분마다 · 운영자 [지금 받기]). 받기 전이거나 받은 파일이 깨졌으면 이 폴더의 내장 사본.
//    ANA_CATALOG_REPO(저장소 주소, 'off'면 받지 않음) · ANA_CATALOG_BRANCH(main) · ANA_CATALOG_SYNC_MIN(10)
//  · 분류 체계 = taxonomy.json(build.cjs가 taxonomy-v*.md에서 만듦), 카탈로그 판 = release.json, 등재 항목 = items/*.json(6.2·6.3절 스키마)
//  · 기존 평가 서비스의 공통 표준 평가부문·평가영역(evaluate/catalog.js)·서비스와는 연결하지 않는다(지시 "지금 서비스와의 관계는 아직 맺지마")
const fs = require('node:fs');
const { execFile } = require('node:child_process');
const path = require('node:path');
const X = require('../xlsx.js');

const BUILTIN = __dirname;   // 내장 사본(받기 전·받은 파일이 깨졌을 때)
const DEFAULT_REPO = 'https://github.com/Agent-Native-Agent/agent-trustworthiness-assessment.git';
const SUB = 'evaluate/aicat';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };

// 평가맵 열(1.1절): VLA = 모델 유형 VLA, Agent = 결합 요소에 도구·다른 에이전트 또는 제어 흐름 모델 결정, 그 외 LLM
function columnOf(t) {
  if (!t) return null;
  if (t.model_type === 'VLA') return 'VLA';
  const comp = (t.system && t.system.components) || [];
  if (comp.includes('도구') || comp.includes('다른 에이전트') || (t.system && t.system.control === '모델 결정')) return 'Agent';
  return 'LLM';
}

function createAicat({ dataDir, isOperator = () => false, audit = () => {}, HttpError, env = process.env, sync: autoSync = true, log = console }) {
  const VFILE = path.join(dataDir, 'catalog-viewers.json');
  const bad = (msg, code = 400) => new HttpError(code, msg);
  let vcache = null, vmt = 0;
  function viewers() {
    try { const st = fs.statSync(VFILE); if (!vcache || st.mtimeMs !== vmt) { vcache = JSON.parse(fs.readFileSync(VFILE, 'utf8')); vmt = st.mtimeMs; } } catch { vcache = { emails: [] }; }
    return (vcache.emails || []).map((e) => String(e).trim().toLowerCase()).filter(Boolean);
  }
  // open: true면 로그인한 누구나(지시 2026-12-09 "일단 아무나 볼 수 있게") — 다시 좁히려면 catalog-viewers.json의 open을 false로
  const isOpen = () => { viewers(); return !!(vcache && vcache.open); };
  const canView = (email) => isOperator(email) || isOpen() || viewers().includes(String(email || '').toLowerCase());
  const need = (email) => { if (!canView(email)) throw bad('찾을 수 없음', 404); };

  // ---- 원본(GitHub) 받기 ----
  const REPO = String(env.ANA_CATALOG_REPO == null ? DEFAULT_REPO : env.ANA_CATALOG_REPO).trim();
  const OFF = !REPO || REPO === 'off';
  const BRANCH = String(env.ANA_CATALOG_BRANCH || 'main').trim();
  const EVERY = Math.max(1, Number(env.ANA_CATALOG_SYNC_MIN) || 10) * 60000;
  const RDIR = path.join(dataDir, 'catalog-repo');
  const RSUB = path.join(RDIR, ...SUB.split('/'));
  const SFILE = path.join(dataDir, 'catalog-sync.json');
  let st = readJson(SFILE, {});   // {commit, committed_at, subject, synced_at, checked_at, error, error_at}
  const saveSt = () => { try { fs.writeFileSync(SFILE, JSON.stringify(st, null, 2)); } catch {} };
  const git = (args, cwd, ms = 120000) => new Promise((res, rej) => execFile('git', args, { cwd, timeout: ms, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, maxBuffer: 4 << 20 }, (e, out, err) => (e ? rej(new Error(String(err || e.message).trim().split('\n').slice(-1)[0] || e.message)) : res(String(out).trim()))));
  let running = null;
  function syncNow(by = 'timer') {
    if (OFF) return Promise.resolve(status());
    if (running) return running;
    running = (async () => {
      const prev = st.commit || '';
      try {
        if (!fs.existsSync(path.join(RDIR, '.git'))) {
          fs.rmSync(RDIR, { recursive: true, force: true });
          await git(['clone', '--depth', '1', '--branch', BRANCH, '--filter=blob:none', '--sparse', REPO, RDIR], dataDir);
          await git(['sparse-checkout', 'set', SUB], RDIR);
        } else {
          await git(['remote', 'set-url', 'origin', REPO], RDIR);
          await git(['fetch', '--depth', '1', 'origin', BRANCH], RDIR);
          await git(['reset', '--hard', 'FETCH_HEAD'], RDIR);
        }
        const [commit, at, subject] = (await git(['log', '-1', '--format=%H%n%cI%n%s'], RDIR)).split('\n');
        st = { ...st, commit, committed_at: at, subject: (subject || '').slice(0, 200), checked_at: new Date().toISOString(), error: null, error_at: null };
        if (commit !== prev) { st.synced_at = st.checked_at; audit(by === 'timer' ? 'ana' : by, 'aicat.sync', `${prev.slice(0, 7) || '-'} → ${commit.slice(0, 7)}`); }
      } catch (e) {
        st = { ...st, checked_at: new Date().toISOString(), error: String(e.message || e).slice(0, 300), error_at: new Date().toISOString() };
        log.error && log.error('[aicat] 카탈로그 받기 실패:', st.error);
      }
      saveSt();
      return status();
    })().finally(() => { running = null; });
    return running;
  }
  let timer = null;
  if (autoSync && !OFF) { setTimeout(() => syncNow('timer'), 3000).unref?.(); timer = setInterval(() => syncNow('timer'), EVERY); timer.unref?.(); }
  // 읽을 폴더: 받은 사본(분류 체계 파일이 읽히면) → 아니면 내장 사본
  function srcDir() { return !OFF && readJson(path.join(RSUB, 'taxonomy.json'), null) ? RSUB : BUILTIN; }
  function status() {
    const dir = srcDir();
    return { source: dir === RSUB ? 'github' : 'builtin', repo: OFF ? null : REPO.replace(/\/\/[^@/]*@/, '//'), branch: BRANCH, path: SUB, every_min: EVERY / 60000,
      commit: st.commit || null, committed_at: st.committed_at || null, subject: st.subject || null, synced_at: st.synced_at || null, checked_at: st.checked_at || null, error: st.error || null, error_at: st.error_at || null };
  }

  // 파일이 바뀌면 다시 읽는다(분류 체계·판·항목)
  let cache = null, sig = '';
  function stamp() {
    const DIR = srcDir();
    const fsx = ['taxonomy.json', 'release.json'].map((f) => path.join(DIR, f));
    const idir = path.join(DIR, 'items');
    let items = []; try { items = fs.readdirSync(idir).filter((f) => f.endsWith('.json')).map((f) => path.join(idir, f)); } catch {}
    return [...fsx, ...items].map((f) => { try { const st = fs.statSync(f); return `${f}:${st.size}:${st.mtimeMs}`; } catch { return f; } }).join('|');
  }
  function load() {
    const s = stamp();
    if (cache && s === sig) return cache;
    let DIR = srcDir();
    let tax = readJson(path.join(DIR, 'taxonomy.json'), null);
    if (!tax || !Array.isArray(tax.majors)) { DIR = BUILTIN; tax = readJson(path.join(DIR, 'taxonomy.json'), null); }
    if (!tax) throw bad('분류 체계 파일 없음', 500);
    const rel = readJson(path.join(DIR, 'release.json'), { version: '0.0.0', released: '', changes: [] });
    const crit = new Map(); for (const m of tax.majors) for (const c of m.criteria) crit.set(c.no, { ...c, major: m.no });
    const idir = path.join(DIR, 'items'), items = [], problems = [];
    let files = []; try { files = fs.readdirSync(idir).filter((f) => f.endsWith('.json')).sort(); } catch {}
    for (const f of files) {
      const it = readJson(path.join(idir, f), null);
      if (!it || !it.id || !it.name) { problems.push(`${f}: id·name 없음`); continue; }
      const type = it.item_type === '평가 도구' || it.item_type === 'tool' ? 'tool' : 'benchmark';
      const targets = Array.isArray(it.target) ? it.target : it.target ? [it.target] : Array.isArray(it.supported_targets) ? it.supported_targets : [];
      const cols = [...new Set(targets.map(columnOf).filter(Boolean))];
      const crits = (it.criteria || []).filter((c) => crit.has(String(c.no)));
      for (const c of it.criteria || []) if (!crit.has(String(c.no))) problems.push(`${f}: 평가기준 ${c.no} 없음`);
      items.push({ ...it, _file: f, type, columns: cols, primary_area: it.primary_area != null ? String(it.primary_area) : null, criteria: crits, status: it.status || '활성' });
    }
    cache = { tax, rel, items, problems, at: Date.now() };
    sig = s;
    return cache;
  }

  function data(email) {
    need(email);
    const { tax, rel, items, problems } = load();
    return { taxonomy: tax, release: rel, items, problems: isOperator(email) ? problems : [], operator: !!isOperator(email), open: isOpen(), source: status() };
  }
  // 지금 걸러진 등재 항목을 XLSX로(화면이 고른 id 목록)
  function exportItems(email, { ids } = {}) {
    need(email);
    const { tax, items } = load();
    const want = Array.isArray(ids) ? new Set(ids.map(String)) : null;
    const list = items.filter((x) => !want || want.has(String(x.id)));
    const mname = (n) => { const m = tax.majors.find((x) => x.no === String(n)); return m ? `${m.no}. ${m.name}` : ''; };
    const j = (v) => (v == null ? '' : Array.isArray(v) ? v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : x)).join(', ') : typeof v === 'object' ? JSON.stringify(v) : String(v));
    const rows = [['ID', '이름', '유형', '상태', '주 평가부문', '부 평가부문', '평가맵 열', '평가기준', '언어 조건', '상호작용 형태', '공격·입력 기법', '측정 방식', '문항 수', '라이선스', '적용 방식', '최근 검증', '등재일', '공식 저장소']];
    for (const x of list) rows.push([x.id, x.name, x.type === 'tool' ? '평가 도구' : '벤치마크', x.status, mname(x.primary_area), j((x.secondary_areas || []).map(mname)), x.columns.join(', '), x.criteria.map((c) => c.no).join(', '), j(x.language), j(x.interaction), j(x.techniques), j(x.methods), (x.item_counts && typeof x.item_counts === 'object' ? Object.entries(x.item_counts).map(([k, n]) => `${k} ${typeof n === 'object' ? JSON.stringify(n) : n}`).join(', ') : j(x.item_counts)), j(x.license), j(x.application), j(x.last_verified), j(x.listed_at), j(x.url)]);
    const crs = [['등재 항목 ID', '평가기준', '항목 판정조건', '기본 판정조건과 다른 점', '문항 수']];
    for (const x of list) for (const c of x.criteria) crs.push([x.id, c.no, j(c.condition), j(c.diff), j(c.count)]);
    const rel = load().rel;
    const sum = [['항목', '값'], ['분류 체계', tax.meta['문서 버전'] || tax.taxonomy_version], ['카탈로그 판', rel.version], ['내려받은 항목 수', list.length], ['내려받은 때', new Date().toISOString()]];
    audit(email, 'aicat.export', `${list.length}`);
    return X.writeXlsx([{ name: '요약', rows: sum, widths: [20, 60] }, { name: '등재 항목', rows }, { name: '평가기준별 판정조건', rows: crs, widths: [20, 12, 60, 40, 10] }]);
  }

  // 열람 목록(운영자만 바꿈)
  function listViewers(email) { if (!isOperator(email)) throw bad('찾을 수 없음', 404); return { open: isOpen(), emails: viewers(), file: path.basename(VFILE) }; }
  function addViewer(email, { email: who } = {}) {
    if (!isOperator(email)) throw bad('찾을 수 없음', 404);
    const e = String(who || '').trim().toLowerCase();
    if (!EMAIL_RE.test(e) || e.length > 200) throw bad('이메일 주소 형식 오류');
    const cur = viewers(); if (cur.includes(e)) throw bad('이미 열람 목록에 있음', 409);
    fs.writeFileSync(VFILE, JSON.stringify({ open: isOpen(), emails: [...cur, e], note: '카탈로그(운영자·TTA 전용) 열람 목록 — 운영자가 정함' }, null, 2), { mode: 0o600 });
    audit(email, 'aicat.viewer.add', e);
    return listViewers(email);
  }
  function removeViewer(email, who) {
    if (!isOperator(email)) throw bad('찾을 수 없음', 404);
    const e = String(who || '').trim().toLowerCase(), cur = viewers();
    if (!cur.includes(e)) throw bad('열람 목록에 없음', 404);
    fs.writeFileSync(VFILE, JSON.stringify({ open: isOpen(), emails: cur.filter((x) => x !== e), note: '카탈로그(운영자·TTA 전용) 열람 목록 — 운영자가 정함' }, null, 2), { mode: 0o600 });
    audit(email, 'aicat.viewer.remove', e);
    return listViewers(email);
  }
  // 운영자: 지금 받기
  async function syncRequest(email) { if (!isOperator(email)) throw bad('찾을 수 없음', 404); if (OFF) throw bad('카탈로그 저장소 받기 꺼짐(ANA_CATALOG_REPO=off)'); return syncNow(email); }
  const stop = () => { if (timer) clearInterval(timer); };
  return { canView, data, exportItems, listViewers, addViewer, removeViewer, columnOf, syncNow, syncRequest, status, stop };
}

module.exports = { createAicat, columnOf };
