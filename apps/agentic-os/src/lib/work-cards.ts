/**
 * The card data of the Work tab (card aos-tracker, step aos-tracker-a). Pure: no imports, no file access, no clock.
 *
 * A card says in plain words what it is for and which project it belongs to. The project is not stored on a lane. It comes from the rules
 * file scripts/coordination/lane-projects.json, by the same two passes as scripts/coordination/lane-dash-project.mjs: pass 1 matches the id
 * regex or the id list (first rule wins), pass 2 matches the track, else the lane has no project. The rules reader (server side) parses the
 * JSON and passes it here.
 */

export interface ProjectRule {
  key: string;
  name: string;
  re: RegExp | null;
  ids: string[];
  tracks: string[];
}

export interface ProjectRules {
  projects: ProjectRule[];
}

export interface ProjectChip {
  /** The rule key, or null when no rule matches. */
  key: string | null;
  name: string;
}

export const NO_PROJECT = 'No project';
export const NO_PLAIN_LINE = 'No plain line yet';
/** A card front is a short line: 25 words or fewer. */
export const FRONT_MAX_WORDS = 25;

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string' && x.length > 0) : [];

/** The whole pattern is compiled as ^(?:...), so every alternative is anchored, not only the first. A bad rule throws and names its key. */
function compileIdRe(key: string, idRe: unknown): RegExp | null {
  if (idRe === undefined || idRe === null) return null;
  if (typeof idRe !== 'string' || !idRe.startsWith('^') || idRe.length < 2) {
    throw new Error(`rule '${key}': idRe must be a string that starts with ^ and has a pattern after it`);
  }
  let re: RegExp;
  try {
    new RegExp(idRe);
    re = new RegExp(`^(?:${idRe.slice(1)})`);
  } catch (error) {
    throw new Error(`rule '${key}': idRe does not parse: ${error instanceof Error ? error.message : 'error'}`);
  }
  if (re.test('')) throw new Error(`rule '${key}': idRe matches the empty id, so it would match every id`);
  return re;
}

/** Validate and compile the parsed rules file. Throws on the first bad rule, naming its key. */
export function compileProjectRules(raw: unknown): ProjectRules {
  const list = (raw as { projects?: unknown } | null)?.projects;
  if (!Array.isArray(list)) throw new Error('rules: expected an object with a "projects" array');
  const seen = new Set<string>();
  const projects = list.map((item: unknown, index: number): ProjectRule => {
    const p = (item ?? {}) as Record<string, unknown>;
    const key = p.key;
    if (typeof key !== 'string' || key === '') throw new Error(`rules: project #${index} has no key`);
    if (seen.has(key)) throw new Error(`rules: duplicate key '${key}'`);
    seen.add(key);
    return {
      key,
      name: typeof p.name === 'string' && p.name !== '' ? p.name : key,
      re: compileIdRe(key, p.idRe),
      ids: strings(p.ids),
      tracks: strings(p.tracks),
    };
  });
  return { projects };
}

/** The project of a lane. Never throws: a sparse lane or no rules read as "No project". */
export function projectOf(lane: { id: string; track: string | null }, rules: ProjectRules | null): ProjectChip {
  const none: ProjectChip = { key: null, name: NO_PROJECT };
  if (!rules) return none;
  const id = typeof lane?.id === 'string' ? lane.id : '';
  const track = typeof lane?.track === 'string' ? lane.track : '';
  if (id !== '') {
    for (const rule of rules.projects) {
      if ((rule.re !== null && rule.re.test(id)) || rule.ids.includes(id)) return { key: rule.key, name: rule.name };
    }
  }
  if (track !== '') {
    for (const rule of rules.projects) {
      if (rule.tracks.includes(track)) return { key: rule.key, name: rule.name };
    }
  }
  return none;
}

export interface CardFront {
  /** The lane title, as it is. */
  heading: string;
  /** The plain line, or "No plain line yet". Never the raw title in its place. */
  line: string;
  hasPlainLine: boolean;
  /** True when the lane keeps its title: the batch found the title already says it. No "No plain line yet" then. */
  kept: boolean;
}

function clipWords(text: string): string {
  const words = text.split(/\s+/);
  return words.length <= FRONT_MAX_WORDS ? words.join(' ') : `${words.slice(0, FRONT_MAX_WORDS).join(' ')}…`;
}

/**
 * `plainLines` maps lane id to its stored plain line (written once by a session batch), or to null when the lane keeps its title.
 * A blank or missing line reads as none.
 */
export function cardFront(lane: { id: string; title: string }, plainLines: ReadonlyMap<string, string | null> | null): CardFront {
  if (plainLines?.has(lane.id) && plainLines.get(lane.id) === null) return { heading: lane.title, line: '', hasPlainLine: false, kept: true };
  const stored = plainLines?.get(lane.id)?.trim() ?? '';
  return stored === ''
    ? { heading: lane.title, line: NO_PLAIN_LINE, hasPlainLine: false, kept: false }
    : { heading: lane.title, line: clipWords(stored), hasPlainLine: true, kept: false };
}

const STATE_WORDS: Record<string, string> = {
  backlog: 'Not started',
  ready: 'Ready to start',
  active: 'In progress',
  blocked: 'Blocked',
  review: 'Waiting for review',
  done: 'Done',
};

/** Plain words for a lane state. An unknown, missing or inherited name (toString) reads as "Not started". */
export function stateWords(state: string | null): string {
  return state !== null && Object.hasOwn(STATE_WORDS, state) ? (STATE_WORDS[state] as string) : 'Not started';
}
