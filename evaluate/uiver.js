'use strict';
// evaluate/uiver.js — 화면 파일(evaluate/ui) 버전(2026-11-24 지시: 브라우저·앞단이 ui.js를 4시간 캐시해 새 화면이 안 보임).
// 파일 크기·수정 시각으로 짧은 해시를 만들어 주소에 ?v=를 붙인다. 버전이 붙은 주소는 오래 캐시해도 되고, 파일이 바뀌면 주소가 바뀐다.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const UI_DIR = path.join(__dirname, 'ui');
const FILES = ['ui.js', 'ui.css', 'ops-ui.js', 'guide.js', 'aicat.js', 'app.html'];
let cache = { at: 0, v: '' };
function uiVersion() {
  if (Date.now() - cache.at < 2000 && cache.v) return cache.v;
  const h = crypto.createHash('sha1');
  for (const f of FILES) { try { const st = fs.statSync(path.join(UI_DIR, f)); h.update(`${f}:${st.size}:${st.mtimeMs}`); } catch {} }
  cache = { at: Date.now(), v: h.digest('hex').slice(0, 10) };
  return cache.v;
}
// app.html 안의 /api/eval/(ui.js|ui.css|guide.js) 주소에 버전을 붙인다
const stamp = (html) => String(html).replace(/(\/api\/eval\/(?:ui\.js|ui\.css|guide\.js|ops-ui\.js))(?=["'])/g, `$1?v=${uiVersion()}`);
module.exports = { uiVersion, stamp };
