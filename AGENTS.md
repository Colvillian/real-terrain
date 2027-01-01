# AGENTS.md — Real Terrain (Colvillian/real-terrain)

## Visual North Star (2D Thermal Mastervision)
- The 2D thermal simulator (`thermals-2d`) is the master visual reference: prioritize immediate, exaggerated readability of where air masses collide, stall, pinch, or reverse—never noisy polka dots or cluttered wireframes.
- Keep `src/core/` physics pure and read-only for visual effects; put visual exaggeration (glow width, tail length, trend amplification) in `src/viewports/`.

## Stack & Constraints
- Pure browser ES modules (`<script type="module">`) deployable directly to GitHub Pages. No build step, no bundler, no frameworks unless explicitly approved.
- Keep files small and modular (<250 lines where practical). Never collapse modules back into a single HTML file.
- Use Node's built-in test runner (`node --test`) for pure-math modules in `src/core/` and `src/plugins/`.

## Strict Architectural Boundaries
- `src/core/` and `src/plugins/` MUST NEVER import, reference, or depend on MapLibre GL JS, DOM elements, or `window`.
- Every science plugin receives only a `TerrainPatch` (`{ bounds, width, height, metersPerPixel, elevation: Float32Array }`) plus `{ date, weather }` and returns `{ id, overlayRGBA?, particles? }`.
- All MapLibre-specific code stays strictly inside `src/viewports/maplibre-adapter.js` implementing `src/viewports/adapter.js`.

## Verification (before claiming "done")
- Never claim a fix, feature, or refactor works until `node --test` actually passes and you inspect the output.
- For UI/viewport changes, state clearly what you actually tested in a browser versus what remains untested.

## Session Handoff (`handoff.md`)
- At session start, read `handoff.md` (if present) before asking for context or re-scanning the repo.
- Before wrapping up (or before compaction), *overwrite* `handoff.md` (under 30 lines, never append a history diary) with only three sections: **Live now**, **Don't redo / skip**, and **Next step**.

## Context Efficiency (quality-preserving)
- Return only what you need from tools: filtered browser/console stats, trimmed command output, grep/targeted reads, no re-reads of files already in context. Quality gates stay full-strength — tests, verification, and reasoning are never trimmed.

## Context Self-Preservation (every session in this project)
- Watch your own context window: the compaction trigger is ~111k tokens; the archive threshold is 50% of it (~55k tokens).
- At ≥50% — or after ~15–20 heavy tool calls / before any major milestone — archive your FULL transcript before doing anything else: `powershell -NoProfile -ExecutionPolicy Bypass -File F:\ai\stack\archive-session-context.ps1 -SessionId <your session id>` (find your id in the OpenCode session list for this directory). Re-archive whenever the transcript grows past the last archive. Announce every archive in bold the moment it happens (window % + archive path).
- Warn the user before compaction happens: state the window % (if visible), that the archive path exists, and that nothing will be lost. Never let compaction fire without an archive behind it.

## Token & Context Budget
- Do not re-read `docs/ARCHITECTURE.md` or `docs/night-flow-rules.md` on routine
  tuning turns unless touching a new subsystem.
- Do not update `handoff.md` or run headless browser checks unless explicitly asked.
- Reply compactly: touched files + non-blank line counts, `node --test src`
  result, and the requested table only — no prose recaps.

## Git & GitHub Workflow
- `git` is NOT on PATH. Use the GitHub Desktop–bundled binary: resolve `$env:LOCALAPPDATA\GitHubDesktop\app-*\resources\app\git\cmd\git.exe` (the `app-*` version folder changes with Desktop updates).
- Never commit directly to `main`. Create a descriptive branch per task (`feat/<milestone>`, `fix/<issue>`).
- Keep commits small and atomic. Run `node --test` before pushing.
- Read `docs/ARCHITECTURE.md` before starting any new milestone.