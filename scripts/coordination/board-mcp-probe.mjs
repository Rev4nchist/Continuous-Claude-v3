#!/usr/bin/env node
/**
 * board-mcp-probe -- does the real board MCP server do what card board-mcp-p1-read-core promises?
 *
 * STATE: the frame. The checks are named from the contract (sections 3, 3b and 5 of the build proposal) before the server exists. A check with no
 * code prints NOT BUILT and counts as a failure, never as a pass, so this probe cannot turn green because a check is missing.
 *
 * Usage: CONTINUOUS_CLAUDE_DB_URL=<scratch url> node scripts/coordination/board-mcp-probe.mjs [--only name,name]
 *        node scripts/coordination/board-mcp-probe.mjs --list    the check names, no database
 *
 * DATABASE. The address must name a scratch database on this machine (lanes_pr1_...). Any other address, or none, is refused before the first
 * connection. The probe never writes to the database it is given: it makes its own on the same server through scratch-db.mjs (migration 0006) and
 * drops it at the end, also when a check throws.
 *
 * LINES. PASS, FAIL and NOT BUILT count. BY HAND names a proof that needs a signed-in client: this probe cannot see it and counts it nowhere, so the
 * card needs that proof as a saved file. No line holds an address with a password.
 *
 * Exit 0 every check is built and passes | 1 a check failed or is not built, or the scratch database was not dropped
 *      2 the address was refused, the arguments are wrong, or no scratch database could be made.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { redact } from './run-probes.mjs';
import { assertLocalHost, assertScratchUrl, loadPg, safeDbName } from './scratch-db.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER = join(HERE, 'board-mcp.mjs');
const SCRATCH_DB = join(HERE, 'scratch-db.mjs');
const THROUGH = '6';
const ME = 'board-mcp-probe';
const USAGE = `usage: node scripts/coordination/${ME}.mjs [--only name,name] | --list | --help\n`
  + 'Needs CONTINUOUS_CLAUDE_DB_URL: a scratch database on this machine. Exit 0 only when every check is built and passes.\n';

/**
 * The checks of P1. `from` names the rule. `run(ctx)` gives the list of problems: an empty list is a pass, anything that is not a list is a failure.
 * No `run`: NOT BUILT. Leak checks plant the ids of fixtures/leak-corpus.mjs.
 */
const CHECKS = [
  { name: 'server-file', from: 'section 4', what: 'scripts/coordination/board-mcp.mjs exists', run: () => (existsSync(SERVER) ? [] : ['the file does not exist']) },
  { name: 'scratch-db', from: 'J10', what: 'the checks use a new scratch database at migration 0006', run: scratchProblems },

  { name: 'modern-client', from: 'section 5', what: 'a 2026-07-28 client gets server/discover, tools/list and tools/call with no handshake' },
  { name: 'old-client', from: 'section 5', what: 'a 2025-11-25 client gets tools/list and tools/call after initialize' },
  { name: 'seven-tools', from: 'section 5, R5', what: 'both versions list board_whoami, board_list, board_next, board_card, board_activity, guide_list and guide_read, each once, and no other tool' },
  { name: 'annotations', from: 'R5', what: 'each tool sets all four annotations, and says that it only reads' },
  { name: 'instructions', from: 'R6', what: 'the first 512 characters name guide_list, untrusted_text and that only Dave approves' },
  { name: 'late-database', from: 'R2', what: 'the server opens no database connection before the first tool call' },
  { name: 'stdin-close', from: 'R2', what: 'the process exits when its input closes' },
  { name: 'fixed-errors', from: 'J17', what: 'an unknown tool and a bad input give a fixed text that does not repeat the input' },

  { name: 'same-columns', from: 'section 5', what: 'board_list, all pages, gives the same lanes and the same column for each lane as lane.mjs board --json' },
  { name: 'cut-at-500', from: 'read shapes', what: 'over 500 open lanes: truncated is true, and no lane in progress or next is dropped' },
  { name: 'next-order', from: 'J16', what: 'board_next gives the Next column in run order, with claimable on each card' },
  { name: 'card-texts', from: 'R9', what: 'board_card gives scope, note, rationale, done_when and column_why as untrusted text; board_list and board_next do not' },
  { name: 'null-counts', from: 'J1', what: 'with no 0007 tables each note, proposal and comment count is null, also notes_total, and never 0' },
  { name: 'one-board', from: 'section 7 C', what: 'with a second board in the database, no answer or error of the seven tools names that board or a card of it' },
  { name: 'card-other-board', from: 'seat, R9', what: 'board_card gives a card of a second board exactly the answer of a card that does not exist, and neither names the board or the card' },

  { name: 'planted-answers', from: 'section 5, review 9', what: 'each text field that holds a listed id arrives in a successful answer with the token in its place, a clean text arrives unchanged, and the full transcript holds 0 listed ids, in both versions' },
  { name: 'card-planted', from: 'seat, R9', what: 'a listed id in scope, note, rationale, done_when, column_why, an event body and a session name: each text arrives in board_card with the id masked' },
  { name: 'planted-errors', from: 'section 5, review 5', what: 'a listed id in an argument, a tool name, a resource URI and a progress token: each request gets its answer, and every stdout message with its error data holds 0 listed ids' },
  { name: 'planted-log', from: 'section 5, review 5', what: '0 listed ids on stderr through the exit of every server of the leak checks' },
  { name: 'request-id', from: 'J17, review 1', what: 'a number as request id is echoed as it is, also when it is a listed number; a text id that holds a listed id closes the stream with no answer, no database connection and an empty stderr' },
  { name: 'known-numbers', from: 'seat 09:29', what: 'the answers of the five board tools hold no number field outside KNOWN_NUMBERS of fixtures/leak-corpus.mjs' },
  { name: 'no-id-list', from: 'section 5', what: 'a missing, an empty and a broken id list each refuse all seven tools, and the refusal holds no board data' },
  { name: 'no-direct-message', from: 'section 5, S1', what: 'the text of a direct message between sessions is in no answer, and a broadcast is (the control)' },

  { name: 'read-only-role', from: 'section 5, J11', what: 'the server connects as agentic_os_app, and an insert as that role is denied' },
  { name: 'one-connection', from: 'J9', what: 'a read holds one connection, and 0 are open after the answer' },
  { name: 'twelve-readers', from: 'section 5, J9', what: '12 server processes read at once while a pool of 8 still answers, and no read fails' },
  { name: 'address', from: 'J10', what: 'no address stops the server; test mode refuses a live name and never opens .env.local' },

  { name: 'skills-extension', from: '3b extra proof', what: 'server/discover lists io.modelcontextprotocol/skills; absent is a failure' },
  { name: 'skills-digests', from: '3b extra proof', what: 'skills/list and skills/get give the same digest for each file, and it is the sha256 of the bytes that resources/read gives, also for a guide with non-ASCII text' },
  { name: 'skills-strict', from: '3b extra proof', what: 'the guide folder loads with strict: true' },
  { name: 'skills-size', from: 'R4', what: 'a guide reaches the client with its digest and its size unchanged' },
  { name: 'skills-planted', from: 'R4', what: 'a planted id in a guide: no skills, no guides, one fixed line on stderr, and the board tools still answer' },
  { name: 'guide-old-client', from: '3b extra proof', what: 'a 2025-11-25 client gets the same text through guide_read as resources/read gives' },
  { name: 'guide-bad-uri', from: '3b extra proof', what: 'guide_read refuses ../, an absolute path and an unknown URI' },
  { name: 'guide-changed-file', from: '3b extra proof', what: 'guide_read refuses a file that changed after the start' },
];

/** Proofs that need a signed-in client. Save each one in .claudedocs/e2e-board-mcp-p1-read-core/. */
const BY_HAND = [
  { name: 'claude-code-tools', from: 'section 5', what: 'Claude Code lists the seven tools once' },
  { name: 'claude-desktop-tools', from: 'section 5', what: 'Claude Desktop lists the seven tools once' },
  { name: 'claude-code-skill', from: '3b extra proof', what: 'one signed-in Claude Code session loads /board:board-guide' },
];

/** The database of this run is the one that scratch-db.mjs made, and lane_dep (migration 0006) is there. */
async function scratchProblems({ url, name }) {
  const { Client } = loadPg();
  const c = new Client({ connectionString: url, connectionTimeoutMillis: 5000 });
  await c.connect();
  try {
    const { rows: [r] } = await c.query("SELECT current_database() AS db, to_regclass('agentic_os.lane_dep') IS NOT NULL AS dep");
    return [...(r.db === name ? [] : ['connected to another database']), ...(r.dep ? [] : ['table lane_dep of migration 0006 is missing'])];
  } finally {
    await c.end().catch(() => {});
  }
}

function stop(text) {
  process.stderr.write(text);
  process.exit(2);
}

/** The arguments: { list, only }. An unknown word, or a name that is no check, stops the run: a typing error must not run fewer checks in silence. */
function parseArgs(argv) {
  if (argv.includes('--help') || argv.includes('-h')) { process.stdout.write(USAGE); process.exit(0); }
  if (argv.length === 1 && argv[0] === '--list') return { list: true, only: null };
  if (argv.length === 0) return { list: false, only: null };
  if (argv.length !== 2 || argv[0] !== '--only') return stop(USAGE);
  const only = argv[1].split(',').map((s) => s.trim()).filter(Boolean);
  const unknown = only.filter((n) => !CHECKS.some((c) => c.name === n));
  if (!only.length || unknown.length) return stop(`${ME}: ${unknown.length ? `no check named ${unknown.join(', ')}` : '--only needs a check name'}; see --list\n`);
  return { list: false, only };
}

/** The address, after both guards. Rule O3.9: refuse before any connection and before any child process. */
function scratchAddress() {
  const url = process.env.CONTINUOUS_CLAUDE_DB_URL || process.env.DATABASE_URL || process.env.OPC_POSTGRES_URL || '';
  try { assertScratchUrl(url); } catch {
    stop(`${ME}: refusing to run: database '${safeDbName(url) || '(no name)'}' is not a scratch database. `
      + "Set CONTINUOUS_CLAUDE_DB_URL to one made by 'node scripts/coordination/scratch-db.mjs create --through 6' (name starts with lanes_pr1_).\n");
  }
  try { assertLocalHost(url); } catch { stop(`${ME}: refusing to run: the address names another host. Use a scratch database on this machine.\n`); }
  return url;
}

/** One scratch-db.mjs command on the server of `base`. Returns its last output line as JSON. Throws with the reason, with no password in it. */
function scratchDb(base, ...args) {
  const env = { ...process.env, CONTINUOUS_CLAUDE_DB_URL: base, DATABASE_URL: base, OPC_POSTGRES_URL: base };
  const r = spawnSync(process.execPath, [SCRATCH_DB, ...args], { env, encoding: 'utf8', windowsHide: true, timeout: 120_000 });
  const last = (text) => String(text ?? '').trim().split(/\r?\n/).at(-1) ?? '';
  if (r.status !== 0) throw new Error(redact(last(r.stderr) || r.error?.message || `exit ${r.status}`, base, ...args));
  return JSON.parse(last(r.stdout));
}

/** Run one check and print its line. Returns 'passed', 'failed' or 'not built'. */
async function runCheck(check, ctx) {
  const line = (word, detail = '') => process.stdout.write(`${word.padEnd(9)} ${check.name.padEnd(20)} ${check.what}${detail && ` -- ${detail}`}\n`);
  if (!check.run) { line('NOT BUILT'); return 'not built'; }
  let problems;
  try { problems = await check.run(ctx); } catch (e) { problems = [e.message]; }
  if (Array.isArray(problems) && problems.length === 0) { line('PASS'); return 'passed'; }
  line('FAIL', redact(Array.isArray(problems) ? problems.join('; ') : 'the check gave no verdict', ctx.url));
  return 'failed';
}

async function main() {
  const { list, only } = parseArgs(process.argv.slice(2));
  if (list) {
    for (const c of CHECKS) process.stdout.write(`${c.run ? 'built    ' : 'not built'} ${c.name.padEnd(20)} [${c.from}] ${c.what}\n`);
    for (const c of BY_HAND) process.stdout.write(`by hand   ${c.name.padEnd(20)} [${c.from}] ${c.what}\n`);
    return 0;
  }
  const base = scratchAddress();
  let ctx;
  try { ctx = scratchDb(base, 'create', '--through', THROUGH); } catch (e) { return stop(`${ME}: ENV: no scratch database: ${e.message}\n`); }
  // server-file always runs: `--only` must not give exit 0 while there is no server.
  const checks = CHECKS.filter((c) => !only || only.includes(c.name) || c.name === 'server-file');
  const count = { passed: 0, failed: 0, 'not built': 0 };
  let dropped = false;
  try {
    assertScratchUrl(ctx.url);
    for (const c of checks) count[await runCheck(c, ctx)] += 1;
  } finally {
    try { scratchDb(base, 'drop', ctx.url); dropped = true; } catch (e) { process.stdout.write(`FAIL      the scratch database ${ctx.name} was not dropped -- ${e.message}\n`); }
  }
  for (const c of BY_HAND) process.stdout.write(`BY HAND   ${c.name.padEnd(20)} ${c.what}\n`);
  process.stdout.write(`${ME}: ${checks.length} of ${CHECKS.length} checks: ${count.passed} passed, ${count.failed} failed, ${count['not built']} not built. `
    + `${BY_HAND.length} proofs by hand are not counted.${dropped ? ` Dropped ${ctx.name}.` : ''}\n`);
  return dropped && count.passed === checks.length ? 0 : 1;
}

process.exitCode = await main();
