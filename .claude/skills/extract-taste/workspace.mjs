// CCv3 addition to extract-taste: where canvases and captures may be written.
// EXTRACT_TASTE_HOME names the folder; without it, <git root>/taste. Never inside the harness: a CCv3 checkout or ~/.claude.
import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'

function* ancestors(dir) {
  let current = resolve(dir)
  for (;;) {
    yield current
    const up = dirname(current)
    if (up === current) return
    current = up
  }
}

// The real path of the nearest part that exists, so a link cannot lead back into the harness.
function real(target) {
  const full = resolve(target)
  try {
    return realpathSync(full)
  } catch {
    const up = dirname(full)
    return up === full ? full : join(real(up), basename(full))
  }
}

const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p)

export function resolveWorkspace(cwd = process.cwd(), env = process.env) {
  if (env.EXTRACT_TASTE_HOME) return resolve(cwd, env.EXTRACT_TASTE_HOME)
  for (const dir of ancestors(cwd)) if (existsSync(join(dir, '.git'))) return join(dir, 'taste')
  return join(resolve(cwd), 'taste')
}

/** Why this output path is not allowed, or null. The CCv3 checkout is known by its sync script beside .claude/skills. */
export function outputRefusal(target, { home = homedir() } = {}) {
  const path = real(target)
  const active = fold(real(join(home, '.claude')))
  if (fold(path) === active || fold(path).startsWith(active + sep)) return `refused: ${path} is inside ~/.claude. Set EXTRACT_TASTE_HOME to a folder outside the harness.`
  for (const dir of ancestors(path)) {
    if (existsSync(join(dir, 'scripts', 'sync-to-active.sh')) && existsSync(join(dir, '.claude', 'skills'))) {
      return `refused: ${path} is inside the harness checkout ${dir}. Set EXTRACT_TASTE_HOME to a folder outside it.`
    }
  }
  return null
}
