'use strict';
/* Plain-node test suite (no framework). Run: `npm test` or `node test/run.js`.
 * Covers the pure geometry + data-layer logic that makes the panel behave. */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const geom = require('../lib/geometry');
const data = require('../lib/claude-data');
const reveal = require('../lib/reveal');

let pass = 0, fail = 0;
function test(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.log('  ✗', name, '\n      ', e.message); }
}

// A realistic display: 1920×1200 work area with a 30px menu bar at top.
const DISPLAY = { x: 0, y: 0, width: 1920, height: 1200 };
const WA = { x: 0, y: 30, width: 1920, height: 1170 };
const W = 360, H = 540, MARGIN = 10;

console.log('geometry — cornerPosition');
test('bottomRight pins to bottom-right of work area', () => {
  const { x, y } = geom.cornerPosition('bottomRight', WA, W, H, MARGIN);
  assert.strictEqual(x, 1920 - 360 - 10); // 1550
  assert.strictEqual(y, 30 + 1170 - 540 - 10); // 650
});
test('topRight pins below the menu bar', () => {
  const { x, y } = geom.cornerPosition('topRight', WA, W, H, MARGIN);
  assert.strictEqual(x, 1550);
  assert.strictEqual(y, 40);
});
test('bottomLeft / topLeft use the left margin', () => {
  assert.strictEqual(geom.cornerPosition('bottomLeft', WA, W, H, MARGIN).x, 10);
  assert.strictEqual(geom.cornerPosition('topLeft', WA, W, H, MARGIN).x, 10);
  assert.strictEqual(geom.cornerPosition('topLeft', WA, W, H, MARGIN).y, 40);
});

console.log('geometry — inHotCorner (the reliability fix)');
const EDGE = 16, LIP = 100;
test('triggers at the LITERAL bottom-right screen corner', () => {
  // a flung cursor stops at the very corner (1919, 1199) — must trigger
  assert.ok(geom.inHotCorner({ x: 1919, y: 1199 }, DISPLAY, 'bottomRight', EDGE, LIP));
});
test('triggers at the literal top-right corner (old bug: missed under menu bar)', () => {
  assert.ok(geom.inHotCorner({ x: 1919, y: 0 }, DISPLAY, 'topRight', EDGE, LIP));
});
test('triggers along the right edge within the lip', () => {
  assert.ok(geom.inHotCorner({ x: 1918, y: 1199 - 80 }, DISPLAY, 'bottomRight', EDGE, LIP));
});
test('triggers along the bottom edge within the lip', () => {
  assert.ok(geom.inHotCorner({ x: 1919 - 80, y: 1198 }, DISPLAY, 'bottomRight', EDGE, LIP));
});
test('does NOT trigger in the screen center', () => {
  assert.ok(!geom.inHotCorner({ x: 960, y: 600 }, DISPLAY, 'bottomRight', EDGE, LIP));
});
test('does NOT trigger far up the right edge (beyond lip)', () => {
  assert.ok(!geom.inHotCorner({ x: 1919, y: 1199 - 300 }, DISPLAY, 'bottomRight', EDGE, LIP));
});
test('does NOT trigger at the wrong corner', () => {
  assert.ok(!geom.inHotCorner({ x: 0, y: 0 }, DISPLAY, 'bottomRight', EDGE, LIP));
});
test('each corner triggers at its own corner only', () => {
  const pts = { topRight: { x: 1919, y: 0 }, bottomRight: { x: 1919, y: 1199 }, bottomLeft: { x: 0, y: 1199 }, topLeft: { x: 0, y: 0 } };
  for (const c of geom.CORNERS) {
    assert.ok(geom.inHotCorner(pts[c], DISPLAY, c, EDGE, LIP), `${c} should trigger at its corner`);
    for (const other of geom.CORNERS) {
      if (other !== c) assert.ok(!geom.inHotCorner(pts[other], DISPLAY, c, EDGE, LIP), `${c} must not trigger at ${other}`);
    }
  }
});

console.log('data — small pure helpers');
test('encodeCwd maps non-alnum to dashes', () => {
  assert.strictEqual(data.encodeCwd('/Users/alex'), '-Users-alex');
  assert.strictEqual(data.encodeCwd('/Users/alex/dev/x.com'), '-Users-alex-dev-x-com');
});
test('projectLabel: home, leaf, and worktree', () => {
  assert.strictEqual(data.projectLabel(os.homedir()), '~');
  assert.strictEqual(data.projectLabel('/Users/alex/dev/acme-api'), 'acme-api');
  assert.strictEqual(data.projectLabel('/Users/alex/dev/web/.claude-worktrees/feat-import'), 'web ⑂');
});
test('isInjection flags skill/reminder payloads, not real prompts', () => {
  assert.ok(data.isInjection('Base directory for this skill: /x'));
  assert.ok(data.isInjection('blah <system-reminder> blah'));
  assert.ok(data.isInjection('x'.repeat(5000)));
  assert.ok(data.isInjection(''));
  assert.ok(!data.isInjection('Please add a webhook handler'));
});
test('clip normalises whitespace and truncates with ellipsis', () => {
  assert.strictEqual(data.clip('  a   b  ', 10), 'a b');
  assert.strictEqual(data.clip('x'.repeat(20), 10).length, 10);
  assert.ok(data.clip('x'.repeat(20), 10).endsWith('…'));
});
test('deriveTitle truncates long prompts', () => {
  assert.strictEqual(data.deriveTitle('short'), 'short');
  assert.ok(data.deriveTitle('y'.repeat(80)).endsWith('…'));
  assert.strictEqual(data.deriveTitle(null), null);
});

console.log('data — status classification (end_turn must NOT be "waiting")');
const NOW = 1_780_000_000_000;
test('pending_tool => working (a tool is running)', () => {
  assert.strictEqual(data.classify({ lastActivity: NOW - 10_000, turnState: 'pending_tool' }, NOW).state, 'working');
  assert.strictEqual(data.classify({ lastActivity: NOW - 300_000, turnState: 'pending_tool' }, NOW).state, 'working');
});
test('done turn (no question) => idle, NOT waiting', () => {
  assert.strictEqual(data.classify({ lastActivity: NOW - 30_000, turnState: 'done', endsWithQuestion: false }, NOW).state, 'idle');
});
test('done turn ending in a question => waiting (genuinely needs you)', () => {
  assert.strictEqual(data.classify({ lastActivity: NOW - 30_000, turnState: 'done', endsWithQuestion: true }, NOW).state, 'waiting');
});
test('recently finished => justFinished flag (for "Done")', () => {
  assert.ok(data.classify({ lastActivity: NOW - 20_000, turnState: 'done', endsWithQuestion: false }, NOW).justFinished);
  assert.ok(!data.classify({ lastActivity: NOW - 600_000, turnState: 'done', endsWithQuestion: false }, NOW).justFinished);
});
test('processing recent => working; stale => idle', () => {
  assert.strictEqual(data.classify({ lastActivity: NOW - 5_000, turnState: 'processing' }, NOW).state, 'working');
  assert.strictEqual(data.classify({ lastActivity: NOW - 120_000, turnState: 'processing' }, NOW).state, 'idle');
});
test('very old wins => idle even with a question', () => {
  assert.strictEqual(data.classify({ lastActivity: NOW - 20 * 3600_000, turnState: 'done', endsWithQuestion: true }, NOW).state, 'idle');
});

console.log('data — parseTranscript on a synthetic JSONL');
test('extracts title, branch, tool activity and TodoWrite progress', () => {
  const rows = [
    { type: 'ai-title', aiTitle: 'Test chat', sessionId: 'x' },
    { type: 'user', message: { role: 'user', content: 'first prompt' }, gitBranch: 'main', timestamp: '2026-06-04T10:00:00.000Z' },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: { description: 'run tests' } }] }, timestamp: '2026-06-04T10:00:01.000Z' },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'TodoWrite', input: { todos: [
      { content: 'a', status: 'completed' }, { content: 'b', status: 'in_progress' }, { content: 'c', status: 'pending' },
    ] } }] }, timestamp: '2026-06-04T10:00:02.000Z' },
  ];
  const file = path.join(os.tmpdir(), `panel-test-${process.pid}.jsonl`);
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  try {
    const t = data.parseTranscript(file);
    assert.strictEqual(t.aiTitle, 'Test chat');
    assert.strictEqual(t.gitBranch, 'main');
    assert.strictEqual(t.firstPrompt, 'first prompt');
    assert.strictEqual(t.turnState, 'pending_tool'); // last entry is a TodoWrite tool_use
    assert.ok(t.todos && t.todos.total === 3 && t.todos.done === 1, 'todos 1/3');
    assert.strictEqual(t.todos.active, 'b');
    assert.ok(t.lastActivity > 0);
  } finally { fs.unlinkSync(file); }
});
test('ignores injected skill payloads when picking last prompt', () => {
  const rows = [
    { type: 'user', message: { role: 'user', content: 'real question' }, timestamp: '2026-06-04T10:00:00.000Z' },
    { type: 'user', message: { role: 'user', content: 'Base directory for this skill: /x\n# docx' }, timestamp: '2026-06-04T10:00:05.000Z' },
  ];
  const file = path.join(os.tmpdir(), `panel-test2-${process.pid}.jsonl`);
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  try {
    const t = data.parseTranscript(file);
    assert.strictEqual(t.lastPrompt, 'real question'); // not the skill blob
  } finally { fs.unlinkSync(file); }
});
test('parseTranscript flags a final question (done + endsWithQuestion)', () => {
  const rows = [{ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Done. Should I proceed with the migration?' }], stop_reason: 'end_turn' }, timestamp: '2026-06-04T10:00:00.000Z' }];
  const file = path.join(os.tmpdir(), `panel-test3-${process.pid}.jsonl`);
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  try {
    const t = data.parseTranscript(file);
    assert.strictEqual(t.turnState, 'done');
    assert.strictEqual(t.endsWithQuestion, true);
  } finally { fs.unlinkSync(file); }
});
test('parseTranscript caches by mtime (cache hit returns same object)', () => {
  const rows = [{ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn' }, timestamp: '2026-06-04T10:00:00.000Z' }];
  const file = path.join(os.tmpdir(), `panel-cache-${process.pid}.jsonl`);
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  try {
    const a = data.parseTranscript(file);
    const b = data.parseTranscript(file); // unchanged mtime => cache hit
    assert.strictEqual(a, b);             // identical reference proves it wasn't re-parsed
  } finally { fs.unlinkSync(file); }
});

console.log('reveal — decision state machine');
const dec = (o) => reveal.decide(Object.assign({ inCorner: false, prevInCorner: false, visible: false, overPanel: false, focused: false, sticky: true }, o));
test('sticky: enter corner while hidden => show', () => assert.strictEqual(dec({ inCorner: true, visible: false }), 'show'));
test('sticky: enter corner while visible => hideNow (toggle off)', () => assert.strictEqual(dec({ inCorner: true, visible: true }), 'hideNow'));
test('sticky: staying in corner (not rising edge) => none', () => assert.strictEqual(dec({ inCorner: true, prevInCorner: true, visible: true }), 'none'));
test('sticky: cursor away while visible => none (stays as reminder)', () => assert.strictEqual(dec({ inCorner: false, visible: true }), 'none'));
test('auto: in corner while hidden => show', () => assert.strictEqual(dec({ sticky: false, inCorner: true, visible: false }), 'show'));
test('auto: over panel while visible => cancelHide', () => assert.strictEqual(dec({ sticky: false, visible: true, overPanel: true }), 'cancelHide'));
test('auto: focused while visible => cancelHide', () => assert.strictEqual(dec({ sticky: false, visible: true, focused: true }), 'cancelHide'));
test('auto: cursor left while visible => scheduleHide', () => assert.strictEqual(dec({ sticky: false, visible: true }), 'scheduleHide'));
test('auto: cursor away while hidden => none', () => assert.strictEqual(dec({ sticky: false, visible: false }), 'none'));

console.log('data — usage stats + notify transition');
test('newlyWaiting fires only on the working->waiting transition', () => {
  const prev = { a: 'working', b: 'waiting' };
  const nw = data.newlyWaiting(prev, [{ sessionId: 'a', state: 'waiting' }, { sessionId: 'b', state: 'waiting' }, { sessionId: 'c', state: 'working' }]);
  assert.strictEqual(nw.length, 1);
  assert.strictEqual(nw[0].sessionId, 'a'); // a transitioned; b already waiting; c not waiting
});
test('getUsageStats aggregates tokens / turns / project / model from transcripts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-usage-'));
  const sub = path.join(dir, '-Users-alex-proj'); fs.mkdirSync(sub);
  const now = Date.parse('2026-06-04T12:00:00.000Z');
  const rows = [
    { type: 'user', cwd: '/Users/alex/proj', message: { role: 'user', content: 'x' }, timestamp: '2026-06-04T10:00:00.000Z' },
    { type: 'assistant', cwd: '/Users/alex/proj', message: { role: 'assistant', model: 'claude-opus-4-8', content: [], usage: { input_tokens: 10, output_tokens: 100, cache_read_input_tokens: 50, cache_creation_input_tokens: 5 } }, timestamp: '2026-06-04T10:00:01.000Z' },
    { type: 'assistant', cwd: '/Users/alex/proj', message: { role: 'assistant', model: 'claude-opus-4-8', content: [], usage: { input_tokens: 20, output_tokens: 200 } }, timestamp: '2026-06-04T11:00:00.000Z' },
  ];
  fs.writeFileSync(path.join(sub, 'sess.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  try {
    const st = data.getUsageStats(7, now, dir);
    assert.strictEqual(st.totals.out, 300);
    assert.strictEqual(st.totals.turns, 2);
    assert.strictEqual(st.totals.cache, 55);
    assert.strictEqual(st.days.length, 7);
    assert.ok(st.projects[0] && st.projects[0].out === 300, 'project aggregated');
    assert.strictEqual(st.models['claude-opus-4-8'], 300);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

console.log('data — settle / "finished" ping');
test('settleFinished arms on active->idle and fires once after settleMs', () => {
  const sessions = [{ sessionId: 'a', state: 'idle' }];
  const now = 1_000_000;
  let r = data.settleFinished({}, sessions, { a: 'working' }, now, 45000);
  assert.strictEqual(r.finished.length, 0);             // armed, not yet fired
  assert.ok(r.settle.a && !r.settle.a.notified);
  r = data.settleFinished(r.settle, sessions, { a: 'idle' }, now + 45000, 45000);
  assert.strictEqual(r.finished.length, 1);             // crossed threshold -> fires
  assert.strictEqual(r.finished[0].sessionId, 'a');
  const r2 = data.settleFinished(r.settle, sessions, { a: 'idle' }, now + 90000, 45000);
  assert.strictEqual(r2.finished.length, 0);            // does not re-fire
});
test('settleFinished never arms a pre-existing idle (startup / already idle)', () => {
  const sessions = [{ sessionId: 'b', state: 'idle' }];
  assert.strictEqual(Object.keys(data.settleFinished({}, sessions, null, 1e6, 45000).settle).length, 0);
  assert.strictEqual(Object.keys(data.settleFinished({}, sessions, { b: 'idle' }, 1e6, 45000).settle).length, 0);
});
test('settleFinished resets when a chat goes active again', () => {
  const r = data.settleFinished({ c: { since: 1e6, notified: false } }, [{ sessionId: 'c', state: 'working' }], { c: 'idle' }, 1.1e6, 45000);
  assert.strictEqual(r.settle.c, undefined);
});

console.log('data — streak');
test('computeStreak counts consecutive active days, tolerating an empty today', () => {
  const d = (turns) => ({ turns });
  assert.strictEqual(data.computeStreak([d(1), d(0), d(2), d(3), d(1)]), 3);
  assert.strictEqual(data.computeStreak([d(2), d(3), d(0)]), 2); // today empty => count back
  assert.strictEqual(data.computeStreak([d(0), d(0)]), 0);
  assert.strictEqual(data.computeStreak([d(5)]), 1);
});

console.log('data — getSnapshot integration (fake ~/.claude)');
test('getSnapshot reads sessions + transcript and classifies a live working chat', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-claude-'));
  const old = process.env.CLAUDE_DIR;
  process.env.CLAUDE_DIR = dir;
  try {
    delete require.cache[require.resolve('../lib/claude-data')];
    const cd = require('../lib/claude-data');
    const cwd = '/tmp/proj-x';
    const sid = '11111111-2222-3333-4444-555555555555';
    fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'sessions', '1.json'), JSON.stringify({ pid: process.pid, sessionId: sid, cwd, startedAt: Date.now() }));
    const projDir = path.join(dir, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
    fs.mkdirSync(projDir, { recursive: true });
    const ts = new Date(Date.now() - 4000).toISOString();
    const rows = [
      { type: 'ai-title', aiTitle: 'Fake chat', sessionId: sid },
      { type: 'user', message: { role: 'user', content: 'go' }, gitBranch: 'main', timestamp: ts },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: { description: 'do x' } }] }, timestamp: ts },
    ];
    fs.writeFileSync(path.join(projDir, sid + '.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const snap = cd.getSnapshot();
    assert.ok(snap.ok && snap.sessions.length === 1, 'one live session');
    const s = snap.sessions[0];
    assert.strictEqual(s.state, 'working');   // ends on a tool_use => a tool is running
    assert.strictEqual(s.title, 'Fake chat');
    assert.strictEqual(s.project, 'proj-x');
    assert.strictEqual(s.branch, 'main');
  } finally {
    if (old) process.env.CLAUDE_DIR = old; else delete process.env.CLAUDE_DIR;
    delete require.cache[require.resolve('../lib/claude-data')];
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

console.log('store — state file');
test('store honors PANEL_STATE_FILE and round-trips', () => {
  const f = path.join(os.tmpdir(), `panel-store-${process.pid}.json`);
  const old = process.env.PANEL_STATE_FILE;
  process.env.PANEL_STATE_FILE = f;
  try {
    delete require.cache[require.resolve('../lib/store')];
    const store = require('../lib/store');
    assert.strictEqual(store.stateFile(), f);
    store.setState({ todos: [{ id: 'x', text: 'a', done: false }], goals: { s1: 'cíl' }, prefs: { width: 400 } });
    const s = store.getState();
    assert.strictEqual(s.prefs.width, 400);
    assert.strictEqual(s.todos.length, 1);
    assert.strictEqual(s.goals.s1, 'cíl');
  } finally {
    if (old) process.env.PANEL_STATE_FILE = old; else delete process.env.PANEL_STATE_FILE;
    try { fs.unlinkSync(f); } catch {}
  }
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
