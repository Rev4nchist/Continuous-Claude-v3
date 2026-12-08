// CCv3 addition to extract-taste: where canvases and captures may be written.
// EXTRACT_TASTE_HOME names the folder; without it, <git root>/taste. Never inside the harness: a CCv3 checkout or ~/.claude.
import { existsSync, lstatSync, realpathSync } from 'node:fs'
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

function isLink(full) {
  try {
    return lstatSync(full).isSymbolicLink()
  } catch {
    return false
  }
}

// The real path of the nearest part that exists, so a link cannot lead back into the harness.
// A link that cannot be resolved (no target, or a loop) gives null. Its text is never followed by hand: `..` behind another link
// does not read the way the OS reads it.
function real(target) {
  const full = resolve(target)
  try {
    return realpathSync.native(full)
  } catch {
    if (isLink(full)) return null
    const up = dirname(full)
    if (up === full) return full
    const parent = real(up)
    return parent === null ? null : join(parent, basename(full))
  }
}

// Two leading slashes of either kind: a network share, or a \\?\ and \\.\ spelling that no text compare can judge.
export const isRemotePath = (p) => /^[\\/]{2}/.test(String(p))

/** The screenshot file of one canvas piece, or null: a template id comes from the page, so it is a name and nothing else. */
export const shotPath = (dir, id) => (/^[A-Za-z0-9_-]+$/.test(String(id)) ? join(dir, `${id}.png`) : null)

const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p)

export function resolveWorkspace(cwd = process.cwd(), env = process.env) {
  if (env.EXTRACT_TASTE_HOME) return resolve(cwd, env.EXTRACT_TASTE_HOME)
  for (const dir of ancestors(cwd)) if (existsSync(join(dir, '.git'))) return join(dir, 'taste')
  return join(resolve(cwd), 'taste')
}

/** Why this output path is not allowed, or null. The CCv3 checkout is known by its sync script beside .claude/skills. */
export function outputRefusal(target, { home = homedir() } = {}) {
  if (isRemotePath(target)) return `refused: ${target} is a network or namespaced path.`
  // on Windows a colon after the drive letter names a data stream of a file or folder
  if (process.platform === 'win32' && resolve(target).slice(2).includes(':')) return `refused: ${target} names a data stream.`
  const path = real(target)
  if (path === null) return `refused: ${target} passes through a link whose target cannot be checked.`
  const active = fold(real(join(home, '.claude')) ?? join(home, '.claude'))
  if (fold(path) === active || fold(path).startsWith(active + sep)) return `refused: ${path} is inside ~/.claude. Set EXTRACT_TASTE_HOME to a folder outside the harness.`
  for (const dir of ancestors(path)) {
    if (existsSync(join(dir, 'scripts', 'sync-to-active.sh')) && existsSync(join(dir, '.claude', 'skills'))) {
      return `refused: ${path} is inside the harness checkout ${dir}. Set EXTRACT_TASTE_HOME to a folder outside it.`
    }
  }
  return null
}
