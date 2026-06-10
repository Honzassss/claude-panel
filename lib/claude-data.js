'use strict';
/*
 * claude-data.js — pure Node data layer for the Claude Panel.
 *
 * Reads everything from ~/.claude with zero external dependencies and zero
 * setup (no hooks, no daemons). It answers three questions:
 *   1. Which Claude Code chats are open right now?      (sessions/<pid>.json + liveness)
 *   2. What is each one doing / what is it about?        (transcript JSONL: aiTitle, last tool, last prompt)
 *   3. How far along is it?                              (TodoWrite progress, status)
 *
 * This module is intentionally framework-free so it can be reused by a future
 * native shell. The Electron main process just calls getSnapshot() on a timer.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = os.homedir();
const CLAUDE_DIR = process.env.CLAUDE_DIR || path.join(HOME, '.claude'); // override for tests
const SESSIONS_DIR = path.join(CLAUDE_DIR, 'sessions');
const PROJECTS_DIR = path.join(CLAUDE_DIR, 'projects');

// ---- tunables (seconds) ---------------------------------------------------
const WORKING_WINDOW = 30;        // 'processing' newer than this => actively working
const FRESH_WINDOW = 150;         // highlight rows that changed very recently
const STALE_MAX = 12 * 3600;      // older than this => just idle, regardless of state
// ---------------------------------------------------------------------------

function safeReadJSON(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { return null; }
}

function clip(s, n) {
  if (!s) return s;
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

/** Skill payloads, system reminders and tool dumps get injected as "user" messages — not real prompts. */
function isInjection(s) {
  if (!s) return true;
  return s.startsWith('Base directory for this skill') ||
    s.includes('<system-reminder>') ||
    s.includes('<command-name>') ||
    s.startsWith('Caveat:') ||
    s.length > 4000;
}

function isProcessAlive(pid) {
  if (!pid || typeof pid !== 'number') return false;
  try { process.kill(pid, 0); return true; }
  catch (e) { return e.code === 'EPERM'; } // EPERM = exists but not ours; ESRCH = dead
}

/** Read at most `headBytes` from the start and `tailBytes` from the end of a file. */
function readHeadTail(file, headBytes, tailBytes) {
  const fd = fs.openSync(file, 'r');
  try {
    const { size } = fs.fstatSync(fd);
    if (size <= headBytes + tailBytes) {
      const buf = Buffer.allocUnsafe(size);
      fs.readSync(fd, buf, 0, size, 0);
      const whole = buf.toString('utf8');
      return { head: whole, tail: whole, whole: true, size };
    }
    const hb = Buffer.allocUnsafe(headBytes);
    fs.readSync(fd, hb, 0, headBytes, 0);
    const tb = Buffer.allocUnsafe(tailBytes);
    fs.readSync(fd, tb, 0, tailBytes, size - tailBytes);
    return { head: hb.toString('utf8'), tail: tb.toString('utf8'), whole: false, size };
  } finally {
    fs.closeSync(fd);
  }
}

function parseLines(text, dropFirstPartial) {
  const lines = text.split('\n');
  if (dropFirstPartial && lines.length) lines.shift(); // first line of a tail chunk is usually cut mid-JSON
  const out = [];
  for (const line of lines) {
    const s = line.trim();
    if (!s) continue;
    try { out.push(JSON.parse(s)); } catch { /* ignore partials */ }
  }
  return out;
}

/** Map a cwd to the encoded project-dir name Claude Code uses (non-alnum -> '-'). */
function encodeCwd(cwd) {
  return cwd.replace(/[^A-Za-z0-9]/g, '-');
}

/** Locate the main transcript file for a sessionId. Tries the encoded path, then scans. */
const _transcriptCache = new Map(); // sessionId -> path
function findTranscript(sessionId, cwd) {
  if (_transcriptCache.has(sessionId)) {
    const p = _transcriptCache.get(sessionId);
    if (p && fs.existsSync(p)) return p;
    _transcriptCache.delete(sessionId);
  }
  if (cwd) {
    const guess = path.join(PROJECTS_DIR, encodeCwd(cwd), `${sessionId}.jsonl`);
    if (fs.existsSync(guess)) { _transcriptCache.set(sessionId, guess); return guess; }
  }
  // fallback: scan project dirs for <sessionId>.jsonl (main transcript, not subagents/)
  let dirs = [];
  try { dirs = fs.readdirSync(PROJECTS_DIR); } catch { return null; }
  for (const d of dirs) {
    const cand = path.join(PROJECTS_DIR, d, `${sessionId}.jsonl`);
    if (fs.existsSync(cand)) { _transcriptCache.set(sessionId, cand); return cand; }
  }
  return null;
}

function entryTime(e) {
  const t = e && e.timestamp ? Date.parse(e.timestamp) : NaN;
  return Number.isNaN(t) ? 0 : t;
}

/** Pull a short human description of what an assistant message is doing. */
function describeAssistant(msg) {
  if (!msg || !Array.isArray(msg.content)) return null;
  const tools = [];
  let text = null;
  for (const c of msg.content) {
    if (!c || typeof c !== 'object') continue;
    if (c.type === 'tool_use') tools.push(c);
    else if (c.type === 'text' && c.text) text = c.text;
  }
  return { tools, text };
}

const TOOL_VERB = {
  Bash: 'Running', Read: 'Reading', Edit: 'Editing', Write: 'Writing',
  Glob: 'Finding files', Grep: 'Searching', Task: 'Running agent',
  Agent: 'Running agent', WebFetch: 'Fetching', WebSearch: 'Web search',
  TodoWrite: 'Updating plan', NotebookEdit: 'Editing notebook',
};

function toolPhrase(tool) {
  if (!tool) return null;
  const verb = TOOL_VERB[tool.name] || tool.name;
  const inp = tool.input || {};
  let arg = '';
  if (tool.name === 'Bash' && inp.description) arg = inp.description;
  else if ((tool.name === 'Read' || tool.name === 'Edit' || tool.name === 'Write') && inp.file_path)
    arg = path.basename(inp.file_path);
  else if (tool.name === 'Grep' && inp.pattern) arg = inp.pattern;
  else if (tool.name === 'Task' && (inp.description || inp.subagent_type)) arg = inp.description || inp.subagent_type;
  else if (tool.name === 'WebFetch' && inp.url) { try { arg = new URL(inp.url).hostname; } catch { arg = inp.url; } }
  return arg ? `${verb}: ${arg}` : verb;
}

/** Cache parsed transcripts by mtime so unchanged files aren't re-read/parsed every poll. */
const _parseCache = new Map(); // path -> { mtimeMs, result }
function parseTranscript(file) {
  let mtimeMs = 0;
  try { mtimeMs = fs.statSync(file).mtimeMs; } catch { /* fall through and read */ }
  const hit = _parseCache.get(file);
  if (hit && mtimeMs && hit.mtimeMs === mtimeMs) return hit.result;
  const result = _parseTranscriptUncached(file);
  if (mtimeMs) {
    if (_parseCache.size >= 256) _parseCache.delete(_parseCache.keys().next().value); // FIFO-evict oldest
    _parseCache.set(file, { mtimeMs, result });
  }
  return result;
}

/** Parse a transcript into a compact view-model. Bounded reads keep huge files cheap. */
function _parseTranscriptUncached(file) {
  let chunk;
  try { chunk = readHeadTail(file, 256 * 1024, 256 * 1024); }
  catch { return null; }

  const headRows = parseLines(chunk.head, false);
  const tailRows = chunk.whole ? headRows : parseLines(chunk.tail, true);

  const out = {
    aiTitle: null,
    firstPrompt: null,
    gitBranch: null,
    lastActivity: 0,
    lastPrompt: null,
    doing: null,        // human phrase: what it's doing
    turnState: 'unknown', // 'pending_tool' | 'done' | 'processing'
    endsWithQuestion: false, // Claude's final text ends with '?' => genuinely needs you
    todos: null,         // {total, done, active}
  };

  // From the head: title, opening goal, branch.
  for (const r of headRows) {
    if (r.type === 'ai-title' && r.aiTitle) out.aiTitle = r.aiTitle;
    if (r.gitBranch && !out.gitBranch && r.gitBranch !== 'HEAD') out.gitBranch = r.gitBranch;
    if (!out.firstPrompt && r.type === 'user' && r.message) {
      const c = r.message.content;
      if (typeof c === 'string') out.firstPrompt = c;
      else if (Array.isArray(c)) {
        const t = c.find(x => x && x.type === 'text' && x.text);
        if (t) out.firstPrompt = t.text;
      }
    }
  }

  // Newest first over the tail for recency-sensitive fields.
  const ordered = tailRows.slice().sort((a, b) => entryTime(b) - entryTime(a));
  out.lastActivity = ordered.length ? entryTime(ordered[0]) : 0;

  // Latest TodoWrite anywhere in the tail.
  for (const r of ordered) {
    const msg = r.message;
    if (msg && Array.isArray(msg.content)) {
      const tw = msg.content.find(c => c && c.type === 'tool_use' && c.name === 'TodoWrite');
      if (tw && tw.input && Array.isArray(tw.input.todos)) {
        const todos = tw.input.todos;
        const done = todos.filter(t => t.status === 'completed').length;
        const active = todos.find(t => t.status === 'in_progress');
        out.todos = { total: todos.length, done, active: active ? (active.content || active.activeForm) : null };
        break;
      }
    }
  }

  // Latest real user prompt (not a tool_result, not an injected skill/reminder) for context.
  for (const r of ordered) {
    let cand = null;
    if (r.type === 'last-prompt' && r.lastPrompt) cand = r.lastPrompt;
    else if (r.type === 'user' && r.message) {
      const c = r.message.content;
      if (typeof c === 'string') cand = c;
      else if (Array.isArray(c)) {
        const isToolResult = c.some(x => x && x.type === 'tool_result');
        const t = c.find(x => x && x.type === 'text' && x.text);
        if (!isToolResult && t) cand = t.text;
      }
    }
    if (cand && !isInjection(cand)) { out.lastPrompt = cand; break; }
  }

  // Turn state from the last user/assistant entry.
  //  - last is assistant tool_use  => a tool is running / Claude is busy  ('pending_tool')
  //  - last is assistant text      => Claude finished its turn            ('done'); needs you only if it ends on a question
  //  - last is a user message      => a tool result / prompt landed, Claude about to respond ('processing')
  const convo = ordered.filter(r => r.type === 'user' || r.type === 'assistant');
  const last = convo[0];
  if (last) {
    if (last.type === 'assistant') {
      const d = describeAssistant(last.message);
      if (d && d.tools.length) { out.turnState = 'pending_tool'; out.doing = toolPhrase(d.tools[d.tools.length - 1]); }
      else if (d && d.text) {
        out.turnState = 'done';
        out.endsWithQuestion = /\?$/.test(d.text.replace(/[\s*_`"'’»)\]]+$/, ''));
        out.doing = null;
      } else { out.turnState = 'pending_tool'; }
    } else {
      const c = last.message && last.message.content;
      const isToolResult = Array.isArray(c) && c.some(x => x && x.type === 'tool_result');
      out.turnState = 'processing';
      out.doing = isToolResult ? 'Processing result' : 'Thinking';
    }
  }

  if (!out.doing && out.todos && out.todos.active) out.doing = out.todos.active;
  return out;
}

function classify(t, nowMs) {
  const ageSec = t.lastActivity ? (nowMs - t.lastActivity) / 1000 : Infinity;
  const fresh = ageSec <= FRESH_WINDOW;
  let state;
  if (ageSec >= STALE_MAX) state = 'idle';
  else if (t.turnState === 'pending_tool') state = 'working';                          // a tool is running
  else if (t.turnState === 'done') state = t.endsWithQuestion ? 'waiting' : 'idle';     // finished; 'waiting' only if it asked
  else if (ageSec < WORKING_WINDOW) state = 'working';                                  // processing / just active
  else state = 'idle';                                                                  // settled
  const justFinished = t.turnState === 'done' && !t.endsWithQuestion && ageSec < 300;
  return { state, ageSec, fresh, justFinished };
}

/** Friendly project label from a cwd, stripping git-worktree noise. */
function projectLabel(cwd) {
  if (!cwd) return '—';
  if (cwd === HOME) return '~';
  let p = cwd;
  let worktree = false;
  const m = p.match(/^(.*?)\/\.?claude-worktrees\//);
  if (m) { p = m[1]; worktree = true; }
  const parts = p.split('/').filter(Boolean);
  const label = parts[parts.length - 1] || cwd;
  return worktree ? `${label} ⑂` : label;
}

const STATE_RANK = { working: 0, waiting: 1, idle: 2 };

/** Build the full snapshot the UI renders. */
function getSnapshot(nowMs) {
  const now = nowMs || Date.now();
  let files = [];
  try { files = fs.readdirSync(SESSIONS_DIR).filter(f => f.endsWith('.json')); } catch { /* none */ }

  const bySession = new Map();
  for (const f of files) {
    const ptr = safeReadJSON(path.join(SESSIONS_DIR, f));
    if (!ptr || !ptr.sessionId) continue;
    if (!isProcessAlive(ptr.pid)) continue;
    const prev = bySession.get(ptr.sessionId);
    if (!prev || (ptr.startedAt || 0) > (prev.startedAt || 0)) bySession.set(ptr.sessionId, ptr);
  }

  const sessions = [];
  for (const ptr of bySession.values()) {
    const transcriptPath = findTranscript(ptr.sessionId, ptr.cwd);
    let t = null;
    if (transcriptPath) { try { t = parseTranscript(transcriptPath); } catch { t = null; } }
    if (!t) t = { aiTitle: null, firstPrompt: null, lastActivity: ptr.startedAt || 0, doing: null, turnState: 'unknown', todos: null, gitBranch: null, lastPrompt: null };
    const cls = classify(t, now);
    sessions.push({
      sessionId: ptr.sessionId,
      pid: ptr.pid,
      cwd: ptr.cwd,
      project: projectLabel(ptr.cwd),
      branch: t.gitBranch,
      entrypoint: ptr.entrypoint,
      startedAt: ptr.startedAt || null,
      title: clip(t.aiTitle, 70) || deriveTitle(t.firstPrompt) || 'Nový chat',
      doing: clip(t.doing, 80),
      lastPrompt: clip(t.lastPrompt, 160),
      todos: t.todos,
      lastActivity: t.lastActivity || null,
      ...cls,
    });
  }

  sessions.sort((a, b) => {
    const r = STATE_RANK[a.state] - STATE_RANK[b.state];
    if (r) return r;
    return (b.lastActivity || 0) - (a.lastActivity || 0);
  });

  const counts = { working: 0, waiting: 0, idle: 0 };
  for (const s of sessions) counts[s.state]++;

  return { ok: true, now, sessions, counts };
}

function deriveTitle(prompt) {
  if (!prompt) return null;
  const s = prompt.replace(/\s+/g, ' ').trim();
  return s.length > 60 ? s.slice(0, 57) + '…' : s;
}

// ===== usage / activity stats (read straight from transcripts, no network) =====
function localDate(ms) { return new Date(ms).toLocaleDateString('en-CA'); } // YYYY-MM-DD, local tz

function listAllTranscripts(root) {
  const base = root || PROJECTS_DIR;
  const out = [];
  const walk = (dir) => {
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(p);
    }
  };
  walk(base);
  return out;
}

/** Aggregate token usage + turns per day (last N days) + per-project, from local transcripts. */
function getUsageStats(days, nowMs, root) {
  const N = days || 14;
  const now = nowMs || Date.now();
  const cutoff = now - (N + 1) * 86400000;
  const byDay = {};
  const byProject = {};
  const models = {};
  let scanned = 0;
  for (const f of listAllTranscripts(root)) {
    let mt = 0; try { mt = fs.statSync(f).mtimeMs; } catch { continue; }
    if (mt < cutoff) continue;
    let content; try { content = fs.readFileSync(f, 'utf8'); } catch { continue; }
    scanned++;
    let cwd = null;
    for (const line of content.split('\n')) {
      if (!line) continue;
      if (!cwd && line.indexOf('"cwd"') >= 0) { try { const r = JSON.parse(line); if (r.cwd) cwd = r.cwd; } catch {} }
      if (line.indexOf('"output_tokens"') < 0) continue;
      let r; try { r = JSON.parse(line); } catch { continue; }
      const u = r.message && r.message.usage; const ts = r.timestamp;
      if (!u || !ts) continue;
      const out = u.output_tokens || 0;
      const date = localDate(Date.parse(ts));
      const d = byDay[date] || (byDay[date] = { out: 0, in: 0, cache: 0, turns: 0 });
      d.out += out;
      d.in += u.input_tokens || 0;
      d.cache += (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
      d.turns += 1;
      const m = r.message.model; if (m && m !== '<synthetic>') models[m] = (models[m] || 0) + out;
      const proj = projectLabel(r.cwd || cwd || '');
      const p = byProject[proj] || (byProject[proj] = { out: 0, turns: 0 });
      p.out += out; p.turns += 1;
    }
  }
  const dayArr = [];
  for (let i = N - 1; i >= 0; i--) {
    const key = localDate(now - i * 86400000);
    dayArr.push({ date: key, ...(byDay[key] || { out: 0, in: 0, cache: 0, turns: 0 }) });
  }
  const totals = dayArr.reduce((a, d) => ({ out: a.out + d.out, in: a.in + d.in, cache: a.cache + d.cache, turns: a.turns + d.turns }), { out: 0, in: 0, cache: 0, turns: 0 });
  totals.activeDays = dayArr.filter((d) => d.turns > 0).length;
  totals.streak = computeStreak(dayArr);
  totals.week = dayArr.slice(-7).reduce((a, d) => a + d.out, 0);
  const projects = Object.entries(byProject).map(([name, v]) => ({ name, out: v.out, turns: v.turns })).sort((a, b) => b.out - a.out).slice(0, 6);
  return { ok: true, days: dayArr, totals, projects, models, scanned };
}

/** Consecutive active days counting back from the end; a not-yet-active today doesn't break it. */
function computeStreak(days) {
  let i = days.length - 1;
  if (i >= 0 && days[i].turns === 0) i--;
  let n = 0;
  for (; i >= 0; i--) { if (days[i].turns > 0) n++; else break; }
  return n;
}

/** Sessions that just transitioned INTO 'waiting' (= ended on a question) — immediate ping. */
function newlyWaiting(prevStates, sessions) {
  return sessions.filter((s) => s.state === 'waiting' && prevStates[s.sessionId] !== 'waiting');
}

/**
 * Pure settle tracker for the "a chat finished and has been waiting for you" ping.
 * A chat is armed only when it transitions active -> idle (so pre-existing idles at
 * startup don't fire), then after `settleMs` of staying idle it fires once.
 * Returns the next settle map + the sessions that just crossed the threshold.
 * @returns {{settle: object, finished: Array}}
 */
function settleFinished(prevSettle, sessions, prevStates, now, settleMs) {
  const settle = {};
  const finished = [];
  for (const s of sessions) {
    if (s.state !== 'idle') continue; // active sessions reset (dropped from the map)
    let entry = prevSettle[s.sessionId];
    if (!entry) {
      const prev = prevStates ? prevStates[s.sessionId] : undefined;
      if (prev && prev !== 'idle') entry = { since: now, notified: false }; // just finished under our watch
    }
    if (!entry) continue;
    if (!entry.notified && now - entry.since >= settleMs) { finished.push(s); entry = { since: entry.since, notified: true }; }
    settle[s.sessionId] = entry;
  }
  return { settle, finished };
}

module.exports = {
  getSnapshot, projectLabel, parseTranscript, findTranscript, isProcessAlive, CLAUDE_DIR,
  getUsageStats, newlyWaiting, settleFinished, listAllTranscripts, computeStreak,
  // exported for tests:
  encodeCwd, classify, isInjection, deriveTitle, clip,
};

// Allow `node lib/claude-data.js` for a quick real-data smoke test.
if (require.main === module) {
  const snap = getSnapshot();
  console.log(JSON.stringify(snap, null, 2));
}
