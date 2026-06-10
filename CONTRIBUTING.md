# Contributing

Thanks for your interest! Claude Panel is a small, dependency-light Electron app — easy to hack on.

## Dev setup

Requires Node 18+ and macOS (the app reads `~/.claude` and uses macOS window APIs).

```bash
npm install
npm start        # run the app from source
npm test         # run the test suite (pure Node — no Electron, no network)
npm run data     # print the current ~/.claude snapshot as JSON
npm run pack     # build Claude Panel.app into dist/
```

## Guidelines

- **Local-only.** The app never makes network requests and reads only `~/.claude`. Please keep it that way — no telemetry, no remote calls.
- **Test the logic.** The data/logic layer (`lib/`) is framework-free on purpose. Add or adjust tests in `test/run.js` for any logic change; `npm test` must stay green (CI runs it on every PR).
- **XSS-safe rendering.** All text derived from transcripts goes into the DOM via `textContent` / `createElement` — never `innerHTML` (which is reserved for static, trusted SVG icons only).
- **Keep it lean.** No build step for the renderer (vanilla HTML/CSS/JS), and a minimal dependency tree.

## Project layout

See the **Project layout** section in the [README](README.md).

## Reporting bugs / ideas

Open an issue. Include your macOS version and, if relevant, the output of `npm run data` (it contains only project names + token counts — feel free to redact).
