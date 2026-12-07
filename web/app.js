(() => {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const SVGNS = 'http://www.w3.org/2000/svg';
  const native = window.native || { openExternal(u) { window.open(u, '_blank', 'noopener'); }, setOnTop() {}, hideIdlePrompt() {}, getOnTop: async () => false, attention() {}, progress() {}, setTheme() {}, version: async () => '' };
  native.version().then((v) => { if (v) $('#ver').textContent = 'v' + v; }).catch(() => {});

  /* ---------- persistence ---------- */
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  };
  const DEF = { duration: 25, presets: [25, 55], sound: 'chimes', volume: 0.7, reps: 10, every: 3, onTop: true, keep: 30, absence: 4, theme: 'system', accent: 'teal', mode: 'up', dayStart: 4, dayEnd: 4, autoResume: true, autoStart: true, idleMin: 5, promptH: 'right', promptV: 'bottom', promptSound: true, promptGrow: true, promptAfter: 10, promptSoundId: 'flute' };
  const firstRun = localStorage.getItem('timer.settings') === null;   // very first launch: defaults apply and launch at login is switched on
  const S = { ...DEF, ...store.get('timer.settings', {}) };
  if (S.sound !== 'custom' && !Sounds.list.some((x) => x.id === S.sound)) S.sound = DEF.sound;   // sound removed in a previous version
  // migration: the old default presets (27, 52) become the new ones (25, 55)
  if (Array.isArray(S.presets) && S.presets.join() === '27,52') S.presets = DEF.presets;
  if (!I18N.LANGS[S.lang]) S.lang = I18N.detect();
  I18N.setLang(S.lang);
  const t = I18N.t;
  const saveS = () => store.set('timer.settings', S);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  /* ---------- theme and accent color ---------- */
  // [dark, light]: the light theme needs darker tones for contrast
  const ACCENTS = {
    teal: ['#3fd0b8', '#0f8a76'], blue: ['#6ca0f0', '#2f5fb8'], violet: ['#a78bfa', '#6d4fd0'],
    pink: ['#f27aa8', '#c2336f'], orange: ['#f2a65a', '#b8590a'], green: ['#6fd16f', '#2a8a3a'],
  };
  // activity / break / overtime colors: [dark, light]; the user can override each one in the settings
  const DEFAULT_COLORS = { work: ['#a3e635', '#5a9a0a'], rest: ['#9b84e6', '#6a4fc4'], over: ['#ff8a1f', '#d96a00'] };
  const COLOR_VARS = { work: '--work', rest: '--rest', over: '--warm' };
  const COLOR_INPUTS = { work: '#sColWork', rest: '#sColRest', over: '#sColOver' };
  const THEMES = ['system', 'light', 'dark'];
  if (!THEMES.includes(S.theme)) S.theme = 'system';
  if (!ACCENTS[S.accent]) S.accent = 'teal';
  if (S.mode !== 'up' && S.mode !== 'down') S.mode = 'up';
  for (const k of ['dayStart', 'dayEnd']) S[k] = clamp(Math.round(Number(S[k])) || 0, 0, 23);
  // exactly two quick durations (first / second)
  if (!Array.isArray(S.presets)) S.presets = DEF.presets;
  S.presets = [0, 1].map((i) => clamp(Math.round(Number(S.presets[i])) || DEF.presets[i], 1, 600));
  S.absence = [1, 2, 3, 4, 6, 8, 12].includes(Number(S.absence)) ? Number(S.absence) : DEF.absence;   // hours: a longer break is an absence
  S.idleMin = Number.isFinite(Number(S.idleMin)) ? clamp(Math.round(Number(S.idleMin)), 0, 999) : DEF.idleMin;
  if (!['left', 'center', 'right'].includes(S.promptH)) S.promptH = DEF.promptH;
  if (!['top', 'middle', 'bottom'].includes(S.promptV)) S.promptV = DEF.promptV;
  S.promptSound = S.promptSound !== false;
  S.promptGrow = S.promptGrow !== false;
  S.promptAfter = clamp(Math.round(Number(S.promptAfter)) || DEF.promptAfter, 1, 25);   // seconds before the card is highlighted (sound / grow)
  if (!Sounds.list.some((x) => x.id === S.promptSoundId && x.group !== 'classic' && x.id !== 'custom')) S.promptSoundId = DEF.promptSoundId;
  S.promptColors = { a: null, b: null, ...(S.promptColors && typeof S.promptColors === 'object' ? S.promptColors : {}) };
  S.reps = clamp(Math.round(Number(S.reps)) || DEF.reps, 1, 999);
  S.every = clamp(Number(S.every) || DEF.every, 0.5, 999);
  S.colors = { work: null, rest: null, over: null, ...(S.colors && typeof S.colors === 'object' ? S.colors : {}) };
  const darkMQ = window.matchMedia('(prefers-color-scheme: dark)');
  function applyTheme() {
    const light = S.theme === 'light' || (S.theme === 'system' && !darkMQ.matches);
    const i = light ? 1 : 0, r = document.documentElement;
    r.dataset.theme = light ? 'light' : 'dark';
    r.style.setProperty('--accent', ACCENTS[S.accent][i]);
    for (const k in COLOR_VARS) {
      const c = S.colors[k] || DEFAULT_COLORS[k][i];
      r.style.setProperty(COLOR_VARS[k], c);
      const inp = $(COLOR_INPUTS[k]); if (inp) inp.value = c;
    }
    const cs = getComputedStyle(r);
    native.setTheme(cs.getPropertyValue('--bg').trim(), cs.getPropertyValue('--dim').trim());
    document.querySelectorAll('.sw').forEach((b) => {
      b.classList.toggle('on', b.dataset.k === S.accent); b.setAttribute('aria-checked', b.dataset.k === S.accent);
    });
  }
  darkMQ.addEventListener('change', applyTheme);

  /* ---------- timer state ---------- */
  let status = 'idle';          // idle | running | paused
  let acc = 0;                  // ms accumulated before the last start
  let startedAt = 0;
  let alertIdx = 0;             // how many alerts have already played

  const elapsedMs = () => acc + (status === 'running' ? Date.now() - startedAt : 0);
  const targetMs = () => S.duration * 60000;
  const everyMs = () => S.every * 60000;

  function syncAlertIdx() {
    const el = elapsedMs(), t = targetMs();
    alertIdx = el < t ? 0 : clamp(Math.floor((el - t) / everyMs()) + 1, 0, S.reps);
  }

  function setStatus(s) { status = s; document.body.dataset.status = s; }

  function start() {
    if (status === 'running') return;
    // starting from idle or resuming after a real break begins a new cycle: dial back to zero.
    // A break shorter than MIN_BREAK is accidental: it is ignored and the cycle just continues.
    let merged = false;
    if (status === 'paused' && breakMs() < MIN_BREAK) merged = mergeShortBreak();
    else if (status === 'idle' || status === 'paused') { acc = 0; alertIdx = 0; }
    startedAt = Date.now();
    setStatus('running');
    if (!merged) seg('a');
    tick();
  }
  // `at` lets the pause start in the past (inactivity detected later): the time since `at` is not counted
  function pause(at = Date.now()) {
    if (status !== 'running') return;
    acc += at - startedAt;
    setStatus('paused');
    seg('p', at);
    tick();
  }
  function stop() {
    if (status === 'idle') return;
    stoppedByUser = true;   // no auto-start until the user has been away (see inactivity detection)
    acc = 0; alertIdx = 0;
    setStatus('idle');
    seg('p');
    tick();
  }

  /* ---------- activity / break log ---------- */
  const MIN_BREAK = 10000;   // breaks shorter than 10 s are accidental and do not count
  let L = store.get('timer.log', { segs: [], open: null, hb: 0 });
  // undo a too-short break: reopen the activity segment it interrupted, as if it never happened
  function mergeShortBreak() {
    const o = L.open;
    if (!o || o.t !== 'p') return false;
    const prev = L.segs[L.segs.length - 1];
    if (!prev || prev.t !== 'a' || prev.e !== o.s) return false;
    L.segs.pop();
    L.open = { t: 'a', s: prev.s };
    saveLog();
    return true;
  }
  function closeOpen(end) {
    const o = L.open; L.open = null;
    if (!o) return;
    const d = end - o.s;
    if (d < 1000) return;
    if (o.t === 'p' && d < MIN_BREAK) return;
    L.segs.push({ t: o.t, s: o.s, e: end });
  }
  function seg(type, n = Date.now()) {
    closeOpen(n);
    L.open = type ? { t: type, s: n } : null;
    saveLog();
  }
  function saveLog() {
    const cutoff = Date.now() - S.keep * 86400e3;
    L.segs = L.segs.filter((x) => x.e > cutoff);
    L.hb = Date.now();
    store.set('timer.log', L);
  }
  if (L.open) closeOpen(clamp(L.hb || Date.now(), L.open.s, Date.now()));
  saveLog();

  // a "day" starts at the configured start hour and lasts 24 h (so activity after the end hour is not lost)
  function dayBounds(off) {
    const d = new Date(); d.setHours(S.dayStart, 0, 0, 0);
    if (d.getTime() > Date.now()) d.setDate(d.getDate() - 1);
    d.setDate(d.getDate() - off);
    const e = new Date(d); e.setDate(e.getDate() + 1);
    return [d.getTime(), e.getTime()];
  }
  function daySegs(off) {
    const [ds, de] = dayBounds(off);
    const all = L.segs.slice();
    if (L.open) all.push({ t: L.open.t, s: L.open.s, e: Date.now() });
    // a break longer than the absence limit (settings) means the user was away: it is not counted at all
    const absMs = S.absence * 3600e3;
    const r = all.filter((x) => x.t !== 'p' || x.e - x.s <= absMs).map((x) => ({ t: x.t, s: Math.max(x.s, ds), e: Math.min(x.e, de) })).filter((x) => x.e > x.s);
    // breaks count only between the first start and the last activity of the day, whatever their length;
    // the break in progress counts live while the timer is paused
    const first = r.findIndex((x) => x.t === 'a');
    if (first < 0) return [];
    let last = r.length - 1;
    while (r[last].t !== 'a') last--;
    const live = off === 0 && status === 'paused' && L.open && L.open.t === 'p';
    return r.slice(first, live ? r.length : last + 1);
  }
  function stats(off) {
    const segs = daySegs(off);
    let a = 0, p = 0, maxA = 0, nP = 0;
    for (const x of segs) {
      const d = x.e - x.s;
      if (x.t === 'a') { a += d; maxA = Math.max(maxA, d); } else { p += d; nP++; }
    }
    return { segs, a, p, maxA, nP };
  }

  function fmtDur(ms) {
    const s = Math.round(ms / 1000);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
    if (m > 0) return `${m}m`;
    return `${s}s`;
  }
  const hhmm = (t) => new Date(t).toLocaleTimeString(I18N.locale(), { hour: '2-digit', minute: '2-digit' });

  /* ---------- dial ---------- */
  const f = (n) => Math.round(n * 100) / 100;
  const polar = (r, deg) => { const a = deg * Math.PI / 180; return [f(r * Math.sin(a)), f(-r * Math.cos(a))]; };
  function arcPath(r, a0, a1) {
    if (a1 - a0 >= 359.99) {
      const [x, y] = polar(r, 0), [x2, y2] = polar(r, 180);
      return `M${x} ${y}A${r} ${r} 0 1 1 ${x2} ${y2}A${r} ${r} 0 1 1 ${x} ${y}`;
    }
    const [x0, y0] = polar(r, a0), [x1, y1] = polar(r, a1);
    return `M${x0} ${y0}A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1} ${y1}`;
  }

  // fixed tick marks
  (() => {
    let h = '';
    for (let i = 0; i < 60; i++) {
      const top = i === 0, maj = i % 5 === 0;
      const [x0, y0] = polar(top ? 90 : maj ? 92 : 95, i * 6), [x1, y1] = polar(100, i * 6);
      h += `<line class="tick${top ? ' top' : maj ? ' maj' : ''}" x1="${x0}" y1="${y0}" x2="${x1}" y2="${y1}"/>`;
    }
    $('#ticks').innerHTML = h;
  })();

  const ringsG = $('#rings');
  let lastRings = '';
  // outer ring radius = 86, the center stays free for the text
  function drawRings(el) {
    const T = S.duration, Tms = T * 60000, down = S.mode === 'down', over = el >= Tms;
    // in countdown mode the dial starts full (set duration) and empties; past the time it restarts from 0 in the warm color
    const vMs = down ? (over ? el - Tms : Tms - el) : el;
    const m = vMs / 60000;
    const n = Math.max(Math.floor((down && !over ? 0 : m) / 60), Math.ceil(T / 60) - 1) + 1;
    // three stroke weights: elapsed (th) > planned time (thin) > rest of the hour (hair), so the target reads at a glance
    const step = Math.min(10, 44 / n), th = step * 0.88, thin = th * 0.4, hair = th * 0.2;
    const rad = (i) => 86 - th / 2 - i * step;
    let out = '';
    for (let i = 0; i < n; i++) {
      const r = f(rad(i)), a = i * 60, b = a + 60;
      const seg = (x0, x1, cls) => {
        const w = cls === 'plan' ? thin : th;
        const lo = Math.max(x0, a), hi = Math.min(x1, b);
        if (hi - lo <= 0.0005) return '';
        return `<path class="${cls}" d="${arcPath(r, (lo - a) * 6, (hi - a) * 6)}" stroke-width="${f(w)}"/>`;
      };
      out += `<circle class="track" r="${r}" stroke-width="${f(hair)}"/>` + seg(0, T, 'plan') +
        (down ? (over ? seg(0, m, 'over') : seg(0, m, 'done')) : seg(0, Math.min(m, T), 'done') + seg(T, m, 'over'));
    }
    // goal marker: the line across the ring band at the target minute, plus a triangle in the gap outside the
    // outer ring whose tip points out toward the dial tick of that minute
    const k = Math.ceil(T / 60) - 1, rk = rad(k), ang = (T - k * 60) * 6;
    const [mx0, my0] = polar(rk + th / 2 + 1.5, ang), [mx1, my1] = polar(rk - th / 2 - 1.5, ang);
    out += `<line class="markline" x1="${mx0}" y1="${my0}" x2="${mx1}" y2="${my1}"/>`;
    out += `<polygon class="mark" points="0,-94 -3.2,-87 3.2,-87" transform="rotate(${f(ang)})"/>`;
    // hand (one turn per hour) and seconds dot (one turn per minute)
    const ha = (m % 60) * 6;
    const [hx0, hy0] = polar(42, ha), [hx1, hy1] = polar(90, ha);
    out += `<line class="hand" x1="${hx0}" y1="${hy0}" x2="${hx1}" y2="${hy1}"/>`;
    const [sx, sy] = polar(88.5, ((vMs / 1000) % 60) * 6);
    out += `<circle class="sec" cx="${sx}" cy="${sy}" r="1.3"/>`;
    if (out !== lastRings) { ringsG.innerHTML = out; lastRings = out; }
  }

  // length of the break in progress (0 unless paused); resets when the timer resumes or stops
  const breakMs = () => (status === 'paused' && L.open && L.open.t === 'p' ? Date.now() - L.open.s : 0);
  const breakShown = () => { const b = breakMs(); return b >= MIN_BREAK ? b : 0; };

  // current break: thin arc attached to the outer work ring, one lap per hour
  const pauseG = $('#pauseRing');
  let lastPauseRing = '';
  function drawPause(ms) {
    // flush against the outer work ring (its outer edge is at r=86); only the real break sector is drawn
    const m = ms / 60000, R = 86 + 1.1, rem = m % 60;
    let out = '';
    if (ms >= 1000 && rem > 0.0005) out = `<path class="parc" d="${arcPath(R, 0, rem * 6)}"/>`;
    else if (ms >= 1000) out = `<circle class="parc" r="${R}"/>`;
    if (out !== lastPauseRing) { pauseG.innerHTML = out; lastPauseRing = out; }
  }

  // daily bar: fixed scale from the configured day start to day end (an end equal to or before the start means the
  // next day; activity past the end stretches the scale to its hour); empty until the first start
  const dayTl = $('#dayTl'), dayFrom = $('#dayFrom'), dayTot = $('#dayTot'), dayTo = $('#dayTo');
  let lastDay = '', lastDaySec = 0;
  let dayView = { t0: 0, span: 1, segs: [] }; // scale of the bar as last drawn, used by the hover hint

  // hover hint: time under the cursor, or the start-end of the segment under it
  const dayTip = document.createElement('div');
  dayTip.id = 'dayTip';
  document.body.appendChild(dayTip);
  dayTl.addEventListener('mousemove', (e) => {
    const r = dayTl.getBoundingClientRect();
    const at = dayView.t0 + ((e.clientX - r.left) / r.width) * dayView.span;
    const seg = dayView.segs.find((x) => at >= x.s && at <= x.e);
    dayTip.textContent = seg ? `${hhmm(seg.s)} – ${hhmm(seg.e)} · ${fmtDur(seg.e - seg.s)}` : hhmm(at);
    dayTip.className = seg ? seg.t : '';
    dayTip.style.display = 'block';
    const w = dayTip.offsetWidth;
    dayTip.style.left = Math.max(4, Math.min(e.clientX - w / 2, window.innerWidth - w - 4)) + 'px';
    dayTip.style.top = (r.top - dayTip.offsetHeight - 6) + 'px';
  });
  dayTl.addEventListener('mouseleave', () => { dayTip.style.display = 'none'; });

  // same hint on the per-day bars of the statistics tab (views are rebuilt on every render)
  const sumViews = {};
  const sumBodyEl = $('#sumBody');
  sumBodyEl.addEventListener('mousemove', (e) => {
    const bar = e.target.closest && e.target.closest('.day .tl');
    const v = bar && sumViews[bar.dataset.o];
    if (!v) { dayTip.style.display = 'none'; return; }
    const r = bar.getBoundingClientRect();
    const at = v.t0 + ((e.clientX - r.left) / r.width) * v.span;
    const seg = v.segs.find((x) => at >= x.s && at <= x.e);
    dayTip.textContent = seg ? `${hhmm(seg.s)} – ${hhmm(seg.e)} · ${fmtDur(seg.e - seg.s)}` : hhmm(at);
    dayTip.className = seg ? seg.t : '';
    dayTip.style.display = 'block';
    const w = dayTip.offsetWidth;
    dayTip.style.left = Math.max(4, Math.min(e.clientX - w / 2, window.innerWidth - w - 4)) + 'px';
    dayTip.style.top = (r.top - dayTip.offsetHeight - 6) + 'px';
  });
  sumBodyEl.addEventListener('mouseleave', () => { dayTip.style.display = 'none'; });

  // fixed scale of the daily bar for the day `off` days ago (shared by the dial bar and the statistics rows)
  function dayScale(off, st) {
    const [t0, de] = dayBounds(off);
    let t1 = t0 + (((S.dayEnd - S.dayStart + 24) % 24) || 24) * 3600e3;
    const lastEnd = st.segs.length ? st.segs[st.segs.length - 1].e : 0;
    if (lastEnd > t1) { const d = new Date(lastEnd); d.setMinutes(0, 0, 0); t1 = Math.min(d.getTime() + 3600e3, de); }
    return { t0, t1, span: t1 - t0 };
  }

  function drawDay() {
    const sec = Math.floor(Date.now() / 1000);
    if (sec === lastDaySec) return;
    lastDaySec = sec;
    const st = stats(0);
    const { t0, t1, span } = dayScale(0, st);
    dayView = { t0, span, segs: st.segs };
    let tl = '', tot = '';
    if (st.segs.length) {
      tl = st.segs.map((x) => `<i class="${x.t}" style="left:${((x.s - t0) / span) * 100}%;width:${Math.max(((x.e - x.s) / span) * 100, 0.3)}%"></i>`).join('');
      tot = `<span class="k a">${fmtDur(st.a)}</span><span class="k p">${fmtDur(st.p)}</span>`;
    }
    const from = hhmm(t0), to = hhmm(t1);
    const key = tl + '|' + from + '|' + to + '|' + tot;
    if (key === lastDay) return;
    lastDay = key;
    dayTl.innerHTML = tl; dayFrom.textContent = from; dayTo.textContent = to; dayTot.innerHTML = tot;
  }

  function fmtClock(ms) {
    const s = Math.floor(ms / 1000);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
    const p = (v) => String(v).padStart(2, '0');
    return h > 0 ? `${h}:${p(m)}:${p(ss)}` : `${p(m)}:${p(ss)}`;
  }

  const tMain = $('#tMain'), tTop = $('#tTop'), tBot = $('#tBot'), btnResume = $('#btnResume');
  let lastProg = '';
  function render(el) {
    drawRings(el);
    drawPause(breakShown());
    drawDay();
    const T = targetMs(), over = el >= T;
    const down = S.mode === 'down';
    const txt = down
      ? (status === 'idle' ? fmtClock(T) : over ? '+' + fmtClock(el - T) : fmtClock(Math.ceil((T - el) / 1000) * 1000))
      : fmtClock(el);
    const brk = status === 'paused' ? breakShown() : 0;   // real break in progress: show how long it lasts
    const shownTxt = brk ? fmtClock(brk) : txt;
    tMain.textContent = shownTxt;
    tMain.classList.toggle('long', shownTxt.length > 5);
    tMain.classList.toggle('over', over && !brk);
    btnResume.hidden = !brk;
    tTop.textContent = brk ? t('break_from') : status === 'idle' ? t('ready') : status === 'paused' ? t('paused') : down ? (over ? t('beyond') : t('remaining')) : t('elapsed');
    tBot.classList.toggle('over', over);
    tBot.textContent = status === 'idle' || brk ? '' : down
      ? (over ? `${alertIdx}/${S.reps}` : t('spent', fmtClock(el)))
      : over ? t('over', fmtClock(el - T), `${alertIdx}/${S.reps}`) : t('left', fmtClock(Math.ceil((T - el) / 1000) * 1000));
    document.title = status === 'idle' ? 'Sit-less Timer' : `${txt} – Sit-less Timer`;

    // taskbar
    let key;
    if (status === 'idle') key = 'off';
    else if (over) key = 'over';
    else key = 'p' + Math.round((el / T) * 100);
    if (key !== lastProg) {
      lastProg = key;
      if (key === 'off') native.progress(-1);
      else if (key === 'over') native.progress(1, 'error');
      else native.progress(Math.min(el / T, 1), status === 'paused' ? 'paused' : 'normal');
    }
  }

  /* ---------- tick loop ---------- */
  function fire() {
    Sounds.play(S.sound, S.volume);
    native.attention();
    const st = $('#stage');
    st.classList.remove('pulse'); void st.offsetWidth; st.classList.add('pulse');
  }
  let lastHb = 0;
  function tick() {
    const el = elapsedMs();
    if (status === 'running') {
      // after the PC sleeps several alerts may have expired: play only one
      let due = 0;
      while (alertIdx < S.reps && el >= targetMs() + alertIdx * everyMs()) {
        alertIdx++;
        due++;
      }
      if (due) fire();
    }
    // heartbeat also while paused/stopped, so a break in progress survives an app restart
    if (status !== 'idle' && Date.now() - lastHb > 5000) { lastHb = Date.now(); saveLog(); }
    render(el);
  }
  // One redraw every 500 ms, aligned to the moment the displayed second changes (so the digits are never late).
  // Events (start, pause, settings...) call tick() directly, so they still update the display immediately.
  // TODO: measure CPU at 200 ms vs 1 s (see TODO.md) before deciding the final interval.
  // PC sleep / modern standby: no code runs while the machine sleeps, but Date.now() keeps going, so a running timer
  // would count the whole night as work. The loop ticks every 500 ms (at most ~60 s when the window is throttled in
  // the background): a longer gap means the machine was asleep. The timer then pauses retroactively from the last
  // tick, so the sleep counts as a break, and the first input resumes it (like an inactivity pause).
  // The desktop app also gets the OS notifications (see onPowerSleep below), which catch Modern Standby too: there the
  // app can keep ticking slowly for a while with the screen off, so the gap alone may never exceed SLEEP_GAP.
  const SLEEP_GAP = 120000;
  let lastLoopAt = Date.now();
  // pause a running timer from the moment `at` (sleep or screen off), so that time is a break, not work.
  // The first input afterwards resumes it, as after an inactivity pause.
  function pauseForSleep(at) {
    if (status !== 'running' || at < startedAt) return;   // `at` before the current run: the timer was restarted after waking up
    cancelPrompt();
    pause(Math.min(at, Date.now()));
    pausedByIdle = true;
    sleepAt = at;
  }
  // new day (configured start hour): a paused timer goes back to idle, so the dial and the break counter start from zero.
  // A running timer is left alone (late-night work); the statistics are split at the day start anyway.
  let dayKey = dayBounds(0)[0], dayKeyStart = S.dayStart;
  function checkClock() {
    const now = Date.now();
    if (now - lastLoopAt > SLEEP_GAP) pauseForSleep(lastLoopAt);
    lastLoopAt = now;
    const k = dayBounds(0)[0];
    if (S.dayStart === dayKeyStart && k > dayKey && status === 'paused') {
      acc = 0; alertIdx = 0; pausedByIdle = false;
      setStatus('idle');
    }
    dayKey = k; dayKeyStart = S.dayStart;
  }
  (function loop() {
    checkClock();
    tick();
    const phase = status === 'running' ? elapsedMs() % 500 : Date.now() % 500;
    setTimeout(loop, 500 - phase + 15);
  })();

  /* ---------- top bar ---------- */
  function refreshToday() {
    const st = stats(0);
    $('#today').textContent = st.a + st.p === 0 ? t('today_none') : t('today_fmt', fmtDur(st.a), fmtDur(st.p));
  }
  setInterval(refreshToday, 10000);

  /* ---------- duration ---------- */
  const chipsEl = $('#chips'), durIn = $('#durIn'), durEdit = $('#durEdit');
  let otherBtn, prevDur = S.duration;
  const MIN_UNIT = '<span class="u-long">min</span><span class="u-short">m</span>';   // the unit shrinks to "m" in a very small window (see style.css)
  function buildChips() {
    chipsEl.innerHTML = '';
    for (const p of S.presets) {
      const b = document.createElement('button');
      b.className = 'chip'; b.innerHTML = p + MIN_UNIT; b.dataset.v = p;
      b.addEventListener('click', () => setDuration(p));
      chipsEl.appendChild(b);
    }
    // last chip: custom duration (shows the value if it is not a preset)
    otherBtn = document.createElement('button');
    otherBtn.className = 'chip other'; otherBtn.title = t('title_other');
    otherBtn.addEventListener('click', openEdit);
    chipsEl.appendChild(otherBtn);
    markChips();
  }
  function markChips() {
    const preset = S.presets.includes(S.duration);
    chipsEl.querySelectorAll('.chip[data-v]').forEach((c) => c.classList.toggle('on', Number(c.dataset.v) === S.duration));
    otherBtn.classList.toggle('on', !preset);
    otherBtn.innerHTML = '✎ ' + (preset ? t('other') : S.duration + MIN_UNIT);
    if (document.activeElement !== durIn) durIn.value = S.duration;
  }
  function openEdit() {
    prevDur = S.duration;
    chipsEl.hidden = true; durEdit.hidden = false;
    durIn.focus(); durIn.select();
  }
  function closeEdit() {
    durEdit.hidden = true; chipsEl.hidden = false;
    durIn.value = S.duration; markChips();
  }
  function setDuration(v) {
    v = Math.round(Number(v));
    if (!(v >= 1)) return;
    S.duration = clamp(v, 1, 600);
    saveS(); syncAlertIdx(); markChips(); lastProg = ''; tick();
  }
  // drag the goal triangle around the dial to set the duration (1 min steps); the angle is unwrapped so that
  // crossing 12 o'clock moves to the next / previous hour lap
  (() => {
    const dial = $('#dial'), stage = $('#stage');
    const geom = (e) => {
      const r = dial.getBoundingClientRect(), sc = Math.min(r.width, r.height) / 208;
      const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
      return { rad: Math.hypot(dx, dy) / sc, ang: (Math.atan2(dx, -dy) * 180 / Math.PI + 360) % 360 };
    };
    const markAngle = () => ((S.duration - (Math.ceil(S.duration / 60) - 1) * 60) * 6) % 360;
    const near = (e) => {
      if (e.target.closest('button, input, a, select')) return false;
      const g = geom(e);
      if (g.rad < 78 || g.rad > 104) return false;
      const d = Math.abs(((g.ang - markAngle() + 540) % 360) - 180);
      return d <= 9;
    };
    let drag = null;
    stage.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !near(e)) return;
      e.preventDefault();
      stage.setPointerCapture(e.pointerId);
      drag = { id: e.pointerId, prev: geom(e).ang, startT: S.duration, acc: 0 };
      stage.style.cursor = 'grabbing';
    });
    stage.addEventListener('pointermove', (e) => {
      if (!drag) { stage.style.cursor = near(e) ? 'grab' : ''; return; }
      if (e.pointerId !== drag.id) return;
      const a = geom(e).ang;
      drag.acc += ((a - drag.prev + 540) % 360) - 180;
      drag.prev = a;
      const v = clamp(Math.round(drag.startT + drag.acc / 6), 1, 600);
      if (v !== S.duration) setDuration(v);
    });
    const end = (e) => { if (drag && e.pointerId === drag.id) { drag = null; stage.style.cursor = ''; } };
    stage.addEventListener('pointerup', end);
    stage.addEventListener('pointercancel', end);
  })();
  // − / +: mousedown must not take focus from the field, otherwise editing closes
  for (const [id, d] of [['#durDec', -1], ['#durInc', 1]]) {
    const b = $(id);
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => { setDuration(clamp(S.duration + d, 1, 600)); durIn.value = S.duration; });
  }
  durIn.addEventListener('input', () => { const v = Number(durIn.value); if (v >= 1) setDuration(v); });
  durIn.addEventListener('blur', closeEdit);
  durIn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') durIn.blur();
    else if (e.key === 'Escape') { setDuration(prevDur); durIn.blur(); }
  });

  /* ---------- inactivity detection (system-wide keyboard / mouse) ---------- */
  // 1) Running: after S.idleMin minutes without input, "Are you still there?" cards appear on every monitor for
  //    PROMPT_MS. Any input (or the button) cancels it. Otherwise the timer pauses retroactively, from the last
  //    input, so the away time is not counted as sitting. Reading without touching anything is safe: the card is shown.
  // 2) Paused by this check (always) or paused by hand + autoResume setting: once away for MIN_BREAK, the first input
  //    restarts the timer (new cycle).
  // 3) Idle (ready) + autoStart setting: the first input starts the timer. Not for input on this window, and not
  //    right after a deliberate Stop (the user must be away for MIN_BREAK first).
  const PROMPT_MS = 30000;   // total countdown; the card is highlighted (sound and / or grow) after S.promptAfter seconds
  let awayArmed = false, awayStatus = '', awayFrom = 0, lastIdle = 0, idleBusy = false, promptAt = 0;
  let cueDone = false;   // the cue was already played for this prompt
  let lastLocalInput = 0;     // last keyboard / mouse event received by this window (the system-wide idle time cannot tell where it came from)
  for (const ev of ['pointermove', 'pointerdown', 'keydown', 'wheel']) window.addEventListener(ev, () => { lastLocalInput = Date.now(); }, { capture: true, passive: true });
  let stoppedByUser = false;  // a deliberate Stop: auto-start stays off until the user has been away for MIN_BREAK
  let pausedByIdle = false;   // the current pause was started by the inactivity check: the first input resumes it
  let sleepAt = 0;            // the current pause was started by sleep / screen off at this moment (0 = not)
  const hex6 = (c) => { c = (c || '').trim().replace('#', ''); if (c.length === 3) c = c.replace(/./g, '$&$&'); return c; };
  // card colors: a diagonal gradient of two colors (vivid by default, so it stands out on dark and light desktops).
  // The text color (dark or white) is the one with the better worst-case contrast against both colors, and the plate
  // behind the text is the opposite color, so the text stays readable even with similar or clashing colors.
  const PROMPT_DEFAULT = { a: '#ff9f1c', b: '#e8457c' };
  const lum = (hex) => {
    const c = [0, 2, 4].map((i) => parseInt(hex.substr(i, 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const contrast = (x, y) => { const [hi, lo] = [lum(x), lum(y)].sort((p, q) => q - p); return (hi + 0.05) / (lo + 0.05); };
  function promptPalette() {
    const ca = hex6(S.promptColors.a || PROMPT_DEFAULT.a), cb = hex6(S.promptColors.b || PROMPT_DEFAULT.b);
    const dark = '101616', light = 'ffffff';
    const worst = (t) => Math.min(contrast(t, ca), contrast(t, cb));
    const tx = worst(dark) >= worst(light) ? dark : light;
    return { ca, cb, tx, pl: tx === dark ? light : dark };
  }
  function showPrompt(seconds = PROMPT_MS / 1000) {
    native.showIdlePrompt({ seconds, end: Date.now() + seconds * 1000, lang: S.lang, h: S.promptH, v: S.promptV, growAfter: S.promptGrow ? S.promptAfter * 1000 : 0, ...promptPalette() });
  }
  // gentle cue once the card has started to grow (not immediately): a single soft note, never over an alarm in progress
  const playCue = () => Sounds.play(S.promptSoundId, Math.min(S.volume, 0.5));
  function promptCue() {
    if (S.promptSound && !Sounds.playing) playCue();
  }
  function cancelPrompt() { if (!promptAt) return; promptAt = 0; native.hideIdlePrompt(); }
  // settings preview: shows the card for a few seconds with the current options (and the cue, to hear it)
  // Like the real prompt, any keyboard / mouse input closes it (after a short grace: the click on the test button is input too).
  let testTimers = [], testWatch = 0;
  function endTest() { testTimers.forEach(clearTimeout); testTimers = []; clearInterval(testWatch); testWatch = 0; native.hideIdlePrompt(); }
  function testPrompt() {
    testTimers.forEach(clearTimeout); testTimers = []; clearInterval(testWatch);
    const testSecs = Math.max(14, S.promptAfter + 4);
    showPrompt(testSecs);
    const t0 = Date.now();
    let prev = null;
    testWatch = setInterval(async () => {
      try {
        const idle = await native.idleMs();
        if (idle === null) return;
        if (Date.now() - t0 > 1500 && prev !== null && idle < prev) { endTest(); return; }
        prev = idle;
      } catch {}
    }, 250);
    testTimers = [setTimeout(promptCue, S.promptAfter * 1000), setTimeout(endTest, testSecs * 1000)];
  }
  if (native.onPowerSleep) native.onPowerSleep(pauseForSleep);
  if (native.onIdleYes) native.onIdleYes(() => { cancelPrompt(); if (testTimers.length) endTest(); });
  setInterval(async () => {
    if (!native.idleMs) return;
    const askOn = S.idleMin > 0 && status === 'running';
    if (status !== 'paused') { pausedByIdle = false; sleepAt = 0; }
    const resumeOn = (S.autoResume || pausedByIdle) && status === 'paused';
    const startOn = S.autoStart && status === 'idle';
    if (!askOn && !resumeOn && !startOn) { cancelPrompt(); awayArmed = false; lastIdle = null; return; }
    if (idleBusy) return;
    idleBusy = true;
    try {
      const st = status;
      const idle = await native.idleMs();
      const now = Date.now();
      if (idle === null || status !== st) return;
      if (startOn) {
        if (idle >= MIN_BREAK) stoppedByUser = false;
        // first input from the ready state starts the timer; input made on the timer window itself is just the user
        // using the app (not counted), and right after a deliberate Stop the user must first be away
        if (!stoppedByUser && lastIdle !== null && idle < lastIdle && now - lastLocalInput > 1500) start();
      } else if (askOn) {
        if (promptAt) {
          if (!cueDone && now - promptAt >= S.promptAfter * 1000) { cueDone = true; promptCue(); }
          if (idle < lastIdle) cancelPrompt();                       // input: the user is here
          else if (now - promptAt >= PROMPT_MS) { cancelPrompt(); pause(Math.max(awayFrom, startedAt)); pausedByIdle = true; }
        } else if (idle >= S.idleMin * 60000) {
          awayFrom = now - idle; promptAt = now; cueDone = false; showPrompt();
        }
      } else if (sleepAt) {
        // paused by sleep / screen off: the first input made at least MIN_BREAK after it (e.g. waking the PC) resumes.
        // Input right around the sleep moment (the keys or click that put the PC to sleep) does not.
        if (now - idle > sleepAt + MIN_BREAK) { sleepAt = 0; start(); }
      } else {
        if (awayArmed && awayStatus !== status) awayArmed = false;   // status changed meanwhile: the away period is void
        if (idle >= MIN_BREAK) {
          if (!awayArmed) { awayArmed = true; awayStatus = status; }
        } else if (awayArmed && idle < lastIdle) {
          awayArmed = false; start();                                // input after being away: restart (new cycle)
        }
      }
      lastIdle = idle;
    } catch {} finally { idleBusy = false; }
  }, 500);

  /* ---------- buttons ---------- */
  $('#btnGo').addEventListener('click', () => (status === 'running' ? pause() : start()));
  $('#btnStop').addEventListener('click', stop);
  btnResume.addEventListener('click', start);
  window.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    if (e.key === 'Escape') return closePanels();
    if (e.code === 'Space' && tag !== 'input' && tag !== 'select' && tag !== 'button') {
      e.preventDefault();
      status === 'running' ? pause() : start();
    }
  });

  /* ---------- panels ---------- */
  const pSet = $('#pSet'), pSum = $('#pSum'), pAbout = $('#pAbout');
  function closePanels() {
    pSet.classList.remove('open'); pSum.classList.remove('open'); pAbout.classList.remove('open');
    $('#btnSet').classList.remove('on'); $('#btnSum').classList.remove('on'); $('#btnAbout').classList.remove('on');
  }
  function toggle(panel, btn) {
    const was = panel.classList.contains('open');
    closePanels();
    if (!was) { panel.classList.add('open'); btn.classList.add('on'); if (panel === pSum) renderSummary(); }
  }
  $('#btnSet').addEventListener('click', () => toggle(pSet, $('#btnSet')));
  $('#btnSum').addEventListener('click', () => toggle(pSum, $('#btnSum')));
  $('#btnAbout').addEventListener('click', () => toggle(pAbout, $('#btnAbout')));

  // settings
  const sSound = $('#sSound'), sLang = $('#sLang');
  function buildSoundOptions() {
    sSound.innerHTML = '';
    for (const g of Sounds.groups) {
      const og = document.createElement('optgroup');
      og.label = I18N.groupName(g);
      for (const s of Sounds.list.filter((x) => x.group === g)) {
        const o = document.createElement('option');
        o.value = s.id; o.textContent = I18N.soundName(s.id, s.name); og.appendChild(o);
      }
      sSound.appendChild(og);
    }
    sSound.value = S.sound;
  }
  buildSoundOptions();
  const customMsg = $('#customMsg'), sUnload = $('#sUnload');
  function syncCustom(err) {
    sUnload.hidden = !Sounds.hasCustom;
    customMsg.textContent = err ? I18N.t(err) : I18N.t('custom_hint');
    customMsg.style.color = err ? 'var(--accent)' : '';
  }
  Sounds.loadCustom().then(() => {
    if (S.sound === 'custom' && !Sounds.hasCustom) { S.sound = DEF.sound; saveS(); }
    buildSoundOptions(); syncCustom();
  });
  $('#sLoad').addEventListener('click', () => $('#sFile').click());
  $('#sFile').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      await Sounds.setCustom(f);
      S.sound = 'custom'; saveS(); buildSoundOptions(); syncCustom();
      Sounds.play(S.sound, S.volume);
    } catch (err) { syncCustom(err.message === 'size' ? 'custom_err_size' : 'custom_err_fmt'); }
  });
  sUnload.addEventListener('click', async () => {
    await Sounds.clearCustom();
    if (S.sound === 'custom') { S.sound = DEF.sound; saveS(); }
    buildSoundOptions(); syncCustom();
  });
  for (const [k, v] of Object.entries(I18N.LANGS)) {
    const o = document.createElement('option'); o.value = k; o.textContent = v; sLang.appendChild(o);
  }
  sLang.value = S.lang;

  const sTheme = $('#sTheme'), sAccent = $('#sAccent');
  function buildThemeOptions() {
    sTheme.innerHTML = '';
    for (const k of THEMES) {
      const o = document.createElement('option'); o.value = k; o.textContent = t('th_' + k); sTheme.appendChild(o);
    }
    sTheme.value = S.theme;
    sAccent.querySelectorAll('.sw').forEach((b) => { b.title = b.ariaLabel = t('ac_' + b.dataset.k); });
  }
  for (const k of Object.keys(ACCENTS)) {
    const b = document.createElement('button');
    b.className = 'sw'; b.dataset.k = k; b.setAttribute('role', 'radio'); b.style.setProperty('--c', ACCENTS[k][0]);
    b.addEventListener('click', () => { S.accent = k; saveS(); applyTheme(); });
    sAccent.appendChild(b);
  }
  const sMode = $('#sMode');
  function buildModeOptions() {
    sMode.innerHTML = '';
    for (const k of ['up', 'down']) {
      const o = document.createElement('option'); o.value = k; o.textContent = t('mode_' + k); sMode.appendChild(o);
    }
    sMode.value = S.mode;
  }
  function setMode(m) { S.mode = m; saveS(); sMode.value = m; tick(); }
  sMode.addEventListener('change', () => setMode(sMode.value));
  tMain.addEventListener('click', () => setMode(S.mode === 'up' ? 'down' : 'up'));
  buildModeOptions();
  sTheme.addEventListener('change', () => { S.theme = sTheme.value; saveS(); applyTheme(); });
  buildThemeOptions();
  sLang.addEventListener('change', () => {
    S.lang = sLang.value; saveS(); I18N.setLang(S.lang); I18N.apply();
    buildSoundOptions(); buildKeepOptions(); buildAbsOptions(); buildThemeOptions(); buildModeOptions(); buildPromptOptions(); buildChips(); refreshToday(); tick();
    if (pSum.classList.contains('open')) renderSummary();
  });
  sSound.value = S.sound;
  $('#sVol').value = S.volume;
  $('#sReps').value = S.reps;
  $('#sEvery').value = S.every;
  $('#sPre1').value = S.presets[0];
  $('#sPre2').value = S.presets[1];
  $('#sTop').checked = !!S.onTop;
  native.setOnTop(S.onTop);
  // position selects of the "Are you still there?" card (labels follow the language)
  function buildPromptOptions() {
    const fill = (sel, keys, cur) => {
      sel.innerHTML = '';
      for (const k of keys) { const o = document.createElement('option'); o.value = k; o.textContent = t('pos_' + k); sel.appendChild(o); }
      sel.value = cur;
    };
    fill($('#sPromptH'), ['left', 'center', 'right'], S.promptH);
    fill($('#sPromptV'), ['top', 'middle', 'bottom'], S.promptV);
    // cue sound: same groups as the main list, minus the classical pieces (too long and too recognizable) and the personal sound
    const sel = $('#sPromptSndId');
    sel.innerHTML = '';
    for (const g of Sounds.groups.filter((x) => x !== 'classic' && x !== 'mine')) {
      const og = document.createElement('optgroup');
      og.label = I18N.groupName(g);
      for (const s of Sounds.list.filter((x) => x.group === g)) {
        const o = document.createElement('option');
        o.value = s.id; o.textContent = I18N.soundName(s.id, s.name); og.appendChild(o);
      }
      sel.appendChild(og);
    }
    sel.value = S.promptSoundId;
  }
  $('#sPromptSndId').addEventListener('change', () => { S.promptSoundId = $('#sPromptSndId').value; saveS(); playCue(); });
  $('#sPromptSndPlay').addEventListener('click', () => { if (Sounds.playing) Sounds.stop(); else playCue(); });
  $('#sPromptH').addEventListener('change', () => { S.promptH = $('#sPromptH').value; saveS(); });
  $('#sPromptV').addEventListener('change', () => { S.promptV = $('#sPromptV').value; saveS(); });
  // inactivity options: desktop app on Windows only (needs the system-wide idle time)
  if (window.native && native.idleMs) {
    native.idleMs().then((v) => {
      if (v === null) return;
      const sResume = $('#sResume'), sIdle = $('#sIdle');
      $('#rowResume').hidden = false; $('#rowIdle').hidden = false; $('#grpPrompt').hidden = false;
      buildPromptOptions();
      const inA = $('#sPromptCa'), inB = $('#sPromptCb');
      const syncPromptColors = () => { inA.value = S.promptColors.a || PROMPT_DEFAULT.a; inB.value = S.promptColors.b || PROMPT_DEFAULT.b; };
      syncPromptColors();
      inA.addEventListener('input', () => { S.promptColors.a = inA.value; saveS(); });
      inB.addEventListener('input', () => { S.promptColors.b = inB.value; saveS(); });
      $('#sPromptReset').addEventListener('click', () => { S.promptColors = { a: null, b: null }; saveS(); syncPromptColors(); });
      $('#sPromptTest').addEventListener('click', testPrompt);
      const sSnd = $('#sPromptSnd');
      sSnd.checked = S.promptSound;
      sSnd.addEventListener('change', () => { S.promptSound = sSnd.checked; saveS(); });
      const sGrow = $('#sPromptGrow'), sAfter = $('#sPromptAfter');
      sGrow.checked = S.promptGrow;
      sGrow.addEventListener('change', () => { S.promptGrow = sGrow.checked; saveS(); });
      sAfter.value = S.promptAfter;
      sAfter.addEventListener('input', () => {
        const n = Math.round(Number(sAfter.value));
        if (sAfter.value !== '' && n >= 1) { S.promptAfter = clamp(n, 1, 25); saveS(); }
      });
      sAfter.addEventListener('change', () => { sAfter.value = S.promptAfter; });
      const sStart = $('#sStart');
      $('#rowStart').hidden = false;
      sStart.checked = !!S.autoStart;
      sStart.addEventListener('change', () => { S.autoStart = sStart.checked; saveS(); });
      sResume.checked = !!S.autoResume;
      sResume.addEventListener('change', () => { S.autoResume = sResume.checked; saveS(); });
      sIdle.value = S.idleMin;
      sIdle.addEventListener('input', () => {
        const n = Math.round(Number(sIdle.value));
        if (sIdle.value !== '' && n >= 0) { S.idleMin = clamp(n, 0, 999); saveS(); }
      });
      sIdle.addEventListener('change', () => { sIdle.value = S.idleMin; });
    }).catch(() => {});
  }
  // launch at login: only in the desktop app, and the checkbox mirrors the real OS state
  if (window.native && native.getAutostart) {
    const sAuto = $('#sAuto');
    $('#rowAuto').hidden = false;
    native.getAutostart().then(async (v) => {
      if (firstRun && !v) { try { await native.setAutostart(true); v = true; } catch {} }   // on by default, the user can switch it off
      sAuto.checked = !!v;
    }).catch(() => { $('#rowAuto').hidden = true; });
    if (firstRun) saveS();   // remember that the first launch is done, so the choice is never forced again
    sAuto.addEventListener("change", () => {
      native.setAutostart(sAuto.checked).catch(() => { sAuto.checked = !sAuto.checked; });
    });
  }

  sSound.addEventListener('change', () => { S.sound = sSound.value; saveS(); Sounds.play(S.sound, S.volume); });
  const sPlay = $('#sPlay');
  const PLAY_ICON = '<path d="M8 5.5v13l11-6.5z"/>', STOP_ICON = '<rect x="6.5" y="6.5" width="11" height="11" rx="1.5"/>';
  Sounds.onState = (playing) => {
    sPlay.querySelector('svg').innerHTML = playing ? STOP_ICON : PLAY_ICON;
    sPlay.title = t(playing ? 'stop' : 'play');
    sPlay.setAttribute('aria-label', sPlay.title);
  };
  sPlay.addEventListener('click', () => { if (Sounds.playing) Sounds.stop(); else Sounds.play(S.sound, S.volume); });
  $('#sVol').addEventListener('change', () => { S.volume = Number($('#sVol').value); saveS(); Sounds.play(S.sound, S.volume); });
  // numeric fields accept at most 3 integer digits (registered before the handlers below, so they see the trimmed value)
  const limitDigits = (el, n = 3) => el.addEventListener('input', () => {
    const [i, f] = el.value.split('.');
    if (i.length > n) el.value = i.slice(0, n) + (f !== undefined ? '.' + f : '');
  });
  for (const el of [$('#sReps'), $('#sEvery'), $('#sPre1'), $('#sPre2'), durIn]) limitDigits(el);
  $('#sReps').addEventListener('input', () => {
    const v = Math.round(Number($('#sReps').value));
    if (v >= 1) { S.reps = clamp(v, 1, 999); saveS(); syncAlertIdx(); }
  });
  $('#sEvery').addEventListener('input', () => {
    const v = Number($('#sEvery').value);
    if (v >= 0.5) { S.every = clamp(v, 0.5, 999); saveS(); syncAlertIdx(); }
  });
  [$('#sPre1'), $('#sPre2')].forEach((el, idx) => {
    el.addEventListener('input', () => {
      const v = Math.round(Number(el.value));
      if (v >= 1) { S.presets[idx] = clamp(v, 1, 600); saveS(); buildChips(); }
    });
    el.addEventListener('change', () => { el.value = S.presets[idx]; });   // restore a valid value if left empty / out of range
  });
  for (const k in COLOR_INPUTS) {
    $(COLOR_INPUTS[k]).addEventListener('input', (e) => { S.colors[k] = e.target.value; saveS(); applyTheme(); });
  }
  $('#sColReset').addEventListener('click', () => { S.colors = { work: null, rest: null, over: null }; saveS(); applyTheme(); });
  const sKeep = $('#sKeep');
  function buildKeepOptions() {
    sKeep.innerHTML = '';
    // values are days; shown as days up to 15, as months from 30 (30 d = 1 month, 90 d = 3, 180 d = 6) and 365 d = 1 year
    for (const d of [7, 15, 30, 90, 180, 365]) {
      const o = document.createElement('option'); o.value = d;
      o.textContent = d < 30 ? t('days', d) : d === 30 ? t('month_1') : d === 365 ? t('year_1') : t('months', d / 30);
      sKeep.appendChild(o);
    }
    sKeep.value = S.keep;
  }
  buildKeepOptions();
  const sAbs = $('#sAbs');
  function buildAbsOptions() {
    sAbs.innerHTML = '';
    for (const h of [1, 2, 3, 4, 6, 8, 12]) { const o = document.createElement('option'); o.value = h; o.textContent = t('hours_n', h); sAbs.appendChild(o); }
    sAbs.value = S.absence;
  }
  buildAbsOptions();
  sAbs.addEventListener('change', () => { S.absence = Number(sAbs.value); saveS(); refreshToday(); if (pSum.classList.contains('open')) renderSummary(); });
  sKeep.addEventListener('change', () => { S.keep = Number(sKeep.value); saveS(); saveLog(); refreshToday(); });
  const sDayStart = $('#sDayStart'), sDayEnd = $('#sDayEnd');
  for (const sel of [sDayStart, sDayEnd]) {
    for (let h = 0; h < 24; h++) {
      const o = document.createElement('option'); o.value = h; o.textContent = String(h).padStart(2, '0') + ':00'; sel.appendChild(o);
    }
  }
  sDayStart.value = S.dayStart; sDayEnd.value = S.dayEnd;
  const onDayChange = () => {
    S.dayStart = Number(sDayStart.value); S.dayEnd = Number(sDayEnd.value);
    saveS(); lastDay = ''; lastDaySec = 0; refreshToday(); tick();
  };
  sDayStart.addEventListener('change', onDayChange);
  sDayEnd.addEventListener('change', onDayChange);
  $('#sClear').addEventListener('click', () => {
    if (!confirm(t('clear_q'))) return;
    L.segs = [];
    if (L.open) L.open.s = Date.now();
    saveLog(); refreshToday();
    if (pSum.classList.contains('open')) renderSummary();
  });
  $('#sTop').addEventListener('change', () => { S.onTop = $('#sTop').checked; saveS(); native.setOnTop(S.onTop); });

  // summary
  const DAYF = { weekday: 'short', day: 'numeric', month: 'short' };
  // list view: 'week' = calendar week Monday-Sunday (full rows), 'month' = calendar month 1..last day (compact rows:
  // only the day bar). Oldest day first; days still to come are shown dimmed and empty.
  // sumPage 0 is the current period, 1 the previous one, and so on (as far back as the kept history goes)
  let sumView = 'week', sumPage = 0;
  const DAY_MS = 86400e3;
  const todayNoon = () => { const d = new Date(dayBounds(0)[0]); d.setHours(12, 0, 0, 0); return d; };   // today by the configured day start
  // offsets (days ago, 0 = today, negative = future) of the days on the given page, oldest first
  function periodOffsets(view, page) {
    const d0 = todayNoon();
    let first, count;
    if (view === 'week') {
      first = new Date(d0); first.setDate(first.getDate() - ((d0.getDay() + 6) % 7) - page * 7); count = 7;
    } else {
      first = new Date(d0.getFullYear(), d0.getMonth() - page, 1, 12);
      count = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    }
    return Array.from({ length: count }, (_, i) => { const d = new Date(first); d.setDate(d.getDate() + i); return Math.round((d0 - d) / DAY_MS); });
  }
  // remove everything logged on one day (the parts of a segment that cross the day start/end are cut, not dropped)
  function deleteDay(o) {
    const [ds, de] = dayBounds(o);
    const out = [];
    for (const x of L.segs) {
      if (x.e <= ds || x.s >= de) { out.push(x); continue; }
      if (x.s < ds) out.push({ ...x, e: ds });
      if (x.e > de) out.push({ ...x, s: de });
    }
    L.segs = out;
    if (o === 0 && L.open) L.open.s = Date.now();   // what is running now starts counting again from this moment
    saveLog(); refreshToday(); renderSummary();
  }
  function renderSummary() {
    const st = stats(0);
    const tot = Math.max(1, st.a + st.p);
    const pct = (v) => Math.min(100, Math.max(0, v) * 100).toFixed(1);
    const bar = (cls, f) => `<em class="tb"><i class="${cls}" style="width:${pct(f)}%"></i></em>`;
    let h = `<div class="tiles">
      <div class="tile a"><b>${fmtDur(st.a)}</b><span>${t('tile_a')}</span>${bar('a', st.a / tot)}</div>
      <div class="tile p"><b>${fmtDur(st.p)}</b><span>${t('tile_p')}</span>${bar('p', st.p / tot)}</div>
      <div class="tile"><b>${fmtDur(st.maxA)}</b><span>${t('tile_max')}</span>${bar('a', st.a ? st.maxA / st.a : 0)}</div>
      <div class="tile"><b>${st.nP}</b><span>${t('tile_n')}</span>${bar('p', Math.min(st.nP / 10, 1))}</div>
    </div>`;
    if (st.segs.length) {
      const t0 = st.segs[0].s, t1 = Math.max(st.segs[st.segs.length - 1].e, t0 + 60000), span = t1 - t0;
      h += `<div class="sub">${t('day')}</div><div class="tl">` +
        st.segs.map((x) => `<i class="${x.t}" style="left:${((x.s - t0) / span) * 100}%;width:${Math.max(((x.e - x.s) / span) * 100, 0.4)}%"></i>`).join('') +
        `</div><div class="tlab"><span>${hhmm(t0)}</span><span>${hhmm(t1)}</span></div>`;
    } else {
      h += `<p class="empty">${t('empty')}</p>`;
    }
    const compact = sumView === 'month';
    const offs = periodOffsets(sumView, sumPage);
    const days = offs.map((o) => ({ o, ...stats(o) }));
    const d0 = todayNoon();
    const dateOf = (o) => { const x = new Date(d0); x.setDate(x.getDate() - o); return x; };
    const dmOf = (x) => `${String(x.getDate()).padStart(2, '0')}/${String(x.getMonth() + 1).padStart(2, '0')}`;
    const label = compact
      ? dateOf(offs[0]).toLocaleDateString(I18N.locale(), { month: 'long', year: 'numeric' })
      : `${dmOf(dateOf(offs[0]))} – ${dmOf(dateOf(offs[offs.length - 1]))}`;
    const canPrev = periodOffsets(sumView, sumPage + 1).some((o) => o <= S.keep);
    const sel = `<span class="dsel" role="group">${['week', 'month'].map((v) => `<button type="button" data-v="${v}" class="${v === sumView ? 'on' : ''}" aria-pressed="${v === sumView}">${t(v === 'week' ? 'wk_btn' : 'mo_btn')}</button>`).join('')}</span>`;
    const nav = `<span class="pnav"><button type="button" class="arrow" data-go="1" aria-label="${t('prev')}" title="${t('prev')}"${canPrev ? '' : ' disabled'}><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></button><span class="plab">${label}</span><button type="button" class="arrow" data-go="-1" aria-label="${t('next')}" title="${t('next')}"${sumPage ? '' : ' disabled'}><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg></button>${sumPage ? `<button type="button" data-go="0" class="now" title="${t('today')}">${t('today')}</button>` : ''}</span>`;
    h += `<div class="sub big">${sel}${nav}<span class="lg" tabindex="0" role="button" aria-label="${t('legend')}"><span class="q">?</span><div class="legend">
        <span class="k a"><b>${t('wt')}</b> ${t('wt_full')}</span><span class="k p"><b>${t('bt')}</b> ${t('bt_full')}</span>
        <span><b>${t('nb')}</b> ${t('nb_full')}</span><span class="k a"><b>${t('mb')}</b> ${t('mb_full')}</span></div></span></div>`;
    h += '<div class="dtable">';
    for (const d of days) {
      const date = dateOf(d.o);
      const wd = date.toLocaleDateString(I18N.locale(), { weekday: 'short' }).replace('.', '');
      const dm = dmOf(date);
      const sc = dayScale(d.o, d);
      sumViews[d.o] = { t0: sc.t0, span: sc.span, segs: d.segs };
      const tl =d.segs.map((x) => `<i class="${x.t}" style="left:${((x.s - sc.t0) / sc.span) * 100}%;width:${Math.max(((x.e - x.s) / sc.span) * 100, 0.3)}%"></i>`).join('');
      const durs = (type) => d.segs.filter((x) => x.t === type).map((x) => x.e - x.s).sort((u, v) => u - v);
      const br = durs('p'), med = Math.max(0, ...durs('a'));   // med = longest work stretch of the day
      h += `<div class="day${d.o === days[0].o ? ' first' : ''}${d.o < 0 ? ' future' : ''}${compact ? ' compact' : ''}${compact && date.getDay() === 0 ? ' sunrow' : ''}"><span${date.getDay() === 0 ? ' class="sun"' : ''}>${d.o === 0 ? t('today') : `${wd} ${dm}`}</span>
        <div class="tl" data-o="${d.o}">${tl}</div>
        <button type="button" class="del" data-del="${d.o}" data-label="${d.o === 0 ? t('today') : `${wd} ${dm}`}" aria-label="${t('del_day')}" title="${t('del_day')}"${d.segs.length ? '' : ' hidden'}><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg></button>
        ${compact ? '' : `<div class="dst">${[
          ['a', t('wt'), fmtDur(d.a), t('wt_full'), d.a / 43200e3],
          ['p', t('bt'), fmtDur(d.p), t('bt_full'), d.p / 43200e3],
          ['p', t('nb'), br.length, t('nb_full'), br.length / 8],
          ['a', t('mb'), med ? fmtDur(med) : '–', t('mb_full'), med / 14400e3],
        ].map(([c, ab, v, full, f], i) => `<b class="${c}" title="${full}">${ab} ${v}` + (i === 2
          ? `<em class="seg">${Array.from({ length: 10 }, (_, k) => `<i${k < br.length ? ' class="on"' : ''}></i>`).join('')}</em></b>`
          : `<em><i style="width:${Math.min(1, f) * 100}%"></i></em></b>`)).join('')}</div>`}</div>`;
    }
    h += '</div>';
    h += `<p class="hint">${t('sum_hint', t('hours_n', S.absence))}</p>`;
    $('#sumBody').innerHTML = h;
  }
  $('#sumBody').addEventListener('click', (e) => {
    const del = e.target.closest && e.target.closest('button.del');
    if (del) { if (confirm(t('del_day_q', del.dataset.label))) deleteDay(Number(del.dataset.del)); return; }
    const b = e.target.closest && e.target.closest('.sub.big button');
    if (!b || b.disabled) return;
    if (b.dataset.v) { if (b.dataset.v !== sumView) { sumView = b.dataset.v; sumPage = 0; } }
    else if (b.dataset.go !== undefined) sumPage = b.dataset.go === '0' ? 0 : Math.max(0, sumPage + Number(b.dataset.go));
    renderSummary();
  });
  setInterval(() => { if (pSum.classList.contains('open')) renderSummary(); }, 5000);

  /* ---------- CSV export ---------- */
  const p2 = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  const hms = (ms) => { const d = new Date(ms); return `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`; };
  // one row per activity / break over the whole kept history; "day" follows the configured day start.
  // English uses "," and "."; the other languages use ";" and a decimal comma (what their Excel expects)
  function buildCsv() {
    const en = S.lang === 'en', sep = en ? ',' : ';';
    const q = (v) => { v = String(v); return v.includes(sep) || /["\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    const rows = [[t('csv_day'), t('csv_start'), t('csv_end'), t('csv_type'), t('csv_min')]];
    for (let off = S.keep; off >= 0; off--) {
      const day = ymd(new Date(dayBounds(off)[0]));
      for (const x of daySegs(off)) {
        const m = ((x.e - x.s) / 60000).toFixed(1);
        rows.push([day, hms(x.s), hms(x.e), t(x.t === 'a' ? 'act' : 'brk'), en ? m : m.replace('.', ',')]);
      }
    }
    return '﻿' + rows.map((r) => r.map(q).join(sep)).join('\r\n') + '\r\n';
  }
  $('#sExport').addEventListener('click', async () => {
    const name = `sit-less-timer-${ymd(new Date())}.csv`, csv = buildCsv();
    try {
      if (window.native && native.saveFile) {
        await native.saveFile(name, csv);   // desktop app: "Save as" dialog
      } else {
        const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
        const a = document.createElement('a'); a.href = url; a.download = name;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch { alert(t('export_err')); }
  });

  /* ---------- backup / restore (JSON: statistics + settings; the custom sound is not included) ---------- */
  const BACKUP_APP = 'sit-less-timer';
  async function saveText(name, text, mime) {
    if (window.native && native.saveFile) return native.saveFile(name, text);
    const url = URL.createObjectURL(new Blob([text], { type: mime }));
    const a = document.createElement('a'); a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  }
  function pickText() {
    if (window.native && native.openFile) return native.openFile();
    return new Promise((resolve) => {
      const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json,application/json';
      inp.addEventListener('change', () => { const f = inp.files[0]; f ? f.text().then(resolve) : resolve(null); });
      inp.click();
    });
  }
  $('#sBackup').addEventListener('click', async () => {
    saveLog();
    const data = { app: BACKUP_APP, version: 1, exported: new Date().toISOString(), settings: S, segs: L.segs };
    try { await saveText(`sit-less-timer-backup-${ymd(new Date())}.json`, JSON.stringify(data), 'application/json'); }
    catch { alert(t('export_err')); }
  });
  $('#sRestore').addEventListener('click', async () => {
    let data;
    try {
      const text = await pickText();
      if (text == null) return;
      data = JSON.parse(text);
      if (!data || data.app !== BACKUP_APP || !Array.isArray(data.segs) || typeof data.settings !== 'object') throw new Error('format');
    } catch { alert(t('restore_err')); return; }
    if (!confirm(t('restore_q'))) return;
    // statistics: merge, skipping duplicates and malformed rows; settings: only known keys
    const key = (x) => `${x.t}|${x.s}|${x.e}`;
    const have = new Set(L.segs.map(key));
    for (const x of data.segs) {
      if (x && (x.t === 'a' || x.t === 'p') && Number.isFinite(x.s) && Number.isFinite(x.e) && x.e > x.s && !have.has(key(x))) {
        L.segs.push({ t: x.t, s: x.s, e: x.e }); have.add(key(x));
      }
    }
    L.segs.sort((a, b) => a.s - b.s);
    const allowed = new Set([...Object.keys(S), 'lang', 'colors', 'promptColors']);
    for (const k of Object.keys(data.settings)) if (allowed.has(k)) S[k] = data.settings[k];
    if (!I18N.LANGS[S.lang]) S.lang = I18N.detect();
    saveS(); saveLog();
    alert(t('restore_ok'));
    location.reload();
  });

  window.addEventListener('beforeunload', saveLog);

  document.querySelectorAll('.ext').forEach((a) => a.addEventListener('click', (e) => {
    e.preventDefault();
    native.openExternal(a.dataset.url || 'https://nextquo.com/?utm_source=timer-app&utm_medium=app');
  }));

  /* ---------- startup ---------- */
  I18N.apply();
  applyTheme();
  buildChips();
  refreshToday();
  tick();
})();
