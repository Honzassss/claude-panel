'use strict';
/* Renderer for the Claude Panel. Dual-mode: Electron IPC (window.claudeAPI) or a
 * browser mock with sample data + localStorage. Transcript-derived text goes in via
 * textContent / createElement — never innerHTML — to stay XSS-safe. */
(() => {
  const hasNative = !!window.claudeAPI;
  const api = hasNative ? window.claudeAPI : makeMockApi();
  if (!hasNative) document.body.classList.add('web');

  const $ = (s) => document.querySelector(s);
  const refs = {
    panel: $('#panel'), titlebar: $('#titlebar'), statusbar: $('#statusbar'),
    pill: $('#active-pill'), miniSummary: $('#mini-summary'),
    body: $('#body'), mainView: $('#main-view'), settingsView: $('#settings-view'), statsView: $('#stats-view'),
    chats: $('#chats'), chatsEmpty: $('#chats-empty'),
    clock: $('#clock'), poll: $('#poll-status'),
    todoForm: $('#todo-form'), todoInput: $('#todo-input'), todoList: $('#todo-list'),
    todoMeta: $('#todo-meta'),
    btnStats: $('#btn-stats'), btnSettings: $('#btn-settings'), btnMini: $('#btn-mini'),
    setBack: $('#set-back'), statsBack: $('#stats-back'),
    segCorner: $('#seg-corner'), segMode: $('#seg-mode'), segSticky: $('#seg-sticky'),
    segWidth: $('#seg-width'), segPoll: $('#seg-poll'), segNotify: $('#seg-notify'),
    grpSticky: $('#grp-sticky'), grpDelay: $('#grp-delay'), grpSound: $('#grp-sound'),
    rngDelay: $('#rng-delay'), delayVal: $('#delay-val'), hintSticky: $('#hint-sticky'),
    selSound: $('#sel-sound'), soundTest: $('#sound-test'), swLogin: $('#sw-login'),
    swFinish: $('#sw-finish'), grpFinish: $('#grp-finish'),
    statTiles: $('#stat-tiles'), statsBars: $('#stats-bars'), statsProjects: $('#stats-projects'),
    statsFoot: $('#stats-foot'), statsBody: $('#stats-body'), statsLoading: $('#stats-loading'),
    todayCard: $('#today-card'), todoHistory: $('#todo-history'),
    onboard: $('#onboard'), obText: $('#ob-text'), obDismiss: $('#ob-dismiss'),
  };

  let appState = { todos: [], goals: {} };
  let prefs = { corner: 'bottomRight', hotCorner: false, sticky: true, hideDelay: 800, pollMs: 3000, width: 360, notify: true, notifySound: 'Glass', loginItem: false };
  let view = 'main';
  let mini = false;
  let lastNow = Date.now();
  let lastCounts = { working: 0, waiting: 0, idle: 0 };
  const chatNodes = new Map();

  const MINUS_SVG = '<svg viewBox="0 0 16 16" width="14" height="14"><path fill="currentColor" d="M3 7.25h10v1.5H3z"/></svg>';
  const EXPAND_SVG = '<svg viewBox="0 0 16 16" width="14" height="14"><path fill="currentColor" d="M4 6.5 8 10.5 12 6.5l-1-1L8 8.5 5 5.5z"/></svg>';
  const LAUNCH_HINT = 'Panel is here 👋 Toggle it from the menu-bar <b>✳</b> or with <kbd>⌘⇧\\</kbd>. In hidden mode it reveals when you hit the corner.';

  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    if (props) for (const [k, v] of Object.entries(props)) {
      if (v == null) continue;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k === 'html') n.innerHTML = v;            // ONLY static trusted SVG
      else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v);
    }
    for (const kid of kids.flat()) { if (kid == null || kid === false) continue; n.append(kid.nodeType ? kid : document.createTextNode(String(kid))); }
    return n;
  }
  function relTime(ms, now) {
    if (!ms) return '—';
    const s = Math.max(0, Math.round((now - ms) / 1000));
    if (s < 5) return 'now'; if (s < 60) return s + 's';
    const m = Math.round(s / 60); if (m < 60) return m + 'm';
    const h = Math.round(m / 60); if (h < 24) return h + 'h';
    return Math.round(h / 24) + 'd';
  }
  function fmt(n) {
    if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return Math.round(n / 1e3) + 'k';
    return String(n || 0);
  }
  const today = () => new Date().toLocaleDateString('en-CA');
  const isToday = (ms) => !!ms && new Date(ms).toLocaleDateString('en-CA') === today();
  const dayWord = (n) => (n === 1 ? 'day' : 'days');

  const SPINNER = '<span class="spinner"></span>';
  const ICON = { waiting: '<span class="ico">▸</span>', idle: '<span class="ico">○</span>', done: '<span class="ico">✓</span>' };

  // ---------- chats ----------
  function buildChat(s) {
    const project = el('span', { class: 'project', text: s.project });
    const branch = s.branch ? el('span', { class: 'branch', text: s.branch }) : null;
    const age = el('span', { class: 'age' });
    const jump = el('span', { class: 'jump', text: '⤴', title: 'Switch to Claude' });
    const dot = el('i', { class: 'dot' });
    const row1 = el('div', { class: 'row1' }, dot, project, branch, age, jump);
    const title = el('div', { class: 'title' });
    const doing = el('div', { class: 'doing' });
    const progress = el('div', { class: 'progress' }); progress.hidden = true;

    const goal = el('input', { class: 'goal', type: 'text', maxlength: '160', placeholder: 'Goal for this chat…', spellcheck: 'false' });
    const gkey = s.cwd || s.sessionId; // goals are per-project (cwd) so they survive session restarts
    goal.value = appState.goals[gkey] || '';
    if (goal.value) goal.classList.add('has-val');
    const persistGoal = () => {
      const v = goal.value.trim();
      if (v) appState.goals[gkey] = v; else delete appState.goals[gkey];
      goal.classList.toggle('has-val', !!v); persist();
    };
    goal.addEventListener('change', persistGoal);
    goal.addEventListener('blur', persistGoal);
    goal.addEventListener('keydown', (e) => { if (e.key === 'Enter') goal.blur(); });
    const goalWrap = el('div', { class: 'goal-wrap' }, el('span', { class: 'goal-ico', text: '◎' }), goal);

    const root = el('div', { class: 'chat' }, row1, title, doing, progress, goalWrap);
    root.addEventListener('click', (e) => { if (e.target.closest('.goal-wrap')) return; if (api.focusSession) api.focusSession(s.sessionId); });
    const node = { root, refs: { dot, project, branch, age, title, doing, progress, goal } };
    updateChat(node, s, true);
    return node;
  }
  function updateChat(node, s, isNew) {
    const r = node.refs;
    node.root.className = 'chat ' + s.state + (s.justFinished ? ' fresh-done' : '');
    if (s.fresh && !isNew) { node.root.classList.add('flash'); setTimeout(() => node.root.classList.remove('flash'), 1100); }
    r.project.textContent = s.project;
    if (s.branch && r.branch) r.branch.textContent = s.branch;
    r.age.textContent = relTime(s.lastActivity, lastNow);
    r.title.textContent = s.title || '';
    r.title.title = s.lastPrompt || s.title || '';
    r.doing.textContent = '';
    if (s.state === 'working') { r.doing.insertAdjacentHTML('beforeend', SPINNER); r.doing.append(' ' + (s.doing || 'Working…')); }
    else if (s.state === 'waiting') { r.doing.insertAdjacentHTML('beforeend', ICON.waiting); r.doing.append(' ' + (s.doing || 'Needs you')); }
    else if (s.justFinished) { r.doing.insertAdjacentHTML('beforeend', ICON.done); r.doing.append(' Done'); }
    else { r.doing.insertAdjacentHTML('beforeend', ICON.idle); r.doing.append(' Idle'); }
    if (s.todos && s.todos.total) {
      const pct = Math.round((s.todos.done / s.todos.total) * 100);
      r.progress.hidden = false; r.progress.textContent = '';
      r.progress.append(
        el('div', { class: 'bar' }, el('span', { style: `width:${pct}%` })),
        el('div', { class: 'lbl' },
          el('span', { class: 'active', text: s.todos.active || (s.todos.done === s.todos.total ? 'Done' : 'In progress') }),
          el('span', { text: `${s.todos.done}/${s.todos.total}` })),
      );
    } else { r.progress.hidden = true; }
  }
  function renderChats(snap) {
    lastNow = snap.now || Date.now();
    const seen = new Set(); const order = [];
    for (const s of snap.sessions) {
      seen.add(s.sessionId);
      let node = chatNodes.get(s.sessionId);
      if (!node) { node = buildChat(s); chatNodes.set(s.sessionId, node); }
      else if (document.activeElement !== node.refs.goal) updateChat(node, s);
      else node.refs.age.textContent = relTime(s.lastActivity, lastNow);
      order.push(node.root);
    }
    for (const [id, node] of chatNodes) if (!seen.has(id)) { node.root.remove(); chatNodes.delete(id); }
    order.forEach((rootEl) => refs.chats.append(rootEl));
    refs.chatsEmpty.hidden = snap.sessions.length > 0;
    refs.pill.textContent = String(snap.sessions.length);
    refs.pill.classList.toggle('has-work', (snap.counts.working || 0) > 0);
  }

  // ---------- mini summary ----------
  function renderMini() {
    refs.miniSummary.textContent = '';
    const mk = (cls, n, label) => el('span', { class: 'md' + (n ? '' : ' zero'), title: label }, el('i', { class: 'dot ' + cls }), String(n));
    refs.miniSummary.append(mk('working', lastCounts.working || 0, 'working'), mk('waiting', lastCounts.waiting || 0, 'needs you'), mk('idle', lastCounts.idle || 0, 'idle'));
  }

  // ---------- todos ----------
  let _id = 0;
  function newId() { return 't' + Date.now().toString(36) + (_id++); }
  function renderTodos() {
    refs.todoList.textContent = '';
    // plan shows open todos + things finished today; older done live only in History (stats view)
    const visible = appState.todos.filter((t) => !t.done || isToday(t.doneAt)).sort((a, b) => (a.done === b.done ? 0 : a.done ? 1 : -1));
    for (const t of visible) {
      const check = el('button', { class: 'check', title: 'Done', onclick: () => toggleTodo(t.id) });
      const txt = el('span', { class: 'txt', text: t.text });
      const del = el('button', { class: 'del', text: '×', title: 'Delete', onclick: () => delTodo(t.id) });
      refs.todoList.append(el('li', { class: 'todo' + (t.done ? ' done' : '') }, check, txt, del));
    }
    const open = appState.todos.filter((t) => !t.done).length;
    refs.todoMeta.textContent = appState.todos.length ? `${open} active` : '';
    requestResize();
  }
  function addTodo(text) { const v = text.trim(); if (!v) return; appState.todos.unshift({ id: newId(), text: v, done: false, createdAt: Date.now(), doneAt: null }); persist(); renderTodos(); }
  function toggleTodo(id) { const t = appState.todos.find((x) => x.id === id); if (t) { t.done = !t.done; t.doneAt = t.done ? Date.now() : null; persist(); renderTodos(); if (view === 'stats') renderHistory(); } }
  function delTodo(id) { appState.todos = appState.todos.filter((x) => x.id !== id); persist(); renderTodos(); if (view === 'stats') renderHistory(); }

  let saveTimer = null;
  function persist() { clearTimeout(saveTimer); saveTimer = setTimeout(() => { try { api.saveState(appState); } catch {} }, 250); }

  // ---------- window sizing ----------
  let resizeTimer = null;
  function requestResize() {
    if (!api.setHeight) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      const tb = refs.titlebar.offsetHeight;
      if (mini) { api.setHeight(Math.ceil(tb + 2)); return; }
      api.setHeight(Math.ceil(tb + refs.body.scrollHeight + refs.statusbar.offsetHeight + 2));
    }, 60);
  }

  // ---------- view switching ----------
  function setView(v) {
    view = v;
    if (v !== 'main' && mini) setMini(false);
    refs.mainView.hidden = v !== 'main';
    refs.settingsView.hidden = v !== 'settings';
    refs.statsView.hidden = v !== 'stats';
    refs.btnSettings.classList.toggle('active', v === 'settings');
    refs.btnStats.classList.toggle('active', v === 'stats');
    if (v === 'stats') loadStats();
    requestResize();
  }
  function setMini(on) {
    mini = on;
    if (on && view !== 'main') setView('main');
    refs.panel.classList.toggle('mini', on);
    refs.miniSummary.hidden = !on;
    refs.btnMini.innerHTML = on ? EXPAND_SVG : MINUS_SVG;
    refs.btnMini.title = on ? 'Rozbalit' : 'Minimalizovat';
    if (on) renderMini();
    requestResize();
  }

  // ---------- onboarding / launch hint ----------
  let hintTimer = null;
  function showHint(html) {
    if (mini) setMini(false);
    refs.obText.innerHTML = html; // trusted static strings only (no user data)
    refs.onboard.hidden = false;
    refs.onboard.classList.remove('fade');
    clearTimeout(hintTimer);
    hintTimer = setTimeout(dismissHint, 8000);
    requestResize();
  }
  function dismissHint() {
    clearTimeout(hintTimer);
    refs.onboard.classList.add('fade');
    setTimeout(() => { refs.onboard.hidden = true; refs.onboard.classList.remove('fade'); requestResize(); }, 500);
  }

  // ---------- settings ----------
  function setSeg(container, value) { for (const b of container.querySelectorAll('button')) b.classList.toggle('active', b.dataset.v === String(value)); }
  function applyPrefsToUI(p) {
    prefs = p;
    setSeg(refs.segCorner, p.corner);
    setSeg(refs.segMode, p.hotCorner ? 'hotcorner' : 'always');
    setSeg(refs.segSticky, p.sticky ? 'sticky' : 'auto');
    setSeg(refs.segWidth, p.width);
    setSeg(refs.segPoll, p.pollMs);
    setSeg(refs.segNotify, p.notify ? 'on' : 'off');
    refs.selSound.value = p.notifySound || 'Glass';
    refs.rngDelay.value = p.hideDelay;
    refs.delayVal.textContent = (p.hideDelay / 1000).toFixed(1) + ' s';
    refs.swLogin.setAttribute('aria-checked', p.loginItem ? 'true' : 'false');
    refs.swFinish.setAttribute('aria-checked', p.notifyFinish ? 'true' : 'false');
    refs.grpSticky.hidden = !p.hotCorner;
    refs.grpDelay.hidden = !(p.hotCorner && !p.sticky);
    refs.grpSound.hidden = !p.notify;
    refs.grpFinish.hidden = !p.notify;
    refs.hintSticky.textContent = p.sticky
      ? 'Reveals on corner hover and stays (a reminder). Hit the corner again or click – to hide.'
      : 'Auto-hides once you leave the corner.';
    requestResize();
  }
  async function setPref(key, val) { try { const p = await api.setPref(key, val); if (p) applyPrefsToUI(p); } catch {} }
  function wireSettings() {
    refs.segCorner.addEventListener('click', (e) => { const b = e.target.closest('button[data-v]'); if (b) setPref('corner', b.dataset.v); });
    refs.segMode.addEventListener('click', (e) => { const b = e.target.closest('button[data-v]'); if (b) setPref('hotCorner', b.dataset.v === 'hotcorner'); });
    refs.segSticky.addEventListener('click', (e) => { const b = e.target.closest('button[data-v]'); if (b) setPref('sticky', b.dataset.v === 'sticky'); });
    refs.segWidth.addEventListener('click', (e) => { const b = e.target.closest('button[data-v]'); if (b) setPref('width', Number(b.dataset.v)); });
    refs.segPoll.addEventListener('click', (e) => { const b = e.target.closest('button[data-v]'); if (b) setPref('pollMs', Number(b.dataset.v)); });
    refs.segNotify.addEventListener('click', (e) => { const b = e.target.closest('button[data-v]'); if (b) setPref('notify', b.dataset.v === 'on'); });
    refs.selSound.addEventListener('change', () => setPref('notifySound', refs.selSound.value));
    refs.soundTest.addEventListener('click', () => setPref('notifySound', refs.selSound.value)); // re-set => main plays a preview
    refs.rngDelay.addEventListener('input', () => { refs.delayVal.textContent = (Number(refs.rngDelay.value) / 1000).toFixed(1) + ' s'; });
    refs.rngDelay.addEventListener('change', () => setPref('hideDelay', Number(refs.rngDelay.value)));
    refs.swLogin.addEventListener('click', () => setPref('loginItem', refs.swLogin.getAttribute('aria-checked') !== 'true'));
    refs.swFinish.addEventListener('click', () => setPref('notifyFinish', refs.swFinish.getAttribute('aria-checked') !== 'true'));
  }

  // ---------- stats ----------
  async function loadStats() {
    refs.statsLoading.hidden = false; refs.statsBody.hidden = true;
    let st = null; try { st = await api.getUsage(14); } catch {}
    if (!st || !st.ok) { refs.statsLoading.textContent = 'Could not load stats.'; return; }
    renderStats(st);
    renderToday(st);
    renderHistory();
    refs.statsLoading.hidden = true; refs.statsBody.hidden = false;
    requestResize();
  }
  function renderStats(st) {
    const t = st.totals;
    refs.statTiles.textContent = '';
    const tile = (v, k) => el('div', { class: 'tile' }, el('div', { class: 'v', text: v }), el('div', { class: 'k', text: k }));
    refs.statTiles.append(
      tile(fmt(t.out), 'output tokens'),
      tile(fmt(t.in + t.cache), 'input + cache'),
      tile(String(t.turns), 'turns'),
      tile(`${t.activeDays}/${st.days.length}`, 'active days'),
    );
    refs.statsBars.textContent = '';
    const max = Math.max(1, ...st.days.map((d) => d.out));
    const todayKey = st.days.length ? st.days[st.days.length - 1].date : '';
    for (const d of st.days) {
      const h = Math.round((d.out / max) * 100);
      refs.statsBars.append(el('div', { class: 'bar-col' + (d.date === todayKey ? ' today' : '') },
        el('div', { class: 'bar-fill', style: `height:${h}%`, title: `${d.date}: ${d.out.toLocaleString('en-US')} out · ${d.turns} turns` }),
        el('div', { class: 'bar-day', text: String(Number(d.date.slice(8))) }),
      ));
    }
    refs.statsProjects.textContent = '';
    const pmax = Math.max(1, ...st.projects.map((p) => p.out));
    for (const p of st.projects) {
      refs.statsProjects.append(el('div', { class: 'proj-row' },
        el('span', { class: 'pn', text: p.name }),
        el('div', { class: 'pbar' }, el('span', { style: `width:${Math.round((p.out / pmax) * 100)}%` })),
        el('span', { class: 'pv', text: fmt(p.out) }),
      ));
    }
    const models = Object.entries(st.models || {}).sort((a, b) => b[1] - a[1]).map(([m]) => m.replace('claude-', '')).slice(0, 3).join(', ');
    refs.statsFoot.textContent = `this week ${fmt(st.totals.week || 0)} · ${st.scanned} transcripts · ${models || '—'} · $0`;
  }
  function renderToday(st) {
    const d = (st.days && st.days[st.days.length - 1]) || { out: 0, turns: 0 };
    const doneToday = appState.todos.filter((t) => t.done && isToday(t.doneAt)).length;
    const open = appState.todos.filter((t) => !t.done).length;
    refs.todayCard.textContent = '';
    refs.todayCard.append(
      el('div', { class: 'today-head', text: 'Today' }),
      el('div', { class: 'today-stats' },
        el('span', {}, el('b', { text: fmt(d.out) }), 'tokens'),
        el('span', {}, el('b', { text: String(d.turns) }), 'turns'),
        el('span', {}, el('b', { text: String(doneToday) }), '✓ tasks'),
      ),
      el('div', { class: 'today-streak', text: (st.totals && st.totals.streak > 0) ? `🔥 ${st.totals.streak} ${dayWord(st.totals.streak)} active streak` : 'Start today’s streak 💪' }),
      el('div', { class: 'today-sub', text: `${lastCounts.working || 0} working · ${lastCounts.waiting || 0} need you · ${open} open tasks` }),
    );
  }
  function dayLabel(key) {
    const y = new Date(Date.now() - 86400000).toLocaleDateString('en-CA');
    if (key === today()) return 'Today';
    if (key === y) return 'Yesterday';
    const p = key.split('-');
    return `${Number(p[1])}/${Number(p[2])}`;
  }
  function renderHistory() {
    refs.todoHistory.textContent = '';
    const byDay = {};
    for (const t of appState.todos.filter((x) => x.done && x.doneAt)) {
      const k = new Date(t.doneAt).toLocaleDateString('en-CA');
      (byDay[k] = byDay[k] || []).push(t);
    }
    const days = Object.keys(byDay).sort().reverse().slice(0, 7);
    if (!days.length) refs.todoHistory.append(el('div', { class: 'th-empty', text: 'Nothing completed yet. Check off a task in "My plan".' }));
    for (const k of days) {
      const grp = el('div', { class: 'th-day' }, el('div', { class: 'th-date', text: `${dayLabel(k)} · ${byDay[k].length} ✓` }));
      for (const t of byDay[k]) grp.append(el('div', { class: 'th-item' }, el('span', { class: 'c', text: '✓' }), el('span', { text: t.text })));
      refs.todoHistory.append(grp);
    }
    const open = appState.todos.filter((t) => !t.done);
    if (open.length) {
      const grp = el('div', { class: 'th-day' }, el('div', { class: 'th-date', text: `Open · ${open.length}` }));
      for (const t of open) grp.append(el('div', { class: 'th-item open' }, el('span', { class: 'c', text: '○' }), el('span', { text: t.text })));
      refs.todoHistory.append(grp);
    }
  }

  // ---------- clock ----------
  function updateClock() { refs.clock.textContent = new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }); }
  let liveTimer = null;
  function markLive() { refs.poll.textContent = 'live'; refs.poll.classList.add('live'); clearTimeout(liveTimer); liveTimer = setTimeout(() => refs.poll.classList.remove('live'), 1200); }

  // ---------- events ----------
  refs.todoForm.addEventListener('submit', (e) => { e.preventDefault(); addTodo(refs.todoInput.value); refs.todoInput.value = ''; });
  refs.btnSettings.addEventListener('click', () => setView(view === 'settings' ? 'main' : 'settings'));
  refs.btnStats.addEventListener('click', () => setView(view === 'stats' ? 'main' : 'stats'));
  refs.setBack.addEventListener('click', () => setView('main'));
  refs.statsBack.addEventListener('click', () => setView('main'));
  refs.btnMini.addEventListener('click', () => setMini(!mini));
  refs.miniSummary.addEventListener('click', () => setMini(false));
  refs.obDismiss.addEventListener('click', dismissHint);

  function onSnap(snap) {
    if (!snap || !snap.ok) { console.log('snapshot not ok', snap && snap.error); return; }
    lastCounts = snap.counts || lastCounts;
    console.log(`snapshot: ${snap.sessions.length} sessions (working ${snap.counts.working}, waiting ${snap.counts.waiting}) — mode ${hasNative ? 'native' : 'web'}`);
    renderChats(snap);
    if (mini) renderMini();
    requestResize();
    markLive();
  }

  // Subscribe to main-process pushes synchronously (before main's ready-to-show fires),
  // otherwise a one-shot message like 'launch-peek' can arrive before the listener exists.
  if (api.onSnapshot) api.onSnapshot(onSnap);
  if (api.onPrefs) api.onPrefs((p) => applyPrefsToUI(p));
  if (api.onOpenSettings) api.onOpenSettings(() => setView('settings'));
  if (api.onLaunchPeek) api.onLaunchPeek(() => showHint(LAUNCH_HINT));

  // ---------- init ----------
  async function init() {
    try { const s = await api.getState(); if (s && typeof s === 'object') appState = { todos: s.todos || [], goals: s.goals || {} }; } catch {}
    for (const t of appState.todos) { // migrate old {ts} -> {createdAt, doneAt}
      if (t.createdAt == null) t.createdAt = t.ts || Date.now();
      if (t.done && t.doneAt == null) t.doneAt = t.createdAt;
      delete t.ts;
    }
    renderTodos();
    wireSettings();
    try { const p = await api.getPrefs(); if (p) applyPrefsToUI(p); } catch {}
    updateClock(); setInterval(updateClock, 15000);
    try { onSnap(await api.getSnapshot()); } catch (e) { refs.poll.textContent = 'data error'; }
  }
  init();

  // =====================================================================
  // Mock API for plain-browser visual development.
  // =====================================================================
  function makeMockApi() {
    const now = Date.now();
    const sample = {
      ok: true, now, counts: { working: 2, waiting: 1, idle: 1 },
      sessions: [
        { sessionId: 's1', cwd: '/Users/me/dev/acme-api', project: 'acme-api', branch: 'main', state: 'working', fresh: true, title: 'Add Stripe webhook handling', doing: 'Running: amend + push', lastActivity: now - 3000, lastPrompt: 'Focus on idempotency and retries…', todos: { total: 7, done: 4, active: 'Wire low-balance alerts' } },
        { sessionId: 's2', cwd: '/Users/me/dev/web/.claude-worktrees/feat-import', project: 'web ⑂', branch: 'feat-import', state: 'working', fresh: false, title: 'Build catalog import pipeline', doing: 'Editing: pipeline.ts', lastActivity: now - 22000, lastPrompt: '', todos: null },
        { sessionId: 's3', cwd: '/Users/me', project: '~', branch: null, state: 'waiting', fresh: false, title: 'Draft the launch blog post', doing: null, lastActivity: now - 1200000, lastPrompt: 'Could we use MDX instead of a script?', todos: null },
        { sessionId: 's4', cwd: '/Users/me/dev/dashboard', project: 'dashboard', branch: 'main', state: 'idle', fresh: false, justFinished: true, title: 'Personalize the guest profile pass', doing: null, lastActivity: now - 90000, lastPrompt: '', todos: { total: 5, done: 5, active: null } },
      ],
    };
    const KEY = 'claude-panel-state', PKEY = 'claude-panel-prefs';
    const defPrefs = { corner: 'bottomRight', hotCorner: true, sticky: true, hideDelay: 800, pollMs: 3000, width: 360, notify: true, notifyFinish: true, notifySound: 'Glass', loginItem: false };
    let cb = null;
    setInterval(() => { if (cb) { sample.now = Date.now(); cb(sample); } }, 4000);
    const readPrefs = () => { try { return { ...defPrefs, ...JSON.parse(localStorage.getItem(PKEY) || '{}') }; } catch { return { ...defPrefs }; } };
    const day = (i) => new Date(Date.now() - i * 86400000).toLocaleDateString('en-CA');
    const usage = {
      ok: true, scanned: 23, models: { 'claude-opus-4-8': 2400000, 'claude-opus-4-7': 900000 },
      days: Array.from({ length: 14 }, (_, k) => { const i = 13 - k; const out = [40, 0, 12, 88, 60, 0, 30, 150, 210, 5, 0, 120, 168, 95][k] * 1000; return { date: day(i), out, in: out * 8, cache: out * 40, turns: Math.round(out / 1200) }; }),
      projects: [{ name: 'acme-api', out: 1200000, turns: 900 }, { name: 'web ⑂', out: 640000, turns: 420 }, { name: '~', out: 410000, turns: 300 }, { name: 'dashboard', out: 180000, turns: 120 }],
      totals: { out: 3300000, in: 26000000, cache: 130000000, turns: 2100, activeDays: 11, streak: 6, week: 840000 },
    };
    return {
      getSnapshot: async () => ({ ...sample, now: Date.now() }),
      onSnapshot: (fn) => { cb = fn; },
      getState: async () => { try { return JSON.parse(localStorage.getItem(KEY)) || { todos: [], goals: {} }; } catch { return { todos: [], goals: {} }; } },
      saveState: async (st) => { localStorage.setItem(KEY, JSON.stringify(st)); },
      getPrefs: async () => readPrefs(),
      setPref: async (k, v) => { const p = readPrefs(); p[k] = v; localStorage.setItem(PKEY, JSON.stringify(p)); return p; },
      onPrefs: () => {}, onOpenSettings: () => {},
      onLaunchPeek: (fn) => setTimeout(fn, 600), // preview: show the hint so it can be screenshotted
      focusSession: () => {}, getUsage: async () => usage,
      setHeight: null,
    };
  }
})();
