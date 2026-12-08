// CCv3 addition to extract-taste: where canvases and captures may be written.
// EXTRACT_TASTE_HOME names the folder; without it, <git root>/taste. Never inside the harness: a CCv3 checkout or ~/.claude.
import { existsSync, lstatSync, readlinkSync, realpathSync } from 'node:fs'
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

// The target of a link, or null when the path is no link (or does not exist).
function linkTarget(full) {
  try {
    return lstatSync(full).isSymbolicLink() ? resolve(dirname(full), readlinkSync(full)) : null
  } catch {
    return null
  }
}

// The real path of the nearest part that exists, so a link cannot lead back into the harness.
// A link whose target does not exist yet is followed by hand: a write through it would create the target. A loop of links gives null.
function real(target, hops = 0) {
  if (hops > 40) return null
  const full = resolve(target)
  try {
    return realpathSync.native(full)
  } catch {
    const to = linkTarget(full)
    if (to) return real(to, hops + 1)
    const up = dirname(full)
    if (up === full) return full
    const parent = real(up, hops)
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
  if (path === null) return `refused: ${target} is a chain of links with no end.`
  const active = fold(real(join(home, '.claude')) ?? join(home, '.claude'))
  if (fold(path) === active || fold(path).startsWith(active + sep)) return `refused: ${path} is inside ~/.claude. Set EXTRACT_TASTE_HOME to a folder outside the harness.`
  for (const dir of ancestors(path)) {
    if (existsSync(join(dir, 'scripts', 'sync-to-active.sh')) && existsSync(join(dir, '.claude', 'skills'))) {
      return `refused: ${path} is inside the harness checkout ${dir}. Set EXTRACT_TASTE_HOME to a folder outside it.`
    }
  }
  return null
}
