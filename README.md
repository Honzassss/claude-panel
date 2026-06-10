<div align="center">

# Claude Panel

**A floating macOS panel that shows what every Claude Code session is doing — at a glance.**

Live status across all your chats · a personal to-do list · token & activity stats.
100% local: it just reads `~/.claude`. No API key, no network, no telemetry.

<img src="docs/main.png" alt="Claude Panel — live chat status, to-dos and goals" width="300" />

[![CI](https://github.com/Honzassss/claude-panel/actions/workflows/ci.yml/badge.svg)](https://github.com/Honzassss/claude-panel/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Platform: macOS](https://img.shields.io/badge/platform-macOS-lightgrey.svg)

</div>

---

## Why

When you run several `claude` sessions at once, it's hard to keep track of which one is **working**, which **finished**, and which is **waiting on you**. You end up cmd-tabbing through windows to check.

Claude Panel pins a tiny always-on-top panel in the corner of your screen (a nicer replacement for a pinned Notes window) that shows them all **live** — what each chat is doing right now, its status, and how far along it is — so you can keep every Claude busy without losing the thread.

## Features

- **🟢🟡⚪️ Live status per chat** — *working* (with what it's doing: "Running: amend + push", "Editing: pipeline.ts"), *needs you* (Claude ended on a question — highlighted), *done / idle*. Status is read from each transcript's `stop_reason`, so it matches what Claude actually did.
- **🔊 Sound + notification** when a chat needs you, or finishes and has been waiting a while. Click the banner to jump to Claude. Fully optional and tunable.
- **🖱 Click a chat → switch to the Claude app.**
- **✅ To-dos & goals** — a quick personal checklist plus an editable goal per project, so when you switch back to a chat you remember what you were after.
- **📊 Stats & activity** — output tokens per day, turns, active-day streak, a per-project breakdown, and a history of completed to-dos. (You're on a subscription, so it counts tokens & activity, not dollars.)
- **✨ Polished & out of the way** — pick any screen corner, "always visible" or "reveal when you shove the cursor into the corner" (sticky or auto-hide), adjustable width, a compact status pill, a menu-bar glyph showing how many chats are working, and a global toggle shortcut (`⌘⇧\`).
- **🔒 Local-only** — reads `~/.claude` read-only. It never makes a network request and sends nothing anywhere.

<div align="center">
<img src="docs/stats.png" alt="Stats & activity" width="290" />
&nbsp;&nbsp;
<img src="docs/settings.png" alt="Settings" width="290" />
</div>

## How it works

No hooks, no daemon, no setup. Claude Panel reads what's already on disk:

- `~/.claude/sessions/<pid>.json` → which `claude` processes are running right now (verified live via the pid).
- the matching transcript `~/.claude/projects/**/<sessionId>.jsonl` → the chat title, what it's doing, its `stop_reason`, and `TodoWrite` progress.
- token usage (`message.usage`) across recent transcripts → the activity stats.

Everything is parsed locally with bounded, cached reads, so it stays light even with large transcripts.

## Install

macOS only (it reads `~/.claude` and uses macOS window/menu-bar APIs). Apple Silicon or Intel.

```bash
git clone https://github.com/Honzassss/claude-panel.git
cd claude-panel
npm install
npm run pack        # builds dist/mac-arm64/Claude Panel.app  (use `npm run dist` for a DMG)
cp -R "dist/mac-arm64/Claude Panel.app" /Applications/   # or ~/Applications
```

Then launch **Claude Panel** from Spotlight. Because the build isn't notarized, the first launch may need **right-click → Open** to get past Gatekeeper.

Prefer to just hack on it? `npm start` runs it straight from source.

## Usage

- **Show / hide:** click the menu-bar **✳**, or press `⌘⇧\`.
- **Settings** (gear icon): screen corner · always-visible vs reveal-from-corner · sticky vs auto-hide · width · refresh interval · sound alerts · launch at login.
- **Reveal from corner:** with that mode on, the panel rests hidden and pops out when you push the cursor into the chosen corner — handy as a glanceable reminder.
- **Launch at login:** tray menu → *Launch at login*.

## Project layout

```
main.js              Electron main process (window, tray, IPC, prefs, polling, notifications)
preload.js           context-isolated bridge (window.claudeAPI)
lib/claude-data.js   reads ~/.claude → snapshot   (pure Node, zero deps, unit-tested)
lib/geometry.js      corner placement + hot-zone math (pure)
lib/reveal.js        reveal/hide state machine (pure)
lib/store.js         to-dos / goals / prefs persistence (state.json)
renderer/            the panel UI + settings + stats (vanilla HTML/CSS/JS, no build step)
test/run.js          test suite — `npm test` (pure Node, runs in CI)
```

The `lib/` layer is deliberately framework-free and tested, so it could back a native (Swift) shell too.

## Development

```bash
npm start     # run from source
npm test      # run the test suite
npm run data  # print the current ~/.claude snapshot as JSON
```

See [CONTRIBUTING.md](CONTRIBUTING.md). Contributions welcome — especially extra status heuristics and stats views.

## License

[MIT](LICENSE) © Jan Štok

> Not affiliated with or endorsed by Anthropic. "Claude" and "Claude Code" are trademarks of Anthropic; this is an independent community tool that reads Claude Code's local files.
