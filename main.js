'use strict';
const { app, BrowserWindow, Tray, Menu, ipcMain, globalShortcut, screen, nativeImage, Notification } = require('electron');
const path = require('path');
const { exec } = require('child_process');
const claudeData = require('./lib/claude-data');
const store = require('./lib/store');
const geom = require('./lib/geometry');
const reveal = require('./lib/reveal');

const MIN_HEIGHT = 40;       // low enough that the minimized pill is just the titlebar
const DEFAULT_HEIGHT = 540;
const MARGIN = 10;
const TOGGLE_SHORTCUT = 'CommandOrControl+Shift+\\';
const CURSOR_POLL_MS = 90;   // how often the hot-corner watcher samples the cursor
const PEEK_MS = 5000;        // hidden-mode launch: briefly reveal so the panel is never invisibly-running
const SETTLE_MS = 45000;     // a finished chat idle this long => "waiting for you" ping (fires once)
const HOT_EDGE = 16;         // px from an edge that counts as "on" it
const HOT_LIP = 100;         // px along the edge from the corner that still triggers

const DEFAULTS = { corner: 'bottomRight', hotCorner: false, sticky: true, hideDelay: 800, pollMs: 3000, width: 360, notify: true, notifyFinish: true, notifySound: 'Glass' };

let win = null;
let tray = null;
let pollTimer = null;
let cursorTimer = null;
let hideTimer = null;
let prevInCorner = false;
let lastHeight = DEFAULT_HEIGHT;
let _dbg = 0;

// live pref values
let corner = DEFAULTS.corner;
let hotCorner = DEFAULTS.hotCorner;
let sticky = DEFAULTS.sticky;
let hideDelay = DEFAULTS.hideDelay;
let pollMs = DEFAULTS.pollMs;
let width = DEFAULTS.width;
let notify = DEFAULTS.notify;
let notifyFinish = DEFAULTS.notifyFinish;
let notifySound = DEFAULTS.notifySound;
let prevStates = null;       // null on first run => don't fire notifications for pre-existing chats
let _settle = {};            // sessionId -> { since, notified } for the "finished" ping
let usageCache = null, usageCacheAt = 0;

function workArea() { return screen.getPrimaryDisplay().workArea; }
function displayBounds() { return screen.getPrimaryDisplay().bounds; }

function loadPrefs() {
  const p = (store.getState().prefs) || {};
  corner = geom.CORNERS.includes(p.corner) ? p.corner : DEFAULTS.corner;
  hotCorner = typeof p.hotCorner === 'boolean' ? p.hotCorner : DEFAULTS.hotCorner;
  sticky = typeof p.sticky === 'boolean' ? p.sticky : DEFAULTS.sticky;
  hideDelay = clampNum(p.hideDelay, 300, 5000, DEFAULTS.hideDelay);
  pollMs = clampNum(p.pollMs, 1000, 15000, DEFAULTS.pollMs);
  width = clampNum(p.width, 300, 520, DEFAULTS.width);
  notify = typeof p.notify === 'boolean' ? p.notify : DEFAULTS.notify;
  notifyFinish = typeof p.notifyFinish === 'boolean' ? p.notifyFinish : DEFAULTS.notifyFinish;
  notifySound = (p.notifySound === 'none' || /^[A-Za-z]+$/.test(p.notifySound || '')) ? p.notifySound : DEFAULTS.notifySound;
}
function clampNum(v, lo, hi, dflt) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
}

function prefsPayload() {
  let loginItem = false;
  try { loginItem = app.getLoginItemSettings().openAtLogin; } catch {}
  return { corner, hotCorner, sticky, hideDelay, pollMs, width, notify, notifyFinish, notifySound, loginItem };
}

/** Pin the window into the configured corner of the usable screen, clamped to fit. */
function place(height) {
  if (!win) return;
  try {
    const wa = workArea();
    const h = Math.max(MIN_HEIGHT, Math.min(Math.round(height || lastHeight), wa.height - MARGIN * 2));
    lastHeight = h;
    const { x, y } = geom.cornerPosition(corner, wa, width, h, MARGIN);
    win.setBounds({ x, y, width, height: h });
  } catch (e) { console.log('[claude-panel] place error', String(e)); }
}

function createWindow() {
  win = new BrowserWindow({
    width, height: DEFAULT_HEIGHT,
    frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: true,
    resizable: false, movable: true, minimizable: false, maximizable: false,
    fullscreenable: false, skipTaskbar: true, show: false,
    vibrancy: 'hud', visualEffectState: 'active', roundedCorners: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });

  win.setAlwaysOnTop(true, 'floating');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  win.webContents.on('did-finish-load', () => console.log('[claude-panel] renderer loaded'));
  win.webContents.on('did-fail-load', (_e, code, desc) => console.log('[claude-panel] LOAD FAIL', code, desc));
  win.webContents.on('render-process-gone', (_e, d) => console.log('[claude-panel] RENDERER GONE', JSON.stringify(d)));
  win.webContents.on('console-message', (_e, _lvl, message) => console.log('[renderer]', message));

  win.once('ready-to-show', () => {
    place(DEFAULT_HEIGHT);
    if (!hotCorner) {
      win.showInactive();
    } else {
      // Hidden mode: peek briefly on launch so the panel is never "invisibly running",
      // and tell the renderer to show how to reveal it.
      win.showInactive();
      win.webContents.send('launch-peek');
      setTimeout(() => { if (win && !win.isDestroyed() && !win.isFocused()) { hidePanel(); console.log('[claude-panel] launch peek end'); } }, PEEK_MS);
    }
    console.log('[claude-panel] bounds:', JSON.stringify(win.getBounds()), 'corner:', corner, 'hotCorner:', hotCorner, 'sticky:', sticky);
    pushSnapshot();
    broadcastPrefs();
  });

  win.on('close', (e) => { if (!app.isQuitting) { e.preventDefault(); win.hide(); } });
}

function pushSnapshot() {
  if (!win || win.isDestroyed()) return;
  let snap;
  try { snap = claudeData.getSnapshot(); }
  catch (e) { snap = { ok: false, error: String(e), now: Date.now(), sessions: [], counts: {} }; }
  const sessions = (snap && snap.sessions) || [];
  const now = (snap && snap.now) || Date.now();
  try {
    if (notify && prevStates) for (const s of claudeData.newlyWaiting(prevStates, sessions)) notifyWaiting(s);
    const r = claudeData.settleFinished(_settle, sessions, prevStates, now, SETTLE_MS);
    _settle = r.settle;
    if (notify && notifyFinish && prevStates) for (const s of r.finished) notifyFinished(s);
  } catch (e) { console.log('[claude-panel] notify error', String(e)); }
  prevStates = {};
  for (const s of sessions) prevStates[s.sessionId] = s.state;
  if (win.webContents && !win.webContents.isDestroyed()) win.webContents.send('snapshot', snap);
  updateTrayTitle(snap);
}

function updateTrayTitle(snap) {
  if (!tray) return;
  const w = (snap && snap.counts && snap.counts.working) || 0;
  const waiting = (snap && snap.counts && snap.counts.waiting) || 0;
  let title = ' ✳';
  if (w) title = ` ✳ ${w}`;
  else if (waiting) title = ` ✳ •`;
  try { tray.setTitle(title); tray.setToolTip(`Claude Panel — ${w} working, ${waiting} waiting`); } catch {}
}

function showPanel() { if (win && !win.isVisible()) { place(lastHeight); win.showInactive(); pushSnapshot(); } }
function hidePanel() { if (win && win.isVisible()) win.hide(); }
function clearHide() { if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; } }
function toggleWindow() { if (!win) return; if (win.isVisible()) win.hide(); else showPanel(); }

// ----- notifications + focusing Claude -----
function playSound(name) { if (!/^[A-Za-z]+$/.test(name)) return; exec(`afplay ${JSON.stringify('/System/Library/Sounds/' + name + '.aiff')}`, () => {}); }
function focusClaude() { exec('open -a Claude', () => {}); } // bring the Claude Desktop app to the front
function notifyWaiting(s) {
  if (notifySound && notifySound !== 'none') playSound(notifySound);
  try {
    const n = new Notification({ title: 'Claude needs you', body: `${s.project}: ${s.title || ''}`.slice(0, 120), silent: true });
    n.on('click', focusClaude);
    n.show();
  } catch {}
}
function notifyFinished(s) {
  if (notifySound && notifySound !== 'none') playSound(notifySound);
  try {
    const n = new Notification({ title: 'Claude finished — your turn', body: `${s.project}: ${s.title || ''}`.slice(0, 120), silent: true });
    n.on('click', focusClaude);
    n.show();
  } catch {}
}

// ----- hot-corner watcher -----
function hotTick() {
  if (!hotCorner || !win || win.isDestroyed()) return;
  try {
    const p = screen.getCursorScreenPoint();
    const b = win.getBounds();
    const overPanel = win.isVisible() && p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height;
    const inCorner = geom.inHotCorner(p, displayBounds(), corner, HOT_EDGE, HOT_LIP);
    const action = reveal.decide({ inCorner, prevInCorner, visible: win.isVisible(), overPanel, focused: win.isFocused(), sticky });
    prevInCorner = inCorner;
    if (process.env.PANEL_DEBUG && _dbg < 12) { _dbg++; console.log('[hot tick]', JSON.stringify(p), 'corner', corner, 'in', inCorner, 'sticky', sticky, 'vis', win.isVisible(), '->', action); }
    switch (action) {
      case 'show': clearHide(); showPanel(); break;
      case 'hideNow': clearHide(); hidePanel(); break;
      case 'cancelHide': clearHide(); break;
      case 'scheduleHide':
        if (!hideTimer) hideTimer = setTimeout(() => { hideTimer = null; if (win && !win.isFocused()) hidePanel(); }, hideDelay);
        break;
      default: break;
    }
  } catch (e) { console.log('[claude-panel] hotTick error', String(e)); }
}

function startWatcher() { if (!cursorTimer) cursorTimer = setInterval(hotTick, CURSOR_POLL_MS); }
function stopWatcher() { if (cursorTimer) { clearInterval(cursorTimer); cursorTimer = null; } clearHide(); }
function restartPoll() { if (pollTimer) clearInterval(pollTimer); pollTimer = setInterval(pushSnapshot, pollMs); }

/** Start/stop the watcher and set the resting visibility for the current mode. */
function applyMode() {
  prevInCorner = false;
  if (hotCorner) { startWatcher(); if (win && win.isVisible() && !win.isFocused()) hidePanel(); }
  else { stopWatcher(); showPanel(); }
}

/** Single funnel for every pref change (tray + settings UI both call this). */
function setPref(key, value) {
  if (key === 'loginItem') {
    try { app.setLoginItemSettings({ openAtLogin: !!value }); } catch (e) { console.log('[claude-panel] login item error', String(e)); }
    broadcastPrefs(); rebuildMenu(); return;
  }
  const s = store.getState();
  s.prefs = s.prefs || {};
  switch (key) {
    case 'corner':
      if (!geom.CORNERS.includes(value)) return;
      corner = value; s.prefs.corner = value; store.setState(s);
      place(lastHeight);
      if (hotCorner && sticky && win && win.isVisible() && !win.isFocused()) hidePanel();
      prevInCorner = false; break;
    case 'hotCorner':
      hotCorner = !!value; s.prefs.hotCorner = hotCorner; store.setState(s); applyMode(); break;
    case 'sticky':
      sticky = !!value; s.prefs.sticky = sticky; store.setState(s); clearHide(); prevInCorner = false; break;
    case 'hideDelay':
      hideDelay = clampNum(value, 300, 5000, DEFAULTS.hideDelay); s.prefs.hideDelay = hideDelay; store.setState(s); break;
    case 'pollMs':
      pollMs = clampNum(value, 1000, 15000, DEFAULTS.pollMs); s.prefs.pollMs = pollMs; store.setState(s); restartPoll(); break;
    case 'width':
      width = clampNum(value, 300, 520, DEFAULTS.width); s.prefs.width = width; store.setState(s); place(lastHeight); break;
    case 'notify':
      notify = !!value; s.prefs.notify = notify; store.setState(s); break;
    case 'notifyFinish':
      notifyFinish = !!value; s.prefs.notifyFinish = notifyFinish; store.setState(s); break;
    case 'notifySound':
      notifySound = (value === 'none' || /^[A-Za-z]+$/.test(value || '')) ? value : DEFAULTS.notifySound;
      s.prefs.notifySound = notifySound; store.setState(s);
      if (notifySound !== 'none') playSound(notifySound); // preview the pick
      break;
    default: return;
  }
  broadcastPrefs(); rebuildMenu();
}

function broadcastPrefs() {
  if (win && win.webContents && !win.webContents.isDestroyed()) win.webContents.send('prefs', prefsPayload());
}

function openSettings() { showPanel(); if (win && win.webContents) win.webContents.send('open-settings'); }

function buildMenu() {
  let loginOpen = false;
  try { loginOpen = app.getLoginItemSettings().openAtLogin; } catch {}
  return Menu.buildFromTemplate([
    { label: 'Show / hide panel', accelerator: TOGGLE_SHORTCUT, click: toggleWindow },
    { label: 'Settings…', click: openSettings },
    { type: 'separator' },
    { label: 'Reveal from corner (hot corner)', type: 'checkbox', checked: hotCorner, click: (i) => setPref('hotCorner', i.checked) },
    { label: 'Launch at login', type: 'checkbox', checked: loginOpen, click: (i) => setPref('loginItem', i.checked) },
    { type: 'separator' },
    { label: 'Quit Claude Panel', accelerator: 'CommandOrControl+Q', click: () => { app.isQuitting = true; app.quit(); } },
  ]);
}
function rebuildMenu() { if (tray) tray.setContextMenu(buildMenu()); }

function buildTray() {
  tray = new Tray(nativeImage.createEmpty());
  updateTrayTitle(null);
  rebuildMenu();
  tray.on('click', toggleWindow);
}

// ----- IPC -----
ipcMain.handle('get-snapshot', () => { try { return claudeData.getSnapshot(); } catch (e) { return { ok: false, error: String(e), now: Date.now(), sessions: [], counts: {} }; } });
ipcMain.handle('get-state', () => store.getState());
ipcMain.handle('save-state', (_e, state) => {
  const cur = store.getState();
  return store.setState({ ...cur, todos: (state && state.todos) || [], goals: (state && state.goals) || {}, prefs: cur.prefs || {} });
});
ipcMain.on('set-height', (_e, px) => place(px));
ipcMain.handle('get-prefs', () => prefsPayload());
ipcMain.handle('set-pref', (_e, key, value) => { setPref(key, value); return prefsPayload(); });
ipcMain.on('focus-session', () => focusClaude());
ipcMain.handle('get-usage', (_e, days) => {
  const now = Date.now();
  if (usageCache && now - usageCacheAt < 30000) return usageCache;
  try { usageCache = claudeData.getUsageStats(days || 14, now); usageCacheAt = now; }
  catch (e) { return { ok: false, error: String(e) }; }
  return usageCache;
});

// Single instance: a login-item app must never stack duplicate panels.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
app.on('second-instance', () => { if (win) { place(lastHeight); win.showInactive(); } });

app.whenReady().then(() => {
  if (!gotLock) return;
  if (app.dock) app.dock.hide();
  loadPrefs();
  createWindow();
  buildTray();
  globalShortcut.register(TOGGLE_SHORTCUT, toggleWindow);
  restartPoll();
  if (hotCorner) startWatcher();

  screen.on('display-metrics-changed', () => place(lastHeight));
  screen.on('display-added', () => place(lastHeight));
  screen.on('display-removed', () => place(lastHeight));

  app.on('activate', () => { if (win && !hotCorner) win.showInactive(); else if (!win) createWindow(); });
});

app.on('window-all-closed', () => { /* stay alive in the tray */ });
app.on('will-quit', () => { globalShortcut.unregisterAll(); if (pollTimer) clearInterval(pollTimer); stopWatcher(); });
