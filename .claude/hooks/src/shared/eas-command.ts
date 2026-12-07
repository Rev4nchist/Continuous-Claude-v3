/**
 * Does one shell segment run an EAS or Expo command that spends, publishes or changes the account?
 * (card expo-eas-gate). After `eas login` the token on disk serves every session.
 *
 * The gate FAILS CLOSED: every eas verb asks except the read list, so a verb that EAS adds later does not pass.
 * One linear pass cuts the segment into words (quotes, escapes and # comments read as the shell reads them),
 * then walks the lead-ins, launchers and runners in front of the program. No regex here backtracks over the
 * input, because the counsel round found quadratic time in the regex form (20000 `(` took over a second).
 */

export const EAS_PATTERN = 'EAS or Expo cloud command (spends, publishes or changes the account)';

// Cheap test first: most commands name none of the three.
const GUARD_WORD = /eas|expo|testflight/i;

// Exact read list. `env:` and `secret:` verbs are out: they can print secret values.
const EAS_READ = /^(?:(?!env:|secret:)[a-z][a-z-]*(?::[a-z-]+)*:(?:list|view)|whoami|config|diagnostics|help|--help|-h|--version|-v)$/i;
const ALWAYS_ASK = new Set(['testflight', 'submit-expo-feedback', '@expo/agent-cli']);
const KEYWORDS = new Set([
  '!', '&', '.', '%', 'then', 'do', 'else', 'elif', 'if', 'while', 'until', 'try', 'finally', 'time', 'nohup', 'call',
  'builtin', 'cross-env', 'corepack', 'foreach-object', 'where-object',
]);
const DOTENV_FLAGS = ['-e', '-v', '-c'];
/** Launchers: the flags that take a value, and how many plain words follow before the command. */
const LAUNCHERS: Record<string, { values: Set<string>; args?: number }> = {
  command: { values: new Set() },
  env: { values: new Set(['-u', '-C', '--unset', '--chdir']) },
  timeout: { values: new Set(['-k', '-s', '--kill-after', '--signal']), args: 1 },
  xargs: { values: new Set(['-a', '-d', '-E', '-I', '-L', '-n', '-P', '-s']) },
  nice: { values: new Set(['-n']) },
  sudo: { values: new Set(['-u', '-g', '-p', '-C', '-h']) },
  'env-cmd': { values: new Set(['-f', '-e']) },
  exec: { values: new Set(['-a']) },
  stdbuf: { values: new Set(['-i', '-o', '-e']) },
  wsl: { values: new Set(['-d', '-u', '--cd', '--distribution', '--user']) },
  dotenv: { values: new Set(DOTENV_FLAGS) },
  'dotenv-cli': { values: new Set(DOTENV_FLAGS) },
};
const RUNNERS = new Set(['npx', 'pnpx', 'bunx', 'bun', 'pnpm', 'yarn', 'npm']);
const RUNNER_VALUES = new Set([
  '-p', '--package', '-w', '--workspace', '-C', '--dir', '--cwd', '--prefix', '--registry', '--filter', '-F',
  '--userconfig', '--cache', '--loglevel',
]);
const RUNNER_SUBCOMMANDS = new Set(['exec', 'x', 'dlx', 'run', 'run-script']);
/** Env wrappers: the subcommand that runs a program. The program follows the bare `--`. */
const WRAPPERS: Record<string, string> = { doppler: 'run', op: 'run', dotenvx: 'run', infisical: 'run', mise: 'exec' };
// No real command stacks this many lead-ins. Over it the check fails closed, which also bounds the walk.
const MAX_LEAD_INS = 64;
// A flag whose value is itself a command line.
const CALL_FLAGS = new Set(['-c', '--call']);
const SPLIT_FLAGS = new Set(['-S', '--split-string']);
const NESTED_CALL = /(?:^|\s)(?:-c|--call|-S|--split-string)(?:[\s=]|$)/;

type Split = (command: string) => string[];

/**
 * The commands of a segment, each a list of words with quotes removed. An unquoted ( ) { or } starts a new
 * command, so `(eas build)`, `<(eas build)`, a function body and a case arm are all read. A redirect and its
 * target are dropped, because they do not change the argv.
 */
function commandsOf(segment: string, tool: string): string[][] {
  const commands: string[][] = [[]];
  let word = '';
  let hasWord = false;
  let dropNext = false;
  const endWord = (): void => {
    if (!hasWord) return;
    if (dropNext) dropNext = false;
    else commands[commands.length - 1].push(word);
    word = '';
    hasWord = false;
  };
  const bash = tool !== 'PowerShell';
  for (let i = 0; i < segment.length; i += 1) {
    const c = segment[i];
    if (c === '"' || c === "'") {
      hasWord = true;
      for (i += 1; i < segment.length && segment[i] !== c; i += 1) {
        if (bash && c === '"' && segment[i] === '\\' && '"\\$`'.includes(segment[i + 1] ?? 'x')) i += 1;
        word += segment[i];
      }
    } else if (bash && c === '\\' && ' "\'#(){}<>\\;&|'.includes(segment[i + 1] ?? 'x')) {
      word += segment[i + 1];
      hasWord = true;
      i += 1;
    } else if (/\s/.test(c)) {
      endWord();
    } else if (c === '#' && !hasWord) {
      while (i + 1 < segment.length && segment[i + 1] !== '\n') i += 1;
    } else if (c === '(' || c === ')' || c === '{' || c === '}') {
      endWord();
      dropNext = false;
      if (commands[commands.length - 1].length) commands.push([]);
    } else if (c === '<' || c === '>') {
      if (/^\d+$/.test(word)) { word = ''; hasWord = false; }
      endWord();
      dropNext = true;
    } else {
      word += c;
      hasWord = true;
    }
  }
  endWord();
  return commands;
}

/** `C:\x\eas.cmd` and `eas-cli@12` read as `eas` and `eas-cli`. A scoped package keeps its scope. */
function baseName(word: string): string {
  const lower = word.toLowerCase();
  const scoped = /^(@[a-z0-9-]+\/[a-z0-9-]+)(?:@|$)/.exec(lower);
  if (scoped) return scoped[1];
  const last = lower.slice(Math.max(lower.lastIndexOf('/'), lower.lastIndexOf('\\')) + 1);
  const at = last.indexOf('@', 1);
  return (at > 0 ? last.slice(0, at) : last).replace(/\.(?:cmd|exe|ps1|bat)$/, '');
}

interface Skipped { next: number; strings: string[] }

/** Pass the flags at `from`. `strings` holds the values of the flags that carry a command line. */
function skipFlags(words: string[], from: number, values: Set<string>, commandFlags = new Set<string>()): Skipped {
  const strings: string[] = [];
  let i = from;
  while (i < words.length && words[i].startsWith('-')) {
    const flag = words[i];
    if (flag === '--') return { next: i + 1, strings };
    const eq = flag.indexOf('=');
    const name = eq > 0 ? flag.slice(0, eq) : flag;
    if (commandFlags.has(name)) {
      strings.push(eq > 0 ? flag.slice(eq + 1) : words[i + 1] ?? '');
      i += eq > 0 ? 1 : 2;
    } else {
      i += values.has(flag) ? 2 : 1;
    }
  }
  return { next: i, strings };
}

function opensTunnel(args: string[]): boolean {
  return args.some((arg, i) => {
    if (arg === '--tunnel' || /^(?:--host|-m)=tunnel$/.test(arg)) return true;
    return /^(?:--host|-m)=?$/.test(arg) && args[i + 1] === 'tunnel';
  });
}

function programHit(name: string, args: string[]): boolean {
  if (ALWAYS_ASK.has(name)) return true;
  if (name === 'eas' || name === 'eas-cli') {
    const verb = args[args[0] === '--' ? 1 : 0];
    // A bare `eas` prints help; `eas = 1` is a PowerShell hashtable key, not a call.
    return verb !== undefined && !verb.startsWith('=') && !EAS_READ.test(verb);
  }
  if (name !== 'expo' && name !== 'expo-cli' && name !== '@expo/cli') return false;
  const verb = args.find((a) => !a.startsWith('-'))?.toLowerCase();
  if (verb === 'login' || verb === 'register' || verb === 'logout') return true;
  return verb === 'start' && opensTunnel(args);
}

/**
 * Cut the PowerShell assignments glued to the front of a word (`$a=$b=eas`). A loop with a sticky regex,
 * because one recursion per prefix overflowed the stack and the caller's catch let the command pass.
 */
function cutAssignments(word: string): { rest: string; count: number } {
  const prefix = /\$[\w:]+=/y;
  let at = 0;
  let count = 0;
  while (count <= MAX_LEAD_INS && prefix.test(word)) {
    at = prefix.lastIndex;
    count += 1;
  }
  return { rest: word.slice(at), count };
}

interface RunnerWalk { next: number; strings: string[]; runs: boolean }

/** Pass a runner's flags, `workspace <name>` and `run`, `exec`, `x` or `dlx`. */
function walkRunner(words: string[], from: number, name: string): RunnerWalk {
  let step = skipFlags(words, from, RUNNER_VALUES, CALL_FLAGS);
  const strings = [...step.strings];
  const wordAt = (): string => words[step.next]?.toLowerCase() ?? '';
  const pass = (count: number): void => {
    step = skipFlags(words, step.next + count, RUNNER_VALUES, CALL_FLAGS);
    strings.push(...step.strings);
  };
  let sub = false;
  if (wordAt() === 'workspace') { pass(2); sub = true; }
  if (RUNNER_SUBCOMMANDS.has(wordAt())) { pass(1); sub = true; }
  // `npm view eas-cli`, `npm i -g eas-cli`: npm runs a program only through exec or run
  return { next: step.next, strings, runs: sub || name !== 'npm' };
}

/** The index after a wrapper's bare `--`, or -1 when this is not its run form. */
function afterWrapper(words: string[], from: number, sub: string): number {
  const dashes = words.indexOf('--', from);
  return dashes > 0 && words.slice(from, dashes).includes(sub) ? dashes + 1 : -1;
}

/** Walk one command from its first word to the program it runs. */
function commandHit(words: string[], tool: string, split: Split, depth: number): boolean {
  const nested = (strings: string[]): boolean => {
    // Fail closed: a call string left at the depth cap asks. So does a PowerShell call string that holds another
    // one, because its nested quoting is not read here.
    if (depth >= 3) return strings.length > 0;
    if (tool === 'PowerShell' && strings.some((s) => NESTED_CALL.test(s))) return true;
    return strings.some((s) => split(s).some((seg) => segmentHit(seg, tool, split, depth + 1)));
  };
  let i = 0;
  let leadIns = 0;
  while (i < words.length) {
    if (leadIns > MAX_LEAD_INS) return true;
    leadIns += 1;
    const word = words[i];
    if (/^[A-Za-z_]\w*=/.test(word)) { i += 1; continue; }
    if (word.startsWith('$') && words[i + 1] === '=') { i += 2; continue; }
    const { rest, count } = cutAssignments(word);
    if (count) {
      leadIns += count - 1;
      if (!rest) i += 1;
      else { words = [rest, ...words.slice(i + 1)]; i = 0; }
      continue;
    }
    const name = baseName(word);
    if (KEYWORDS.has(name) || /^\[\w+\]$/.test(name)) {
      i = skipFlags(words, i + 1, new Set()).next;
    } else if (Object.hasOwn(LAUNCHERS, name)) {
      const { values, args = 0 } = LAUNCHERS[name];
      const skipped = skipFlags(words, i + 1, values, name === 'env' ? SPLIT_FLAGS : undefined);
      if (nested(skipped.strings)) return true;
      i = skipped.next + args;
    } else if (RUNNERS.has(name)) {
      const runner = walkRunner(words, i + 1, name);
      if (nested(runner.strings)) return true;
      if (!runner.runs) return false;
      i = runner.next;
    } else {
      const wrapped = Object.hasOwn(WRAPPERS, name) ? afterWrapper(words, i + 1, WRAPPERS[name]) : -1;
      if (wrapped < 0) return programHit(name, words.slice(i + 1));
      i = wrapped;
    }
  }
  return false;
}

function segmentHit(segment: string, tool: string, split: Split, depth: number): boolean {
  if (!GUARD_WORD.test(segment)) return false;
  return commandsOf(segment, tool).some((words) => commandHit(words, tool, split, depth));
}

// The backstop (Dave's tap, 2026-12-07): five rounds on the shell parser each left a way past it. This reads the
// text with NO parser. It can only add an ask to what the parser path finds.
const PROGRAM_WORD = /(?:(?<![\w.@-])(?:eas|eas-cli|expo|expo-cli)|@expo\/cli)(?:\.cmd|\.exe|\.ps1|\.bat)?(?![\w.-])/i;
const ALONE_WORD = /(?<![\w.-])(?:testflight|submit-expo-feedback)(?:\.cmd|\.exe|\.ps1|\.bat)?(?![\w.-])|@expo\/agent-cli/i;
const OUTWARD_WORDS = new Set([
  'build', 'submit', 'update', 'deploy', 'credentials', 'workflow', 'init', 'login', 'register', 'logout', 'tunnel', 'publish',
  'channel', 'branch', 'device', 'env', 'secret', 'webhook', 'project', 'metadata', 'upload', 'open', 'fingerprint',
]);

/** One word of the text. `name:verb` is outward unless the verb is `list` or `view`; `env:` and `secret:` always are. */
function isOutwardWord(token: string): boolean {
  const parts = token.toLowerCase().replace(/^-+/, '').split(':');
  if (parts.length === 1) return OUTWARD_WORDS.has(parts[0]);
  if (parts[0].length < 2) return false; // `C:app` is a drive path whose backslash was spliced out
  const verb = parts[parts.length - 1];
  return parts[0] === 'env' || parts[0] === 'secret' || (verb !== 'list' && verb !== 'view');
}

function textNamesCall(text: string): boolean {
  if (ALONE_WORD.test(text)) return true;
  if (!PROGRAM_WORD.test(text)) return false;
  return (text.match(/[\w-]+(?::[\w-]+)*/g) ?? []).some(isOutwardWord);
}

/**
 * True when the text names the CLI and an outward word, as typed or with quotes, backslashes and backticks
 * spliced out (`e""as bu\ild`). A commit message or a search that names such a command asks too.
 */
export function namesOutwardEas(command: string): boolean {
  try {
    const spliced = command.replace(/[\\`]\r?\n/g, '').replace(/["'\\`]/g, '');
    return textNamesCall(command) || textNamesCall(spliced);
  } catch {
    return true;
  }
}

/**
 * True when the segment runs a guarded EAS or Expo command. `split` cuts a command line into segments.
 * A throw asks: this guard reads shell text, so a fault in it fails closed.
 */
export function isOutwardEasCommand(segment: string, tool: string, split: Split): boolean {
  try {
    return segmentHit(segment, tool, split, 0);
  } catch {
    return true;
  }
}
