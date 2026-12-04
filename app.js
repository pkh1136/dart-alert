// DART 공시 알림 - 웹(GitHub Pages) 버전
// 데이터는 GitHub Actions가 만들어 둔 disclosures.json / corps.json 을 읽는다.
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
  let initialized = store.get('initialized', {});// corp_code -> 첫 확인 완료
  const INTERVALS = [1, 5, 10];
  const settings = Object.assign({ interval: 5, sound: true, period: 3 }, store.get('settings', {}));
  if (!INTERVALS.includes(settings.interval)) settings.interval = 5; // 예전 설정(2분 등)은 5분으로
  const PERIODS = [1, 3, 7, 14];
  if (!PERIODS.includes(settings.period)) settings.period = 3;
  let data = null;                                // 최근 disclosures.json
  let corps = null;                               // [[corp_code, name, stock]]
  let timer = null;
  let running = false;

  const save = () => {
    const keys = Object.keys(seen);
    if (keys.length > 3000) keys.sort().slice(0, keys.length - 3000).forEach((k) => delete seen[k]);
    store.set('watch', watch); store.set('seen', seen); store.set('unread', [...unread]);
    store.set('initialized', initialized); store.set('settings', settings);
  };

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const dartUrl = (no) => `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${no}`;
  const fmtDate = (d) => `${d.slice(0, 4)}.${d.slice(4, 6)}.${d.slice(6, 8)}`;
  const hhmm = (d) => d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
  // 한국 시간 기준 n일 전(n=0이면 오늘)의 yyyymmdd
  const kstYmdAgo = (n) => new Date(Date.now() + 9 * 3600e3 - n * 86400e3).toISOString().slice(0, 10).replace(/-/g, '');
  const NOTIFY_DAYS = 4; // 알림은 최근 4일 이내 공시에만 (수집 범위가 넓어져도 옛날 공시로 알리지 않도록)

  function setStatus(text, kind = '') {
    $('status').className = 'status ' + kind;
    $('statusText').textContent = text;
  }

  async function getJson(file) {
    const res = await fetch(`${file}?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`${file}를 불러오지 못했습니다 (${res.status})`);
    return res.json();
  }

  // ---------- 회사 검색 (상장사 목록을 브라우저에서 검색) ----------
  let searchTimer = null;
  let activeIdx = -1;
  let lastResults = [];

  function searchCorps(q) {
    const query = q.trim().toLowerCase().replace(/\s+/g, '');
    if (!query || !corps) return [];
    const scored = [];
    for (const [code, name, stock] of corps) {
      const n = name.toLowerCase().replace(/\s+/g, '');
      let s = -1;
      if (stock === query) s = 0;
      else if (n === query) s = 1;
      else if (n.startsWith(query)) s = 2;
      else if (n.includes(query)) s = 3;
      if (s >= 0) scored.push([s, { corp_code: code, corp_name: name, stock_code: stock }]);
    }
    scored.sort((a, b) => a[0] - b[0] || a[1].corp_name.length - b[1].corp_name.length);
    return scored.slice(0, 20).map(([, c]) => c);
  }

  $('searchInput').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(runSearch, 150);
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
    msg.className = 'msg';
    if (!q) { box.hidden = true; msg.textContent = ''; return; }
    if (!corps) {
      msg.textContent = '회사 목록을 불러오는 중…';
      try { corps = await getJson('corps.json'); } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; return; }
      if ($('searchInput').value.trim() !== q) return;
    }
    const results = searchCorps(q);
    msg.textContent = results.length ? '' : '검색 결과가 없습니다. (상장사만 검색됩니다)';
    lastResults = results;
    activeIdx = -1;
    box.innerHTML = results.map((c, i) => `
      <li data-i="${i}"><span>${esc(c.corp_name)}</span>
      <small>${esc(c.stock_code)}${watch.some((w) => w.corp_code === c.corp_code) ? ' · 추가됨' : ''}</small></li>`).join('');
    box.hidden = !results.length;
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
    watch.push({ ...c, keywords: '' });
    save();
    renderWatch();
    process();
  }

  function renderWatch() {
    $('watchEmpty').hidden = watch.length > 0;
    $('watchList').innerHTML = watch.map((w, i) => `
      <li class="c${i % 8}">
        <div class="name"><b>${esc(w.corp_name)}</b><small>${esc(w.stock_code || '비상장')} · ${esc(w.corp_code)}</small></div>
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
    delete initialized[w.corp_code];
    save(); renderWatch(); renderFeed();
  });

  const keywordsOf = (w) => (w?.keywords || '').split(',').map((s) => s.trim()).filter(Boolean);
  const matches = (w, d) => { const k = keywordsOf(w); return !k.length || k.some((x) => d.report_nm.includes(x)); };

  // ---------- 확인 ----------
  function items() {
    if (!data) return [];
    return data.items.map((r) => Object.fromEntries(data.fields.map((f, i) => [f, r[i]])));
  }

  // 받은 데이터에서 관심 회사의 새 공시를 찾아 알린다
  function process() {
    if (!data) return;
    const byCode = Object.fromEntries(watch.map((w) => [w.corp_code, w]));
    const fresh = [];
    for (const d of items()) {
      const w = byCode[d.corp_code];
      if (!w || seen[d.rcept_no]) continue;
      seen[d.rcept_no] = Date.now();
      // 처음 추가한 회사의 기존 공시는 알림 없이 '이미 본 것'으로 처리
      if (initialized[d.corp_code] && matches(w, d) && d.rcept_no.slice(0, 8) >= kstYmdAgo(NOTIFY_DAYS - 1)) { unread.add(d.rcept_no); fresh.push(d); }
    }
    watch.forEach((w) => { initialized[w.corp_code] = true; });
    save();
    renderFeed();
    fresh.forEach(notify);
  }

  // manual: '지금 확인' 버튼으로 눌렀을 때 결과를 알려 준다
  async function check(manual = false) {
    if (running) return;
    running = true;
    clearTimeout(timer);
    const btn = $('checkNow');
    btn.disabled = true;
    btn.textContent = '확인 중…';
    $('logoBtn').classList.add('spin');
    const before = data?.generated_at;
    try {
      data = await getJson('disclosures.json');
      process();
      const gen = new Date(data.generated_at);
      const ago = Math.round((Date.now() - gen) / 60000);
      const changed = before && before !== data.generated_at;
      if (ago > 30) setStatus(`DART 데이터 ${hhmm(gen)} 기준 · ${ago}분째 갱신 안 됨`, 'err');
      else if (manual && !changed) setStatus(`방금 확인함 · 아직 새 데이터 없음 (DART 데이터 ${hhmm(gen)} 기준, ${ago}분 전)`, 'ok');
      else setStatus(`DART 데이터 ${hhmm(gen)} 기준 (${ago}분 전)`, 'ok');
    } catch (err) {
      setStatus(err.message, 'err');
    }
    btn.disabled = false;
    btn.textContent = '지금 확인';
    $('logoBtn').classList.remove('spin');
    running = false;
    timer = setTimeout(check, settings.interval * 60 * 1000);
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
    if (!('Notification' in window) || Notification.permission !== 'granted') setStatus('데스크톱 알림을 먼저 허용해 주세요', 'err');
  });

  // ---------- 목록 ----------
  function markRead(no) { unread.delete(no); save(); renderFeed(); }
  $('markRead').addEventListener('click', () => { unread.clear(); save(); renderFeed(); });

  const RM = { 유: '유가증권시장 소관', 코: '코스닥시장 소관', 채: '채권상장법인', 넥: '코넥스시장 소관', 공: '공정위 공시', 연: '연결재무제표 포함', 정: '정정 제출 있음', 철: '철회' };

  function renderFeed() {
    const from = kstYmdAgo(settings.period - 1);
    $('feedTitle').textContent = `최근 공시 (${fmtDate(from)} ~ ${fmtDate(kstYmdAgo(0))})`;
    const colorOf = Object.fromEntries(watch.map((w, i) => [w.corp_code, i % 8]));
    const all = items().filter((d) => d.corp_code in colorOf && d.rcept_no.slice(0, 8) >= from).sort((a, b) => b.rcept_no.localeCompare(a.rcept_no));
    $('feedEmpty').hidden = all.length > 0;
    $('feed').innerHTML = all.map((d) => {
      const isNew = unread.has(d.rcept_no);
      const tags = (d.rm || '').split('').filter((c) => c.trim()).map((c) => `<span class="tag rm" title="${esc(RM[c] || c)}">${esc(c)}</span>`).join('');
      const filer = d.flr_nm && d.flr_nm !== d.corp_name ? `<div class="corp">제출 ${esc(d.flr_nm)}</div>` : '';
      return `<li class="c${colorOf[d.corp_code]}${isNew ? ' new' : ''}">
        <div class="date">${fmtDate(d.rcept_no.slice(0, 8))}</div>
        <div>
          <div class="corp-name">${esc(d.corp_name)}</div>
          <div>${isNew ? '<span class="tag new">NEW</span>' : ''}${tags}<a href="${dartUrl(d.rcept_no)}" target="_blank" rel="noopener" data-no="${d.rcept_no}">${esc(d.report_nm)}</a></div>
          ${filer}
        </div>
      </li>`;
    }).join('');
    const n = all.filter((d) => unread.has(d.rcept_no)).length;
    document.title = n ? `(${n}) 새 공시 · DART 공시 알림` : 'DART 공시 알림';
  }
  $('feed').addEventListener('click', (e) => {
    const a = e.target.closest('a[data-no]');
    if (a) markRead(a.dataset.no);
  });

  // ---------- 설정 ----------
  $('interval').value = String(settings.interval);
  $('sound').checked = settings.sound;
  $('period').value = String(settings.period);
  $('period').addEventListener('change', (e) => { settings.period = Number(e.target.value); save(); renderFeed(); });
  $('interval').addEventListener('change', (e) => { settings.interval = Number(e.target.value); save(); check(); });
  $('sound').addEventListener('change', (e) => { settings.sound = e.target.checked; save(); });
  $('checkNow').addEventListener('click', () => check(true));
  $('logoBtn').addEventListener('click', () => check(true));

  renderWatch();
  updateNotifyBtn();
  check();
})();
