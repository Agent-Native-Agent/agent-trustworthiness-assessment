// deck.js — 발표 개요(마크다운 비슷한 글) → ANA 이론 슬라이드 모양의 16:9 발표 자료
// anahub.io "내 발표"와 같은 개요 문법 · 같은 슬라이드 HTML 구조를 쓴다(그대로 붙여 넣으면 사이트에서도 같은 모양).
//
// 페이지에 필요한 것: slide-kit.css · diagram-kit.js · (그림 파일들) · 이 파일, 그리고
//   <script type="text/markdown" id="outline"> … 개요 … </script>
// 주소 옵션: ?all = 모든 장을 세로로 늘어놓기(검토 · 인쇄 · PDF) · #5 = 5번째 장부터
(function () {
  'use strict';
  // AgentTA 사본(2026-12-06): <html lang="en"> 이면 고정 글자를 영어로, 그림 함수에 lang 을 넘긴다
  const LANG = (document.documentElement.lang || 'ko').slice(0, 2), TX = (ko, en) => (LANG === 'en' ? en : ko);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------- 개요 읽기 ----------
  // 맨 위 --- … --- 블록: title · subtitle · speaker · event · date · logos(쉼표로 이미지 주소) · brand(off 면 표지의 ANA 글자 숨김)
  function parseFront(src) {
    const m = /^\s*---\n([\s\S]*?)\n---\n?/.exec(src); const meta = {};
    if (!m) return { meta, body: src };
    for (const l of m[1].split('\n')) { const k = /^\s*([\w-]+)\s*:\s*(.*)$/.exec(l); if (k) meta[k[1].toLowerCase()] = k[2].trim(); }
    return { meta, body: src.slice(m[0].length) };
  }
  // 문법(사이트 parseTalk 와 같음)
  //   # 구역 제목            (바로 아래 설명 줄이 있으면 구역 표지 한 장)
  //   ## 슬라이드 제목        첫 줄 = 핵심 문장(부제)
  //   - **키워드** 설명       항목(오른쪽 요약 열)
  //   > 문장                  예시 상자
  //   ![설명](주소)           그림(1장 = 그림 슬라이드, 2~4장 = 2×2 격자)
  //   @그림:이름              다이어그램(window.SITE_DIAGRAMS[이름]) — 항목이 없으면 본문 전체 폭
  //   @태그: A, B, C          표지에 구역 제목 대신 태그 칩
  //   ::: 설명 … :::          발표에는 안 나오는 상세 설명(문서용)
  function parseTalk(src) {
    const out = []; let sec = null, cur = null, doc = null;
    for (const raw of String(src || '').replace(/\r/g, '').split('\n')) {
      const l = raw.trim();
      if (doc) { if (l === ':::') { doc.t.doc = doc.lines.join('\n').trim(); doc = null; } else doc.lines.push(raw.replace(/\s+$/, '')); continue; }
      if (/^:::\s*(설명|doc|note)\s*$/i.test(l)) { doc = { t: cur || sec || out, lines: [] }; continue; }
      if (!l) continue;
      let m;
      if ((m = /^@(?:태그|tags?)\s*:\s*(.+)$/i.exec(l))) { out.tags = m[1].split(/[,·]/).map((x) => x.trim()).filter(Boolean).slice(0, 12); continue; }
      if ((m = /^#\s+(.+)$/.exec(l))) { cur = null; sec = { type: 'sec', title: m[1].trim(), items: [] }; out.push(sec); continue; }
      if ((m = /^#{2,4}\s+(.+)$/.exec(l))) { cur = { type: 'con', title: m[1].trim(), sec, lead: '', pts: [], ex: '', imgs: [], dg: '' }; out.push(cur); if (sec) sec.items.push(cur); continue; }
      if (!cur) { if (sec) sec.lead = (sec.lead ? sec.lead + ' ' : '') + l; continue; }
      if ((m = /^@(?:그림|diagram)\s*:\s*([\w-]+)$/i.exec(l))) { cur.dg = m[1]; continue; }
      if ((m = /^@(?:배치|layout)\s*:\s*(\S+)$/i.exec(l))) { cur.below = /^(아래|below|bottom)$/i.test(m[1]); continue; }   // AgentTA 사본: 그림 위 · 설명 아래
      if ((m = /^!\[([^\]]*)\]\((\S+)\)$/.exec(l))) { cur.imgs.push([m[2], m[1]]); continue; }
      if ((m = /^>\s?(.*)$/.exec(l))) { cur.ex = (cur.ex ? cur.ex + ' ' : '') + m[1]; continue; }
      if ((m = /^[-*•]\s+(.*)$/.exec(l))) { const b = /^\*\*([^*]+)\*\*\s*[:：]?\s*(.*)$/.exec(m[1]); cur.pts.push(b ? [b[1].trim(), b[2].trim()] : ['', m[1]]); continue; }
      cur.lead = (cur.lead ? cur.lead + ' ' : '') + l;
    }
    return out;
  }

  // ---------- 슬라이드 HTML ----------
  let LOGOS = '';
  const head = (k, h, no) => `<div class="s-head"><div><span class="s-k">${esc(k)}</span><h2>${esc(h)}</h2></div><div class="s-hr">${no ? `<span class="s-no">${no}</span>` : ''}${LOGOS}</div></div>`;
  const diag = (id) => { const f = window.SITE_DIAGRAMS && window.SITE_DIAGRAMS[id]; if (!f) return `<div class="s-nodg"><p class="s-lead">@그림:${esc(id)} — 이 이름의 그림이 없습니다</p></div>`; try { return `<figure class="diag"><div class="diag-in">${f(LANG)}</div></figure>`; } catch (e) { return `<p class="s-lead">그림 오류: ${esc(e.message)}</p>`; } };
  function titleSlide(meta, pt) {
    const chips = pt.tags ? pt.tags : pt.filter((b) => b.type === 'sec').map((b) => b.title);
    const who = meta.speaker || '', when = [meta.event, meta.date && meta.date.replace(/-/g, '. ')].filter(Boolean).join(' · ');
    const brand = meta.brand === 'off' ? '' : `<div class="s-brand"><img src="${esc(meta.brandlogo || 'ana-logo.png')}" alt=""><div><b>${esc(meta.brandname || 'ANA')}</b><span>${esc(meta.brandsub || 'Agent‑Native Agent')}</span></div></div>`;
    return `<div class="s-qr-t">${LOGOS}</div><div class="s-title s-talk">${brand}
      <h2>${esc(meta.title || '제목 없음')}</h2>${meta.subtitle ? `<p>${esc(meta.subtitle)}</p>` : ''}
      ${who || when ? `<div class="s-tk">${who ? `<b>${esc(who)}</b>` : ''}${when ? `<span>${esc(when)}</span>` : ''}</div>` : ''}
      ${chips.length ? `<div class="s-chips">${chips.map((x) => `<span>${esc(x)}</span>`).join('')}</div>` : ''}</div>`;
  }
  function secSlide(b) {
    const n = b.items.length;
    return `<div class="s-sec ${n <= 3 ? 'few' : ''} ${n === 1 ? 'one' : ''} ${n > 6 ? 'many' : ''}">${head(TX('목차', 'Contents'), b.title, n || '')}
      ${n ? `<ol>${b.items.map((i) => `<li><b>${esc(i.title)}</b><span>${esc(i.lead || '')}</span></li>`).join('')}</ol>` : `<div class="s-nodg"><p class="s-lead">${esc(b.lead || '')}</p></div>`}</div>`;
  }
  function conSlide(b, meta) {
    const at = b.sec ? b.sec.items.indexOf(b) : -1, n = b.sec ? b.sec.items.length : 0;
    const side = `<div class="s-side s-brief">${b.lead ? `<p class="s-lead">${esc(b.lead)}</p>` : ''}
      ${b.pts.length ? `<ul class="s-pts">${b.pts.map(([k, v]) => `<li><span>${k ? `<b>${esc(k)}</b>` : ''}${esc(v)}</span></li>`).join('')}</ul>` : ''}
      ${b.ex ? `<div class="s-ex"><b>${TX('예시', 'Example')}</b>${esc(b.ex)}</div>` : ''}</div>`;
    const imgs = b.imgs, img = imgs.length === 1 ? `<div class="s-dg s-img"><img src="${esc(imgs[0][0])}" alt="${esc(imgs[0][1] || '')}"></div>` : '';
    const hd = head(b.sec ? b.sec.title : meta.title, b.title, at >= 0 ? `${String(at + 1).padStart(2, '0')} / ${String(n).padStart(2, '0')}` : '');
    const sub = b.lead ? `<p class="s-sub">${esc(b.lead)}</p>` : '', bare = !b.pts.length && !b.ex;
    // AgentTA 사본(2026-12-06 "다이어그램은 윗쪽에 아래쪽엔 설명"): @배치: 아래 → 그림(넓게) + 아래 번호 설명 카드
    if (b.dg && b.below) return `<div class="s-con s-below${sub ? ' has-sub' : ''}">${hd}${sub}<div class="s-dg">${diag(b.dg)}</div>${b.pts.length ? `<ul class="s-ptsb">${b.pts.map(([k, v]) => `<li>${k ? `<b>${esc(k)}</b>` : ''}${esc(v)}</li>`).join('')}</ul>` : ''}</div>`;
    if (b.dg) return bare ? `<div class="s-con s-full${sub ? ' has-sub' : ''}">${hd}${sub}<div class="s-dg s-dgf">${diag(b.dg)}</div></div>`
      : `<div class="s-con">${hd}<div class="s-body wide"><div class="s-dg">${diag(b.dg)}</div>${side}</div></div>`;
    if (imgs.length > 1) return `<div class="s-con s-full${sub ? ' has-sub' : ''}">${hd}${sub}<div class="s-imgs n${Math.min(imgs.length, 4)}">${imgs.slice(0, 4).map(([u, a]) => `<figure><img src="${esc(u)}" alt="${esc(a || '')}"><figcaption>${esc(a || '')}</figcaption></figure>`).join('')}</div></div>`;
    if (img && bare) return `<div class="s-con s-full${sub ? ' has-sub' : ''}">${hd}${sub}<div class="s-dg s-img s-imgf"><img src="${esc(imgs[0][0])}" alt="${esc(imgs[0][1] || '')}"></div></div>`;
    return `<div class="s-con">${hd}${img ? `<div class="s-body">${img}${side}</div>` : `<div class="s-nodg">${side}</div>`}</div>`;
  }

  // 넘치면 글자 배율(--fs)을 0.66 까지 줄이고, 그래도 넘치면 예시 상자를 뺀다
  function fitSlide(sl) {
    const boxes = () => [sl, ...sl.querySelectorAll('.s-side,.s-sec ol,.s-nodg,.s-ptsb')];
    const over = () => boxes().some((x) => x.scrollHeight > x.clientHeight + 2);
    const run = () => { let f = 1; sl.style.setProperty('--fs', '1'); while (over() && f > 0.66) { f -= 0.03; sl.style.setProperty('--fs', f.toFixed(2)); } return !over(); };
    sl.classList.remove('noex'); if (!run()) { sl.classList.add('noex'); run(); }
  }

  // ---------- 그리기 ----------
  function build() {
    const srcEl = document.getElementById('outline');
    const { meta, body } = parseFront(srcEl ? srcEl.textContent : '');
    LOGOS = `<span class="s-logos">${String(meta.logos ?? 'ana-logo.png').split(',').map((x) => x.trim()).filter(Boolean).map((u) => `<img src="${esc(u)}" alt="">`).join('')}</span>`;
    const pt = parseTalk(body), pages = [titleSlide(meta, pt)];
    for (const b of pt) { if (b.type === 'sec') { if (b.lead) pages.push(secSlide(b)); continue; } pages.push(conSlide(b, meta)); }
    document.title = meta.title || 'Deck';
    window.DECK = { meta, outline: pt, count: pages.length };
    const root = document.getElementById('deck');
    const wrap = (h) => `<div class="sl-wrap"><div class="slide">${h}</div></div>`;
    if (/[?&]all\b/.test(location.search) || window.matchMedia('print').matches) {
      root.className = 'deck-all';
      root.innerHTML = pages.map((h, i) => `<p class="cap">${i + 1} / ${pages.length}</p>${wrap(h)}`).join('');
      const fitAll = () => root.querySelectorAll('.slide').forEach(fitSlide);
      fitAll(); document.fonts && document.fonts.ready.then(fitAll);
      window.addEventListener('beforeprint', fitAll);
      document.body.dataset.ready = '1';
      return;
    }
    root.className = 'deck';
    root.innerHTML = `<div class="deck-stage">${wrap('')}</div><div class="deck-bar"><button type="button" data-go="-1">${TX('이전', 'Prev')}</button><span class="n"></span><button type="button" data-go="1">${TX('다음', 'Next')}</button><button type="button" data-all>${TX('모두 보기', 'All slides')}</button></div>`;
    const sl = root.querySelector('.slide'), n = root.querySelector('.n');
    let at = Math.min(pages.length - 1, Math.max(0, (parseInt(location.hash.slice(1), 10) || 1) - 1));
    const show = () => { sl.innerHTML = pages[at]; n.textContent = `${at + 1} / ${pages.length}`; root.querySelector('[data-go="-1"]').disabled = at === 0; root.querySelector('[data-go="1"]').disabled = at === pages.length - 1; history.replaceState(null, '', '#' + (at + 1)); fitSlide(sl); };
    const go = (d) => { const t = Math.min(pages.length - 1, Math.max(0, at + d)); if (t !== at) { at = t; show(); } };
    root.addEventListener('click', (e) => { const g = e.target.closest('[data-go]'); if (g) go(+g.dataset.go); if (e.target.closest('[data-all]')) location.search = '?all'; });
    document.addEventListener('keydown', (e) => { if (['ArrowRight', 'PageDown', ' '].includes(e.key)) { e.preventDefault(); go(1); } if (['ArrowLeft', 'PageUp'].includes(e.key)) { e.preventDefault(); go(-1); } if (e.key === 'f') document.documentElement.requestFullscreen?.(); });
    window.addEventListener('resize', () => fitSlide(sl));
    show(); document.fonts && document.fonts.ready.then(() => fitSlide(sl));
    document.body.dataset.ready = '1';
  }
  window.ANA_DECK = { parseTalk, parseFront, fitSlide };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build); else build();
})();
