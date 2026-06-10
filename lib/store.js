'use strict';
// Tiny JSON store for the user's own to-dos + per-chat goals + prefs.
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT = { todos: [], goals: {}, prefs: {} };

// Path is resolved per-call so PANEL_STATE_FILE can redirect it (used by tests to
// avoid ever touching the user's real state.json).
function stateFile() {
  return process.env.PANEL_STATE_FILE || path.join(os.homedir(), '.claude-dashboard', 'panel', 'state.json');
}

function getState() {
  try { return { ...DEFAULT, ...JSON.parse(fs.readFileSync(stateFile(), 'utf8')) }; }
  catch { return { ...DEFAULT }; }
}

function setState(state) {
  try {
    const f = stateFile();
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const tmp = f + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, f); // atomic-ish: never leave a half-written state.json
    return true;
  } catch (e) { return false; }
}

module.exports = { getState, setState, stateFile };
