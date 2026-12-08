'use strict';
// evaluate/gate.js — 주소 나누기. 서비스 주소의 / 는 업체가 바로 쓰는 평가 서비스, /ana 는 이 ANA(운영자 전용).
//  · /                → 업체용 화면(evaluate/ui/app.html). 로그인한 누구나(데이터는 조직 권한으로 다시 막힌다)
//  · /api/eval/…      → 평가 서비스 API(서비스 권한을 객체마다 검사)
//  · /ana, /ana/…     → ANA 대시보드 — 운영자만
//  · 그 밖의 /api/…   → ANA 런타임(채팅·터미널·PRD·그래프…) — 운영자만. 코딩 에이전트에 닿는 길이라 업체 계정은 절대 못 쓴다
// 신원은 앞단 게이트웨이가 붙인 헤더(ANA_IDENTITY_HEADER)로만 안다. 헤더가 없는 요청은 루프백의 로컬 프로세스(에이전트·스크립트)다.
// 운영자 목록: <데이터 폴더>/operators.json {"emails":[…], "domains":["@example.com"]} + 환경 변수 ANA_OPERATORS(쉼표). 처음엔 지금까지 ANA를 쓴 사람들(users.json)로 만든다.
const fs = require('node:fs');
const path = require('node:path');

function createGate({ ROOT, dataDir, idHeader = '', env = process.env }) {
  const FILE = path.join(dataDir, 'operators.json');
  const APP = path.join(__dirname, 'ui', 'app.html');
  if (!fs.existsSync(FILE)) {
    let emails = [];
    try { emails = Object.keys(JSON.parse(fs.readFileSync(path.join(dataDir, 'users.json'), 'utf8')).users || {}).filter((e) => e.includes('@')); } catch {}
    try { fs.writeFileSync(FILE, JSON.stringify({ emails, domains: [], note: '이 목록의 사람만 /ana(운영 ANA)와 에이전트 채팅에 들어갈 수 있습니다' }, null, 2), { mode: 0o600 }); } catch {}
  }
  let cache = null, mtime = 0;
  function list() {
    try { const st = fs.statSync(FILE); if (!cache || st.mtimeMs !== mtime) { cache = JSON.parse(fs.readFileSync(FILE, 'utf8')); mtime = st.mtimeMs; } } catch { cache = cache || { emails: [], domains: [] }; }
    const extra = String(env.ANA_OPERATORS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
    return { emails: [...(cache.emails || []), ...extra.filter((x) => !x.startsWith('@'))].map((x) => String(x).toLowerCase()), domains: [...(cache.domains || []), ...extra.filter((x) => x.startsWith('@'))].map((x) => String(x).toLowerCase()) };
  }
  const header = String(idHeader || '').toLowerCase();
  const emailOf = (req) => (header ? String(req.headers[header] || '').trim().toLowerCase() : '');
  // 신원 헤더가 없으면 로컬(신원 헤더를 쓰지 않는 단일 사용자 설치이거나 루프백의 에이전트)
  function isOperator(email) {
    if (!header) return true;
    if (!email || email === 'ana') return true;
    const l = list();
    return l.emails.includes(email) || l.domains.some((d) => email.endsWith(d));
  }
  function deny(req, res, p) {
    const html = /text\/html/.test(String(req.headers.accept || '')) && req.method === 'GET';
    if (html) { res.writeHead(302, { location: '/', 'cache-control': 'no-store' }); res.end(); return true; }
    res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: '운영자 전용 영역', path: p }));
    return true;
  }
  // true면 여기서 응답을 끝냈다. false면 원래 처리기로 넘긴다(필요하면 req.url을 바꾼 뒤)
  function handle(req, res) {
    let u; try { u = new URL(req.url, 'http://localhost'); } catch { return false; }
    const p = u.pathname;
    if (p === '/' || p === '/index.html' || p === '/app') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return false;
      // 화면 파일 주소에 버전(?v=)을 붙여 보낸다 — 앞단·브라우저 캐시 때문에 새 화면이 늦게 보이지 않게(2026-11-24)
      try { const body = Buffer.from(require('./uiver.js').stamp(fs.readFileSync(APP))); res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' }); res.end(req.method === 'HEAD' ? undefined : body); }
      catch { res.writeHead(500); res.end('app missing'); }
      return true;
    }
    if (p.startsWith('/api/eval/')) return false;
    if (p === '/ana-logo.png' || p === '/favicon.ico') return false;
    const op = isOperator(emailOf(req));
    if (p === '/ana' || p === '/ana/') { if (!op) return deny(req, res, p); req.url = '/dashboard.html' + u.search; return false; }
    if (p.startsWith('/ana/')) { if (!op) return deny(req, res, p); req.url = p.slice(4) + u.search; return false; }
    if (!op) return deny(req, res, p);
    return false;
  }
  // 서버의 요청 처리기 앞에 끼운다(채널 코어는 고치지 않는다)
  function install(server) {
    const prev = server.listeners('request');
    server.removeAllListeners('request');
    server.on('request', (req, res) => { if (!handle(req, res)) for (const h of prev) h.call(server, req, res); });
  }
  return { handle, install, isOperator, emailOf, list, FILE };
}

module.exports = { createGate };
