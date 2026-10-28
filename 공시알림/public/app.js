// DART 공시 알림 - 브라우저 쪽
// 관심 회사·설정·읽음 상태는 이 브라우저(localStorage)에 저장된다.
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const store = {
    get(k, d) { try { const v = localStorage.getItem('dart.' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
    set(k, v) { localStorage.setItem('dart.' + k, JSON.stringify(v)); },
  };

  let watch = store.get('watch', []);            // [{corp_code, corp_name, stock_code, keywords}]
  let seen = store.get('seen', {});              // rcept_no -> 처음 본 시각
  let unread = new Set(store.get('unread', [])); // 아직 안 읽은 새 공시
  let initialized = store.get('initialized', {});// corp_code -> 첫 조회 완료 여부
  const settings = Object.assign({ interval: 2, sound: true, workHours: false }, store.get('settings', {}));
  const feedByCorp = {};                         // corp_code -> 공시 목록
  let timer = null;
  let running = false;
  let lastError = '';

  const save = () => {
    // seen이 끝없이 커지지 않게 최근 3000건만 남긴다
    const keys = Object.keys(seen);
    if (keys.length > 3000) keys.sort().slice(0, keys.length - 3000).forEach((k) => delete seen[k]);
    store.set('watch', watch); store.set('seen', seen); store.set('unread', [...unread]);
    store.set('initialized', initialized); store.set('settings', settings);
  };

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const dartUrl = (no) => `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${no}`;
  const fmtDate = (d) => `${d.slice(0, 4)}.${d.slice(4, 6)}.${d.slice(6, 8)}`;
  const timeStr = (d) => d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  async function api(path, opts) {
    const res = await fetch(path, opts);
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || `요청 실패 (${res.status})`);
    return json;
  }

  function setStatus(text, kind = '') {
    $('status').className = 'status ' + kind;
    $('statusText').textContent = text;
  }

  // ---------- 인증키 ----------
  $('keyForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('keyMsg');
    msg.className = 'msg'; msg.textContent = '확인 중…';
    try {
      await api('/api/key', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ apiKey: $('keyInput').value }) });
      $('keyInput').value = '';
      showApp();
    } catch (err) {
      msg.className = 'msg err'; msg.textContent = err.message;
    }
  });

  // ---------- 회사 검색 ----------
  let searchSeq = 0;
  let searchTimer = null;
  let activeIdx = -1;
  let lastResults = [];

  $('searchInput').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(runSearch, 250);
  });
  $('searchInput').addEventListener('keydown', (e) => {
    const items = $('searchResults').children;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!items.length) return;
      activeIdx = (activeIdx + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      [...items].forEach((li, i) => li.classList.toggle('active', i === activeIdx));
    } else if (e.key === 'Enter' && lastResults.length) {
      e.preventDefault();
      addCorp(lastResults[Math.max(activeIdx, 0)]);
    } else if (e.key === 'Escape') {
      $('searchResults').hidden = true;
    }
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.search')) $('searchResults').hidden = true;
  });

  async function runSearch() {
    const q = $('searchInput').value.trim();
    const box = $('searchResults');
    const msg = $('searchMsg');
    if (!q) { box.hidden = true; msg.textContent = ''; return; }
    const seq = ++searchSeq;
    msg.className = 'msg';
    msg.textContent = '검색 중… (처음 한 번은 회사 목록을 받느라 10초쯤 걸립니다)';
    try {
      const { results } = await api('/api/search?q=' + encodeURIComponent(q));
      if (seq !== searchSeq) return;
      msg.textContent = results.length ? '' : '검색 결과가 없습니다.';
      lastResults = results;
      activeIdx = -1;
      box.innerHTML = results.map((c, i) => `
        <li data-i="${i}"><span>${esc(c.corp_name)}</span>
        <small>${c.stock_code ? esc(c.stock_code) : '비상장'}${watch.some((w) => w.corp_code === c.corp_code) ? ' · 추가됨' : ''}</small></li>`).join('');
      box.hidden = !results.length;
    } catch (err) {
      if (seq !== searchSeq) return;
      msg.className = 'msg err'; msg.textContent = err.message;
      box.hidden = true;
    }
  }
  $('searchResults').addEventListener('click', (e) => {
    const li = e.target.closest('li');
    if (li) addCorp(lastResults[Number(li.dataset.i)]);
  });

  function addCorp(c) {
    if (!c) return;
    $('searchResults').hidden = true;
    $('searchInput').value = '';
    $('searchMsg').textContent = '';
    if (watch.some((w) => w.corp_code === c.corp_code)) return;
    watch.push({ corp_code: c.corp_code, corp_name: c.corp_name, stock_code: c.stock_code, keywords: '' });
    save();
    renderWatch();
    checkAll();
  }

  function renderWatch() {
    $('watchEmpty').hidden = watch.length > 0;
    $('watchList').innerHTML = watch.map((w, i) => `
      <li class="c${i % 8}">
        <div class="name"><b>${esc(w.corp_name)}</b><small>${w.stock_code ? esc(w.stock_code) : '비상장'} · ${esc(w.corp_code)}</small></div>
        <input type="text" data-kw="${i}" value="${esc(w.keywords)}" placeholder="키워드만 알림 (예: 유상증자, 배당)" title="쉼표로 여러 개. 비워두면 모든 공시 알림">
        <button type="button" data-del="${i}">삭제</button>
      </li>`).join('');
  }
  $('watchList').addEventListener('change', (e) => {
    const i = e.target.dataset.kw;
    if (i !== undefined) { watch[i].keywords = e.target.value.trim(); save(); renderFeed(); }
  });
  $('watchList').addEventListener('click', (e) => {
    const i = e.target.dataset.del;
    if (i === undefined) return;
    const [w] = watch.splice(Number(i), 1);
    delete feedByCorp[w.corp_code];
    delete initialized[w.corp_code];
    save(); renderWatch(); renderFeed();
  });

  const keywordsOf = (w) => (w?.keywords || '').split(',').map((s) => s.trim()).filter(Boolean);
  const matches = (w, d) => { const kws = keywordsOf(w); return !kws.length || kws.some((k) => d.report_nm.includes(k)); };

  // ---------- 공시 확인 ----------
  function inWorkHours(now = new Date()) {
    const day = now.getDay();
    const h = now.getHours();
    return day >= 1 && day <= 5 && h >= 7 && h < 20;
  }

  async function checkAll() {
    if (running || !watch.length) { if (!watch.length) setStatus('관심 회사를 추가하세요'); schedule(); return; }
    if (settings.workHours && !inWorkHours()) { setStatus('업무시간 외 · 대기 중'); schedule(); return; }
    running = true;
    clearTimeout(timer);
    setStatus('확인 중…');
    const fresh = [];
    lastError = '';
    for (const w of [...watch]) {
      try {
        const { list } = await api(`/api/disclosures?corp_code=${w.corp_code}&days=7`);
        feedByCorp[w.corp_code] = list;
        const first = !initialized[w.corp_code];
        for (const d of list) {
          if (seen[d.rcept_no]) continue;
          seen[d.rcept_no] = Date.now();
          // 처음 추가한 회사의 기존 공시는 알림 없이 '이미 본 것'으로 처리
          if (!first && matches(w, d)) { unread.add(d.rcept_no); fresh.push(d); }
        }
        initialized[w.corp_code] = true;
      } catch (err) {
        lastError = `${w.corp_name}: ${err.message}`;
      }
    }
    save();
    renderFeed();
    fresh.forEach(notify);
    running = false;
    const now = new Date();
    if (lastError) setStatus(`오류 · ${lastError}`, 'err');
    else setStatus(`${timeStr(now)} 확인 · ${settings.interval}분마다`, 'ok');
    schedule();
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(checkAll, settings.interval * 60 * 1000);
  }

  // ---------- 알림 ----------
  let audioCtx = null;
  document.addEventListener('pointerdown', () => { audioCtx ||= new (window.AudioContext || window.webkitAudioContext)(); }, { once: true });

  function beep() {
    if (!settings.sound || !audioCtx) return;
    const t = audioCtx.currentTime;
    [880, 1320].forEach((f, i) => {
      const o = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t + i * 0.18);
      g.gain.exponentialRampToValueAtTime(0.25, t + i * 0.18 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.18 + 0.16);
      o.connect(g).connect(audioCtx.destination);
      o.start(t + i * 0.18); o.stop(t + i * 0.18 + 0.17);
    });
  }

  function notify(d) {
    beep();
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const n = new Notification(`[${d.corp_name}] 새 공시`, { body: d.report_nm, tag: d.rcept_no, requireInteraction: true });
    n.onclick = () => { window.open(dartUrl(d.rcept_no), '_blank'); markRead(d.rcept_no); n.close(); };
  }

  function updateNotifyBtn() {
    const btn = $('notifyBtn');
    if (!('Notification' in window)) { btn.textContent = '이 브라우저는 알림 미지원'; btn.disabled = true; return; }
    const p = Notification.permission;
    btn.textContent = p === 'granted' ? '데스크톱 알림 켜짐 ✓' : p === 'denied' ? '알림 차단됨 (주소창 자물쇠에서 허용)' : '데스크톱 알림 허용';
    btn.disabled = p !== 'default';
  }
  $('notifyBtn').addEventListener('click', async () => { await Notification.requestPermission(); updateNotifyBtn(); });
  $('testBtn').addEventListener('click', () => {
    notify({ corp_name: '테스트', report_nm: '알림이 이렇게 표시됩니다', rcept_no: 'test' + Date.now() });
    if (Notification.permission !== 'granted') setStatus('데스크톱 알림을 먼저 허용해 주세요', 'err');
  });

  // ---------- 목록 ----------
  function markRead(no) { unread.delete(no); save(); renderFeed(); }
  $('markRead').addEventListener('click', () => { unread.clear(); save(); renderFeed(); });

  function renderFeed() {
    const colorOf = Object.fromEntries(watch.map((w, i) => [w.corp_code, i % 8]));
    const all = Object.entries(feedByCorp)
      .filter(([code]) => code in colorOf)
      .flatMap(([code, list]) => list.map((d) => ({ ...d, code })))
      .sort((a, b) => b.rcept_no.localeCompare(a.rcept_no));
    $('feedEmpty').hidden = all.length > 0;
    $('feed').innerHTML = all.map((d) => {
      const isNew = unread.has(d.rcept_no);
      const tags = (d.rm || '').split('').filter((c) => c.trim()).map((c) => `<span class="tag rm" title="${esc(RM[c] || c)}">${esc(c)}</span>`).join('');
      const filer = d.flr_nm && d.flr_nm !== d.corp_name ? `<div class="corp">제출 ${esc(d.flr_nm)}</div>` : '';
      return `<li class="c${colorOf[d.code]}${isNew ? ' new' : ''}">
        <div class="date">${fmtDate(d.rcept_dt)}</div>
        <div>
          <div class="corp-name">${esc(d.corp_name)}</div>
          <div>${isNew ? '<span class="tag new">NEW</span>' : ''}${tags}<a href="${dartUrl(d.rcept_no)}" target="_blank" rel="noopener" data-no="${d.rcept_no}">${esc(d.report_nm)}</a></div>
          ${filer}
        </div>
      </li>`;
    }).join('');
    const n = [...unread].filter((no) => all.some((d) => d.rcept_no === no)).length;
    document.title = n ? `(${n}) 새 공시 · DART 공시 알림` : 'DART 공시 알림';
  }
  const RM = { 유: '유가증권시장 소관', 코: '코스닥시장 소관', 채: '채권상장법인', 넥: '코넥스시장 소관', 공: '공정위 공시', 연: '연결재무제표 포함', 정: '정정 제출 있음', 철: '철회' };
  $('feed').addEventListener('click', (e) => {
    const a = e.target.closest('a[data-no]');
    if (a) markRead(a.dataset.no);
  });

  // ---------- 설정 ----------
  $('interval').value = String(settings.interval);
  $('sound').checked = settings.sound;
  $('workHours').checked = settings.workHours;
  $('interval').addEventListener('change', (e) => { settings.interval = Number(e.target.value); save(); checkAll(); });
  $('sound').addEventListener('change', (e) => { settings.sound = e.target.checked; save(); });
  $('workHours').addEventListener('change', (e) => { settings.workHours = e.target.checked; save(); checkAll(); });
  $('checkNow').addEventListener('click', checkAll);

  // ---------- 시작 ----------
  function showApp() {
    $('keyCard').hidden = true;
    $('app').hidden = false;
    renderWatch();
    renderFeed();
    updateNotifyBtn();
    checkAll();
  }

  api('/api/status')
    .then(({ hasKey }) => {
      if (hasKey) showApp();
      else { $('keyCard').hidden = false; setStatus('인증키 필요'); }
    })
    .catch(() => setStatus('서버에 연결할 수 없습니다. 서버 창이 켜져 있는지 확인하세요.', 'err'));
})();
