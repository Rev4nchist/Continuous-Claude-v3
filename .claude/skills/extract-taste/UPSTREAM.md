# Upstream of this copy

- Source: https://github.com/ibelick/skills, folder `skills/extract-taste`
- Commit: `aa3806d9817883d1c9d7a0a31d14d22d2da06571`
- License: MIT, in `LICENSE` beside this file
- Fetched 2026-12-07 with `gh api` GET. Never installed with `npx skills add`: that writes `~/.claude` and installs 13 other skills.

Upstream blob ids at that commit: `SKILL.md` 68766e0f, `measure.mjs` 45145f11, `canvas/canvas.js` 2a61567b,
`canvas/index.html` 2fbe30a3, `LICENSE` cac7c466.

## CCv3 changes

- `SKILL.md`: `disable-model-invocation: true` (typed `/extract-taste` only); the dead `../create-canvas` link removed;
  the workspace and host rules added.
- `measure.mjs`: starts the host guard before the browser and passes the browser through it; refuses non-public and non-web
  addresses; refuses output inside the harness; adds `where`.
- `measure.mjs`: a failed navigation and a browser that ends are errors (`cdp.mjs`); every written file passes the output check.
- `SKILL.md`: without Chrome, the agent does not fetch an address itself.
- `measure.mjs`: the time limit timer is cleared (`timeout` is in `cdp.mjs`); the `check` page script keeps its `\\s` escape.
- New: `net-guard.mjs`, `workspace.mjs`, `cdp.mjs`, `net-guard.test.mjs`.
- `canvas/` and `LICENSE` are unchanged.

To take a newer upstream commit: diff it against the commit above, review it, and re-apply the changes listed here.
