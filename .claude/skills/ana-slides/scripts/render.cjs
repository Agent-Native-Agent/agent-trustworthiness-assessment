#!/usr/bin/env node
// render.cjs — deck.html 을 찍어 검토용 PNG(장마다) · PDF(1280×720 한 장씩)를 만들고, 그림 배치 검사를 한다.
//
// 사용: node scripts/render.cjs <deck.html> [출력 폴더] [--pdf] [--only 3,5-7]
//   출력: <폴더>/slide-01.png … , <폴더>/deck.pdf(--pdf), <폴더>/check.json
// 필요: playwright 또는 playwright-core (npm i -D playwright && npx playwright install chromium)
//   CHROME=/path/to/chrome 를 주면 그 브라우저를 쓴다(playwright-core 만 있을 때).
//
// 배치 검사(그림 안, 자동):
//   · arrow-into-shape  연결선이 끝점 말고 상자 안을 지나감(도형 침범)
//   · text-overlap      글끼리 겹침
//   · text-overflow     글이 자기 상자 밖으로 나감
//   · overflow          슬라이드 본문이 넘침(글자 배율을 줄여도)
// 검사는 단서일 뿐 — 반드시 PNG 를 눈으로 본다.
const path = require('path'), fs = require('fs');
let pw; for (const m of ['playwright', 'playwright-core']) { try { pw = require(m); break; } catch {} }
if (!pw) { console.error('playwright 가 없습니다: npm i -D playwright && npx playwright install chromium'); process.exit(1); }
const args = process.argv.slice(2), flags = new Set(args.filter((a) => a.startsWith('--')));
const pos = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--only');
const onlyArg = args[args.indexOf('--only') + 1];
const [deck, outDir = 'out'] = pos;
if (!deck) { console.error('사용: node render.cjs <deck.html> [출력 폴더] [--pdf] [--only 3,5-7]'); process.exit(1); }
const only = onlyArg && args.includes('--only') ? new Set(onlyArg.split(',').flatMap((r) => { const [a, b] = r.split('-').map(Number); return b ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : [a]; })) : null;
fs.mkdirSync(outDir, { recursive: true });
const url = /^https?:/.test(deck) ? deck : 'file://' + path.resolve(deck);

(async () => {
  const b = await pw.chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  try {
    const p = await b.newPage({ viewport: { width: 1320, height: 900 }, deviceScaleFactor: 1 });
    const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
    await p.goto(url + (url.includes('?') ? '&' : '?') + 'all', { waitUntil: 'networkidle' });
    await p.waitForSelector('body[data-ready]', { timeout: 30000 });
    await p.evaluate(() => document.fonts.ready.then(() => document.querySelectorAll('.slide').forEach((s) => window.ANA_DECK.fitSlide(s))));
    await p.waitForTimeout(300);
    // ---- 배치 검사 ----
    const report = await p.evaluate(() => {
      const out = [];
      const slides = [...document.querySelectorAll('.slide')];
      slides.forEach((sl, si) => {
        const no = si + 1;
        const over = [sl, ...sl.querySelectorAll('.s-side,.s-sec ol,.s-nodg')].some((x) => x.scrollHeight > x.clientHeight + 2);
        if (over) out.push({ slide: no, kind: 'overflow', msg: '본문이 넘침 — 항목 · 문장을 줄이거나 장을 나눈다' });
        sl.querySelectorAll('svg.sdg').forEach((svg) => {
          const toUser = (r) => { const m = svg.getScreenCTM().inverse(); const a = new DOMPoint(r.left, r.top).matrixTransform(m), c = new DOMPoint(r.right, r.bottom).matrixTransform(m); return { x: a.x, y: a.y, w: c.x - a.x, h: c.y - a.y }; };
          // 상자: 채운 도형(rect · circle · 파일 path) — 점선 틀(f*)과 투명(bx)은 제외
          const shapes = [...svg.querySelectorAll('rect,circle,path')].filter((e) => { const c = e.getAttribute('class') || ''; return /^b[smangcrok](\s|$)|^bacc/.test(c); }).map((e) => ({ e, r: e.getBBox(), circ: e.tagName === 'circle' }));
          const inside = (pt, s, pad) => { const r = s.r; if (s.circ) { const cx = r.x + r.width / 2, cy = r.y + r.height / 2; return Math.hypot(pt.x - cx, pt.y - cy) < r.width / 2 - pad; } return pt.x > r.x + pad && pt.x < r.x + r.width - pad && pt.y > r.y + pad && pt.y < r.y + r.height - pad; };
          // 연결선 = 화살 머리(marker 또는 바로 뒤의 삼각형 m*)가 붙은 선. 칩 위의 취소선 같은 장식 선은 뺀다
          const lines = [...svg.querySelectorAll('path')].filter((e) => /^l[nacgro]\b/.test(e.getAttribute('class') || '') && (e.hasAttribute('marker-end') || e.hasAttribute('marker-start') || /^m[nacgro]\b/.test(e.nextElementSibling?.getAttribute('class') || '')));
          lines.forEach((ln) => {
            const L = ln.getTotalLength(); if (L < 8) return;
            const hits = new Set();
            for (let d = 6; d < L - 6; d += 4) { const pt = ln.getPointAtLength(d); shapes.forEach((s, i) => { if (inside(pt, s, 3)) hits.add(i); }); }
            hits.forEach((i) => { const r = shapes[i].r; const txt = shapes[i].e.nextElementSibling?.textContent || ''; out.push({ slide: no, kind: 'arrow-into-shape', msg: `연결선이 상자 안을 지나감 (상자 x${Math.round(r.x)} y${Math.round(r.y)} ${txt.slice(0, 20)})` }); });
          });
          const texts = [...svg.querySelectorAll('text')].map((t) => ({ t, r: toUser(t.getBoundingClientRect()), s: t.textContent })).filter((x) => x.s.trim());
          for (let i = 0; i < texts.length; i++) for (let j = i + 1; j < texts.length; j++) {
            const a = texts[i].r, c = texts[j].r, ox = Math.min(a.x + a.w, c.x + c.w) - Math.max(a.x, c.x), oy = Math.min(a.y + a.h, c.y + c.h) - Math.max(a.y, c.y);
            if (ox > 3 && oy > 3) out.push({ slide: no, kind: 'text-overlap', msg: `글 겹침: "${texts[i].s.slice(0, 18)}" ↔ "${texts[j].s.slice(0, 18)}"` });
          }
          const vb = svg.viewBox.baseVal;
          texts.forEach((x) => { if (x.r.x < vb.x - 1 || x.r.y < vb.y - 1 || x.r.x + x.r.w > vb.x + vb.width + 1 || x.r.y + x.r.h > vb.y + vb.height + 1) out.push({ slide: no, kind: 'text-overflow', msg: `글이 캔버스 밖: "${x.s.slice(0, 24)}"` }); });
        });
      });
      return { count: slides.length, issues: out };
    });
    // ---- 장마다 PNG ----
    const wraps = await p.$$('.sl-wrap');
    for (let i = 0; i < wraps.length; i++) {
      if (only && !only.has(i + 1)) continue;
      await wraps[i].screenshot({ path: path.join(outDir, `slide-${String(i + 1).padStart(2, '0')}.png`) });
    }
    if (flags.has('--pdf')) {
      await p.emulateMedia({ media: 'print' });
      await p.evaluate(() => document.querySelectorAll('.slide').forEach((s) => window.ANA_DECK.fitSlide(s)));
      await p.pdf({ path: path.join(outDir, 'deck.pdf'), preferCSSPageSize: true, printBackground: true });
    }
    report.errors = errs;
    fs.writeFileSync(path.join(outDir, 'check.json'), JSON.stringify(report, null, 2));
    const by = {}; report.issues.forEach((x) => { by[x.kind] = (by[x.kind] || 0) + 1; });
    console.log(`slides ${report.count} · PNG → ${outDir}${flags.has('--pdf') ? ' · deck.pdf' : ''}`);
    console.log(report.issues.length ? `검사: ${JSON.stringify(by)} — 자세히는 check.json` : '검사: 문제 없음');
    report.issues.slice(0, 30).forEach((x) => console.log(`  [${x.slide}] ${x.kind}: ${x.msg}`));
    if (errs.length) console.log('페이지 오류:', errs.slice(0, 5));
  } finally { await b.close(); }
})().catch((e) => { console.error(e.message); process.exit(1); });
